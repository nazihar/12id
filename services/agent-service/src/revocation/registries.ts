/**
 * Revocation registries (implement/32 R2). One or more per revocable cred def; calling `ensureRegistry` again
 * resumes a registry where it stopped:
 *
 *   pending                     create the definition and tails file; save the private key in Askar (under both id
 *                               forms, state `created`) BEFORE asking the endorser (gap 2, 33 R0)
 *   awaiting_endorsement        endorser-service signs the definition (113)
 *   endorsed                    submit; save the definition records (both id forms, `issuanceType` metadata, 33 R0);
 *                               build the first status-list entry (every index issued)
 *   entry_awaiting_endorsement  endorser-service signs that first entry (114); later entries need no endorser
 *   entry_endorsed              submit; the private key goes `active`
 *   active → full               when its last index is handed out
 *
 * A credential takes indexes 1 to size - 1 (anoncreds refuses 0 and size, 33). The next registry is created when
 * the active one is 80% used, so issuing never waits for one.
 */
import {
  AnonCredsIssuerServiceSymbol,
  AnonCredsModuleConfig,
  type AnonCredsRegistry,
  AnonCredsRegistryService,
  type AnonCredsRevocationRegistryDefinition,
  AnonCredsRevocationRegistryDefinitionPrivateRecord,
  AnonCredsRevocationRegistryDefinitionPrivateRepository,
  AnonCredsRevocationRegistryDefinitionRecord,
  AnonCredsRevocationRegistryDefinitionRecordMetadataKeys,
  AnonCredsRevocationRegistryDefinitionRepository,
  AnonCredsRevocationRegistryState,
  type AnonCredsIssuerService,
  dateToTimestamp,
  getUnqualifiedRevocationRegistryDefinitionId,
  parseIndyRevocationRegistryId,
} from '@credo-ts/anoncreds'
import type { AgentContext } from '@credo-ts/core'
import { and, asc, eq, inArray, notInArray, sql } from 'drizzle-orm'
import type { Logger as PinoLogger } from 'pino'

import type { RootAgent } from '../agent/root-agent.ts'
import type { Database } from '../db/client.ts'
import { type RegistryStatus, ledgerObjects, revocationAllocations, revocationRegistries, tenants } from '../db/schema.ts'
import type { EndorserClient } from '../endorser/endorser-client.ts'
import { insertOutboxRow } from '../events/outbox-writer.ts'
import { singleFlight } from '../tenants/single-flight.ts'
import type { AllocateSlot, RevocationSlot } from './format.ts'

export interface RegistryDeps {
  agent: RootAgent
  db: Database
  endorser: EndorserClient
  endorserDid: string
  logger: PinoLogger
  /** Slots per new registry (REVOCATION_REGISTRY_SIZE). */
  registrySize: number
}

type RegistryRow = typeof revocationRegistries.$inferSelect
type TenantAgent = Parameters<Parameters<RootAgent['modules']['tenants']['withTenantAgent']>[1]>[0]

/** Start the next registry when this share of the active one is handed out. */
const ROLLOVER_AT = 0.8

/** Statuses a registry passes through on its way to `active`; `ensureRegistry` resumes these. */
const IN_PROGRESS: RegistryStatus[] = ['pending', 'awaiting_endorsement', 'endorsed', 'entry_awaiting_endorsement', 'entry_endorsed']

interface ActionState {
  state: string
  reason?: string
  revocationRegistryDefinitionId?: string
  revocationRegistryDefinitionRequest?: string
  revocationStatusListRequest?: string
}

/** Both id forms Credo looks registry records up by (33 R0): issuing asks for the unqualified one, status lists for the qualified one. */
function idForms(row: Pick<RegistryRow, 'qualifiedId' | 'unqualifiedId'>): string[] {
  if (!row.qualifiedId || !row.unqualifiedId) throw new Error('registry ids are not known yet')
  return [row.unqualifiedId, row.qualifiedId]
}

/** The definition in the unqualified form the legacy wire and issued credentials use. */
function unqualifiedDefinition(definition: AnonCredsRevocationRegistryDefinition, tenantNym: string, unqualifiedCredDefId: string): AnonCredsRevocationRegistryDefinition {
  return { ...definition, issuerId: tenantNym, credDefId: unqualifiedCredDefId }
}

async function replacePrivateRecords(t: TenantAgent, ids: Array<[registryId: string, credDefId: string]>, value: Record<string, unknown>) {
  const repository = t.dependencyManager.resolve(AnonCredsRevocationRegistryDefinitionPrivateRepository)
  for (const [revocationRegistryDefinitionId, credentialDefinitionId] of ids) {
    // A retried `pending` step made new keys under the same ids; the earlier ones never reached the ledger.
    for (const old of await repository.findByQuery(t.context, { revocationRegistryDefinitionId })) await repository.delete(t.context, old)
    await repository.save(
      t.context,
      new AnonCredsRevocationRegistryDefinitionPrivateRecord({ revocationRegistryDefinitionId, credentialDefinitionId, value, state: AnonCredsRevocationRegistryState.Created })
    )
  }
}

async function replaceDefinitionRecords(t: TenantAgent, records: Array<[registryId: string, AnonCredsRevocationRegistryDefinition]>) {
  const repository = t.dependencyManager.resolve(AnonCredsRevocationRegistryDefinitionRepository)
  for (const [revocationRegistryDefinitionId, revocationRegistryDefinition] of records) {
    for (const old of await repository.findByQuery(t.context, { revocationRegistryDefinitionId })) await repository.delete(t.context, old)
    const record = new AnonCredsRevocationRegistryDefinitionRecord({ revocationRegistryDefinitionId, revocationRegistryDefinition })
    // Credo serves the definition from this record first; without `issuanceType` no status list can be built (33 R0).
    record.metadata.set(AnonCredsRevocationRegistryDefinitionRecordMetadataKeys.RevocationRegistryDefinitionMetadata, { issuanceType: 'ISSUANCE_BY_DEFAULT' })
    await repository.save(t.context, record)
  }
}

async function activatePrivateRecords(t: TenantAgent, ids: string[]) {
  const repository = t.dependencyManager.resolve(AnonCredsRevocationRegistryDefinitionPrivateRepository)
  for (const revocationRegistryDefinitionId of ids) {
    const record = await repository.getByRevocationRegistryDefinitionId(t.context, revocationRegistryDefinitionId)
    record.state = AnonCredsRevocationRegistryState.Active
    await repository.update(t.context, record)
  }
}

function ledgerRegistry(t: TenantAgent, did: string): AnonCredsRegistry {
  return t.dependencyManager.resolve(AnonCredsRegistryService).getRegistryForIdentifier(t.context as AgentContext, did)
}

async function loadContext(deps: RegistryDeps, row: RegistryRow) {
  const [tenant] = await deps.db.select().from(tenants).where(eq(tenants.id, row.tenantId))
  if (!tenant?.did || !tenant.nym) throw new Error(`tenant ${row.tenantId} is not onboarded`)
  const [credDef] = await deps.db.select().from(ledgerObjects).where(eq(ledgerObjects.id, row.credentialDefinitionObjectId))
  if (!credDef?.qualifiedId || !credDef.unqualifiedId) throw new Error(`credential definition ${row.credentialDefinitionObjectId} is not published`)
  if (!credDef.revocable) throw new Error(`credential definition ${credDef.unqualifiedId} was published without revocation`)
  return { did: tenant.did, nym: tenant.nym, credDefQualifiedId: credDef.qualifiedId, credDefUnqualifiedId: credDef.unqualifiedId }
}

/** Runs one registry's state machine to `active`. Safe to call again after a crash at any step. */
async function advanceRegistry(deps: RegistryDeps, rowId: string): Promise<RegistryRow> {
  const load = async () => {
    const [row] = await deps.db.select().from(revocationRegistries).where(eq(revocationRegistries.id, rowId))
    if (!row) throw new Error(`registry ${rowId} disappeared`)
    return row
  }
  let row = await load()
  const log = deps.logger.child({ tenantId: row.tenantId, flow: 'revocation-registry', registryRowId: row.id, tag: row.tag })
  const advance = async (status: RegistryStatus, fields: Partial<RegistryRow> = {}) => {
    await deps.db.update(revocationRegistries).set({ ...fields, status, lastError: null, updatedAt: new Date() }).where(eq(revocationRegistries.id, rowId))
    log.info({ status }, 'revocation registry advanced')
  }
  const withTenant = <T>(fn: (t: TenantAgent) => Promise<T>) => deps.agent.modules.tenants.withTenantAgent({ tenantId: row.tenantId }, fn)

  try {
    const ctx = await loadContext(deps, row)
    while (IN_PROGRESS.includes(row.status)) {
      switch (row.status) {
        case 'pending': {
          const state = await withTenant(async (t) => {
            const issuer = t.dependencyManager.resolve<AnonCredsIssuerService>(AnonCredsIssuerServiceSymbol)
            const tails = t.dependencyManager.resolve(AnonCredsModuleConfig).tailsFileService
            const { credentialDefinition } = await t.modules.anoncreds.getCredentialDefinition(ctx.credDefQualifiedId)
            if (!credentialDefinition) throw new Error(`credential definition ${ctx.credDefQualifiedId} does not resolve`)
            const { revocationRegistryDefinition, revocationRegistryDefinitionPrivate } = await issuer.createRevocationRegistryDefinition(t.context, {
              issuerId: ctx.did,
              tag: row.tag,
              credentialDefinitionId: ctx.credDefQualifiedId,
              credentialDefinition,
              maximumCredentialNumber: row.size,
              tailsDirectoryPath: await tails.getTailsBasePath(t.context),
            })
            if (!revocationRegistryDefinitionPrivate) throw new Error('anoncreds returned no registry private key')
            const { tailsFileUrl } = await tails.uploadTailsFile(t.context, { revocationRegistryDefinition })
            revocationRegistryDefinition.value.tailsLocation = tailsFileUrl

            const action = await ledgerRegistry(t, ctx.did).registerRevocationRegistryDefinition(t.context, {
              revocationRegistryDefinition,
              options: { endorserMode: 'external', endorserDid: deps.endorserDid },
            })
            const a = action.revocationRegistryDefinitionState as ActionState
            if (a.state !== 'action' || !a.revocationRegistryDefinitionRequest || !a.revocationRegistryDefinitionId) {
              throw new Error(`registry request was not produced: ${a.reason ?? a.state}`)
            }
            const parsed = parseIndyRevocationRegistryId(a.revocationRegistryDefinitionId)
            const unqualifiedId = getUnqualifiedRevocationRegistryDefinitionId(parsed.namespaceIdentifier, parsed.schemaSeqNo, parsed.credentialDefinitionTag, parsed.revocationRegistryTag)
            await replacePrivateRecords(
              t,
              [[unqualifiedId, ctx.credDefUnqualifiedId], [a.revocationRegistryDefinitionId, ctx.credDefQualifiedId]],
              revocationRegistryDefinitionPrivate
            )
            return { definition: revocationRegistryDefinition, request: a.revocationRegistryDefinitionRequest, qualifiedId: a.revocationRegistryDefinitionId, unqualifiedId }
          })
          await advance('awaiting_endorsement', {
            definition: state.definition as unknown as Record<string, unknown>,
            tailsHash: state.definition.value.tailsHash,
            request: state.request,
            qualifiedId: state.qualifiedId,
            unqualifiedId: state.unqualifiedId,
          })
          break
        }
        case 'awaiting_endorsement': {
          if (!row.request) throw new Error('awaiting_endorsement without a request')
          const endorsed = await deps.endorser.endorse({ tenantId: row.tenantId, kind: 'revocationRegistryDefinition', request: row.request })
          await advance('endorsed', { endorsedRequest: endorsed })
          break
        }
        case 'endorsed': {
          if (!row.endorsedRequest || !row.definition || !row.qualifiedId || !row.unqualifiedId) throw new Error('endorsed without request, definition or ids')
          const definition = row.definition as unknown as AnonCredsRevocationRegistryDefinition
          const qualifiedId = row.qualifiedId
          const unqualifiedId = row.unqualifiedId
          const endorsedRequest = row.endorsedRequest
          const entryRequest = await withTenant(async (t) => {
            const registry = ledgerRegistry(t, ctx.did)
            const submitted = await registry.registerRevocationRegistryDefinition(t.context, { revocationRegistryDefinition: definition, options: { endorserMode: 'external', endorsedTransaction: endorsedRequest } })
            if (submitted.revocationRegistryDefinitionState.state !== 'finished') {
              // A retry after a crash that happened after submission: the ledger already has it.
              const existing = await registry.getRevocationRegistryDefinition(t.context, qualifiedId)
              if (!existing.revocationRegistryDefinition) throw new Error(`registry submission failed: ${(submitted.revocationRegistryDefinitionState as ActionState).reason}`)
              log.info('registry submission failed but it is on the ledger; treating as published')
            }
            await replaceDefinitionRecords(t, [
              [unqualifiedId, unqualifiedDefinition(definition, ctx.nym, ctx.credDefUnqualifiedId)],
              [qualifiedId, definition],
            ])
            const action = await t.modules.anoncreds.registerRevocationStatusList({
              revocationStatusList: { issuerId: ctx.did, revocationRegistryDefinitionId: qualifiedId },
              options: { endorserMode: 'external', endorserDid: deps.endorserDid },
            })
            const a = action.revocationStatusListState as ActionState
            if (a.state !== 'action' || !a.revocationStatusListRequest) throw new Error(`first status-list entry was not produced: ${a.reason ?? a.state}`)
            return a.revocationStatusListRequest
          })
          await advance('entry_awaiting_endorsement', { entryRequest })
          break
        }
        case 'entry_awaiting_endorsement': {
          if (!row.entryRequest) throw new Error('entry_awaiting_endorsement without a request')
          const endorsed = await deps.endorser.endorse({ tenantId: row.tenantId, kind: 'revocationStatusList', request: row.entryRequest })
          await advance('entry_endorsed', { endorsedEntryRequest: endorsed })
          break
        }
        case 'entry_endorsed': {
          if (!row.endorsedEntryRequest || !row.qualifiedId) throw new Error('entry_endorsed without request or id')
          const qualifiedId = row.qualifiedId
          const endorsedTransaction = row.endorsedEntryRequest
          await withTenant(async (t) => {
            const submitted = await t.modules.anoncreds.registerRevocationStatusList({
              revocationStatusList: { issuerId: ctx.did, revocationRegistryDefinitionId: qualifiedId },
              options: { endorserMode: 'external', endorsedTransaction },
            })
            if (submitted.revocationStatusListState.state !== 'finished') {
              const existing = await t.modules.anoncreds.getRevocationStatusList(qualifiedId, dateToTimestamp(new Date()), { useCache: false })
              if (!existing.revocationStatusList) throw new Error(`first status-list entry failed: ${(submitted.revocationStatusListState as ActionState).reason}`)
              log.info('first entry submission failed but the ledger has it; treating as written')
            }
            await activatePrivateRecords(t, idForms(row))
          })
          await advance('active')
          break
        }
        default:
          throw new Error(`registry is ${row.status}`)
      }
      row = await load()
    }
    return row
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await deps.db.update(revocationRegistries).set({ lastError: message, updatedAt: new Date() }).where(eq(revocationRegistries.id, rowId))
    log.error({ err: error, status: row.status }, 'revocation registry step failed')
    throw error
  }
}

const oneRunPerCredDef = singleFlight<RegistryRow | null>()

/**
 * Makes sure the cred def has a registry with room, creating or resuming the next one when there is none or the
 * active one is 80% used. Returns the registry being made, or null when nothing was needed.
 */
export function ensureRegistry(deps: RegistryDeps, tenantId: string, credentialDefinitionObjectId: string): Promise<RegistryRow | null> {
  return oneRunPerCredDef(credentialDefinitionObjectId, async () => {
    const rows = await deps.db
      .select()
      .from(revocationRegistries)
      .where(eq(revocationRegistries.credentialDefinitionObjectId, credentialDefinitionObjectId))
      .orderBy(asc(revocationRegistries.createdAt))
    const inProgress = rows.find((r) => IN_PROGRESS.includes(r.status))
    if (inProgress) return advanceRegistry(deps, inProgress.id)

    const withRoom = rows.filter((r) => r.status === 'active' && r.nextIndex < r.size)
    const roomLeft = withRoom.reduce((sum, r) => sum + (r.size - r.nextIndex), 0)
    const capacity = withRoom.reduce((sum, r) => sum + (r.size - 1), 0)
    if (withRoom.length > 0 && roomLeft > capacity * (1 - ROLLOVER_AT)) return null

    const tag = String(rows.reduce((max, r) => Math.max(max, Number(r.tag) || 0), 0) + 1)
    const [created] = await deps.db
      .insert(revocationRegistries)
      .values({ tenantId, credentialDefinitionObjectId, tag, size: deps.registrySize })
      .onConflictDoNothing()
      .returning()
    if (!created) return null
    deps.logger.info({ tenantId, credentialDefinitionObjectId, tag, size: deps.registrySize }, 'creating revocation registry')
    return advanceRegistry(deps, created.id)
  })
}

/** Published revocable cred defs that cannot issue: none of their registries is active with room. */
export function definitionsWithoutRegistry(db: Database): Promise<{ id: string; tenantId: string }[]> {
  return db
    .select({ id: ledgerObjects.id, tenantId: ledgerObjects.tenantId })
    .from(ledgerObjects)
    .innerJoin(tenants, eq(tenants.id, ledgerObjects.tenantId))
    .where(
      and(
        eq(ledgerObjects.kind, 'credential_definition'),
        eq(ledgerObjects.status, 'published'),
        eq(ledgerObjects.revocable, true),
        eq(tenants.status, 'ready'),
        sql`not exists (select 1 from ${revocationRegistries} r
                         where r.credential_definition_object_id = ${ledgerObjects.id} and r.status = 'active' and r.next_index < r.size)`
      )
    )
}

/**
 * Run once at the start: gives every cred def without a usable registry a new one, or resumes the one a crash or an
 * error interrupted. After a restore this is all of them, because dr-rebuild.sh retires the active registries. One
 * after another, so that the ledger gets no burst; one that fails is tried again by the next offer (exchanges.ts).
 */
export async function ensureRegistries(deps: RegistryDeps): Promise<void> {
  for (const { id, tenantId } of await definitionsWithoutRegistry(deps.db)) {
    // Logged and kept on the registry row by advanceRegistry.
    await ensureRegistry(deps, tenantId, id).catch(() => undefined)
  }
}

/**
 * The allocator the issuing format service uses (format.ts). Idempotent per exchange: a retried issue gets the
 * slot it had. Takes the oldest active registry with room; the one that hands out its last index goes `full`.
 */
export function slotAllocator(deps: RegistryDeps): AllocateSlot {
  return async ({ tenantId, credentialDefinitionId, credentialExchangeId }) => {
    const [credDef] = await deps.db
      .select({ id: ledgerObjects.id, revocable: ledgerObjects.revocable })
      .from(ledgerObjects)
      .where(and(eq(ledgerObjects.tenantId, tenantId), eq(ledgerObjects.unqualifiedId, credentialDefinitionId), eq(ledgerObjects.kind, 'credential_definition')))
    if (!credDef) throw new Error(`credential definition ${credentialDefinitionId} is not in tenant ${tenantId}'s catalogue`)
    if (!credDef.revocable) return null

    const slot = await deps.db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ revocationRegistryId: revocationRegistries.unqualifiedId, index: revocationAllocations.index })
        .from(revocationAllocations)
        .innerJoin(revocationRegistries, eq(revocationRegistries.id, revocationAllocations.registryId))
        .where(and(eq(revocationAllocations.tenantId, tenantId), eq(revocationAllocations.credentialExchangeId, credentialExchangeId)))
      if (existing?.revocationRegistryId) return { slot: { revocationRegistryId: existing.revocationRegistryId, index: existing.index }, registry: null }

      const taken = await tx.execute<{ id: string; unqualified_id: string; index: number; size: number }>(sql`
        update ${revocationRegistries}
           set next_index = next_index + 1,
               status = case when next_index + 1 >= size then 'full' else status end,
               updated_at = now()
         where id = (select id from ${revocationRegistries}
                      where credential_definition_object_id = ${credDef.id} and status = 'active' and next_index < size
                      order by created_at limit 1 for update skip locked)
        returning id, unqualified_id, next_index - 1 as index, size`)
      const registry = taken.rows[0]
      if (!registry) return { slot: null, registry: null }
      await tx.insert(revocationAllocations).values({ tenantId, credentialExchangeId, registryId: registry.id, index: registry.index })
      // Tells the platform the credential is revocable, from the moment it is (previousState null: not a change).
      await insertOutboxRow(tx as unknown as Database, {
        tenantId,
        recordType: 'revocation',
        recordId: credentialExchangeId,
        state: 'active',
        previousState: null,
        payload: { revocationRegistryId: registry.unqualified_id, index: registry.index },
      })
      return { slot: { revocationRegistryId: registry.unqualified_id, index: registry.index } as RevocationSlot, registry }
    })

    // Start the next registry in the background at 80%; never makes this issue wait.
    if (!slot.slot || (slot.registry && slot.registry.index >= Math.floor((slot.registry.size - 1) * ROLLOVER_AT))) {
      void ensureRegistry(deps, tenantId, credDef.id).catch(() => undefined)
    }
    if (!slot.slot) throw new Error(`no revocation registry with room for ${credentialDefinitionId}; the next one is being created, try again shortly`)
    return slot.slot
  }
}

/** Whether a revocable cred def can issue now (offers check this before going on the wire). */
export async function hasRegistryWithRoom(db: Database, credentialDefinitionObjectId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: revocationRegistries.id })
    .from(revocationRegistries)
    .where(and(eq(revocationRegistries.credentialDefinitionObjectId, credentialDefinitionObjectId), eq(revocationRegistries.status, 'active'), sql`${revocationRegistries.nextIndex} < ${revocationRegistries.size}`))
    .limit(1)
  return Boolean(row)
}

export interface RegistryUsage {
  tag: string
  status: string
  size: number
  used: number
  lastError: string | null
}

/** Registries of each given cred def, oldest first, for the catalogue view. */
export async function registryUsage(db: Database, credentialDefinitionObjectIds: string[]): Promise<Map<string, RegistryUsage[]>> {
  const usage = new Map<string, RegistryUsage[]>()
  if (credentialDefinitionObjectIds.length === 0) return usage
  const rows = await db
    .select()
    .from(revocationRegistries)
    .where(and(inArray(revocationRegistries.credentialDefinitionObjectId, credentialDefinitionObjectIds), notInArray(revocationRegistries.status, ['failed'])))
    .orderBy(asc(revocationRegistries.createdAt))
  for (const row of rows) {
    const list = usage.get(row.credentialDefinitionObjectId) ?? []
    list.push({ tag: row.tag, status: row.status, size: row.size, used: row.nextIndex - 1, lastError: row.lastError })
    usage.set(row.credentialDefinitionObjectId, list)
  }
  return usage
}
