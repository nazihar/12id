/**
 * Local check of revocation (implement/32 R2) through agent-service's own code against a local ledger:
 * onboarding, a revocable cred def with its registry, issuing, proofs with `non_revoked`, suspend / reinstate /
 * revoke through the worker, revoking an erased exchange, and a registry rolling over when full.
 *
 * Everything runs in this process: endorser-service's API (its real policy) signing with a throwaway ENDORSER DID,
 * agent-service's root agent, a Credo holder standing in for the phone, and a file server for the tails files (the
 * edge's job). Needs a von-network (`/register`, `/genesis`) and the Phase 2 Postgres.
 *
 *   LEDGER_URL=http://localhost:9000 INDY_NAMESPACE=twelveid:r0 node scripts/dev-revocation-check.ts
 */
import '@12id/credo-base/bindings.ts'
import { anoncreds, askar, indyVdr } from '@12id/credo-base/bindings.ts'

import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { provisionStoreIfMissing } from '@12id/credo-base/askar-postgres.ts'
import { AnonCredsModule, BasicTailsFileService, DidCommCredentialV1Protocol, DidCommProofV1Protocol, LegacyIndyDidCommCredentialFormatService, LegacyIndyDidCommProofFormatService } from '@credo-ts/anoncreds'
import { AskarModule } from '@credo-ts/askar'
import { Agent, DidsModule, TypedArrayEncoder } from '@credo-ts/core'
import { DidCommAutoAcceptCredential, DidCommAutoAcceptProof, DidCommCredentialState, DidCommHttpOutboundTransport, DidCommModule, DidCommProofState } from '@credo-ts/didcomm'
import { IndyVdrAnonCredsRegistry, IndyVdrIndyDidResolver, IndyVdrModule, IndyVdrSovDidResolver } from '@credo-ts/indy-vdr'
import { DidCommHttpInboundTransport, agentDependencies } from '@credo-ts/node'
import { eq } from 'drizzle-orm'
import pino from 'pino'

import type { BindResult, TenantBindings } from '../../endorser-service/src/db/bindings.ts'
import { type AuditEntry, buildEndorserApi } from '../../endorser-service/src/http/endorser-api.ts'
import { createRootAgent } from '../src/agent/root-agent.ts'
import { loadConfig } from '../src/config.ts'
import { createDatabase } from '../src/db/client.ts'
import { ensureDatabase, runMigrations } from '../src/db/migrate.ts'
import { outbox, revocationRegistries } from '../src/db/schema.ts'
import { createEndorserClient } from '../src/endorser/endorser-client.ts'
import { PendingCorrelations } from '../src/events/correlation.ts'
import { startOutboxListener } from '../src/events/outbox-listener.ts'
import { type ExchangeDeps, createInvitation, eraseExchange, offerCredential, requestProof } from '../src/exchanges/exchanges.ts'
import { publishCredentialDefinition, publishSchema } from '../src/ledger/catalogue.ts'
import { RevocationError, requestRevocationChange } from '../src/revocation/changes.ts'
import { type RegistryDeps, hasRegistryWithRoom, slotAllocator } from '../src/revocation/registries.ts'
import { processPendingRevocations } from '../src/revocation/worker.ts'
import { createTenantRecord, onboardTenant } from '../src/tenants/onboarding.ts'

const LEDGER_URL = process.env.LEDGER_URL ?? 'http://localhost:9000'
const NAMESPACE = process.env.INDY_NAMESPACE ?? 'twelveid:r0'
const PG = { host: '127.0.0.1:55432', user: 'postgres', password: 'spike-only' }
const PORTS = { didcomm: 3611, tails: 3612, holder: 3613, endorser: 3614 }
/** Small, so a rollover happens: 5 credentials per registry, the next one started at the 4th. */
const REGISTRY_SIZE = 6

const run = `revcheck${Date.now()}`
const tailsDir = join(tmpdir(), `12id-${run}`, 'tails')
const holderDir = join(tmpdir(), `12id-${run}`, 'holder')
mkdirSync(tailsDir, { recursive: true })
mkdirSync(holderDir, { recursive: true })
const logger = pino({ level: process.env.LOG_LEVEL ?? 'warn' })
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const checks: Record<string, boolean> = {}
const notes: Record<string, unknown> = {}
const cleanup: Array<() => Promise<unknown>> = []

function check(name: string, ok: boolean, detail?: unknown) {
  checks[name] = ok
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`)
}

async function until<T>(what: string, ms: number, probe: () => Promise<T | null | undefined | false>): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await probe()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await sleep(500)
  }
}

let passed = false
try {
  const genesis = await (await fetch(`${LEDGER_URL}/genesis`)).text()
  const genesisSha = createHash('sha256').update(genesis).digest('hex')

  // --- tails files over HTTP (the edge in production) ---------------------------------------------------------
  const tailsServer = createServer((request, response) => {
    const hash = request.url?.match(/^\/tails\/([1-9A-HJ-NP-Za-km-z]+)$/)?.[1]
    const path = hash ? join(tailsDir, hash) : ''
    if (!hash || !existsSync(path)) return void response.writeHead(404).end()
    response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': statSync(path).size })
    createReadStream(path).pipe(response)
  }).listen(PORTS.tails)
  cleanup.push(async () => tailsServer.close())

  // --- endorser: a throwaway ENDORSER DID, endorser-service's real API and policy ---------------------------------
  const ledgerModules = (tails: BasicTailsFileService) => ({
    indyVdr: new IndyVdrModule({ indyVdr, networks: [{ isProduction: false, indyNamespace: NAMESPACE, genesisTransactions: genesis, connectOnStartup: true }] }),
    anoncreds: new AnonCredsModule({ anoncreds, registries: [new IndyVdrAnonCredsRegistry()], tailsFileService: tails }),
    dids: new DidsModule({ resolvers: [new IndyVdrIndyDidResolver(), new IndyVdrSovDidResolver()] }),
  })
  const endorserAgent = new Agent({
    dependencies: agentDependencies,
    modules: { askar: new AskarModule({ askar, store: { id: `endorser-${run}`, key: randomBytes(32).toString('base64url'), database: { type: 'sqlite', config: { inMemory: true } } } }), ...ledgerModules(new BasicTailsFileService()) },
  })
  await endorserAgent.initialize()
  cleanup.push(() => endorserAgent.shutdown())
  const { keyId, publicJwk } = await endorserAgent.kms.createKey({ type: { kty: 'OKP', crv: 'Ed25519' } })
  const publicKey = TypedArrayEncoder.fromBase64Url((publicJwk as { x: string }).x)
  const endorserNym = TypedArrayEncoder.toBase58(publicKey.slice(0, 16))
  const endorserDid = `did:indy:${NAMESPACE}:${endorserNym}`
  const registered = await fetch(`${LEDGER_URL}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ did: endorserNym, verkey: TypedArrayEncoder.toBase58(publicKey), alias: run, role: 'ENDORSER' }) })
  if (!registered.ok) throw new Error(`endorser registration failed: ${registered.status}`)
  await until('endorser DID import', 60_000, async () => {
    try {
      await endorserAgent.dids.import({ did: endorserDid, keys: [{ kmsKeyId: keyId, didDocumentRelativeKeyId: '#verkey' }], overwrite: true })
      return true
    } catch {
      return false
    }
  })

  const bindingMap = new Map<string, string>()
  const bindings: TenantBindings = {
    nymForTenant: async (tenantId) => bindingMap.get(tenantId) ?? null,
    bind: async (tenantId, nym): Promise<BindResult> => {
      const existing = bindingMap.get(tenantId)
      if (existing && existing !== nym) return { result: 'conflict', reason: 'bound to another nym' }
      bindingMap.set(tenantId, nym)
      return { result: existing ? 'already_bound' : 'bound', nym }
    },
  }
  const audit: AuditEntry[] = []
  const token = randomBytes(24).toString('hex')
  const endorserApi = buildEndorserApi({
    logger,
    token,
    endorserNym,
    bindings,
    sign: (request) => endorserAgent.modules.indyVdr.endorseTransaction(request, endorserDid),
    audit: { record: async (entry) => void audit.push(entry) },
  })
  await endorserApi.listen({ host: '127.0.0.1', port: PORTS.endorser })
  cleanup.push(() => endorserApi.close())

  // --- agent-service ---------------------------------------------------------------------------------------------
  const config = loadConfig({
    INDY_NAMESPACE: NAMESPACE,
    GENESIS_URL: `${LEDGER_URL}/genesis`,
    GENESIS_SHA256: genesisSha,
    DIDCOMM_ENDPOINT: `http://127.0.0.1:${PORTS.didcomm}`,
    DIDCOMM_PORT: String(PORTS.didcomm),
    ASKAR_STORE_ID: run,
    ASKAR_STORE_KEY: randomBytes(32).toString('base64url'),
    POSTGRES_HOST: PG.host,
    POSTGRES_USER: PG.user,
    POSTGRES_PASSWORD: PG.password,
    DATABASE_URL: `postgresql://${PG.user}:${PG.password}@${PG.host}/agent_${run}`,
    ENDORSER_DID: endorserDid,
    ENDORSER_SERVICE_URL: `http://127.0.0.1:${PORTS.endorser}`,
    ENDORSER_SERVICE_TOKEN: token,
    TAILS_DIR: tailsDir,
    TAILS_BASE_URL: `http://127.0.0.1:${PORTS.tails}/tails`,
  })
  await ensureDatabase(config.DATABASE_URL)
  await runMigrations(config.DATABASE_URL)
  const { pool, db } = createDatabase(config.DATABASE_URL)
  cleanup.push(() => pool.end())
  const endorser = createEndorserClient({ baseUrl: config.ENDORSER_SERVICE_URL, token })
  let registryDeps: RegistryDeps | undefined
  const agent = await createRootAgent(config, logger, { allocateSlot: (input) => slotAllocator(registryDeps!)(input) })
  await provisionStoreIfMissing(agent)
  await agent.initialize()
  cleanup.push(() => agent.shutdown())
  registryDeps = { agent, db, endorser, endorserDid, logger, registrySize: REGISTRY_SIZE }
  const catalogue = { ...registryDeps, tailsBaseUrl: config.TAILS_BASE_URL }
  const pending = new PendingCorrelations()
  const stopOutbox = startOutboxListener(agent, db, logger, pending)
  cleanup.push(async () => stopOutbox())
  const exchanges: ExchangeDeps = { agent, db, didcommEndpoint: config.DIDCOMM_ENDPOINT, logger, pendingCorrelations: pending, startRegistry: () => undefined }

  // --- tenant, schema, revocable cred def + registry ----------------------------------------------------------
  const tenantId = await createTenantRecord(registryDeps, `${run}-bank`)
  const tenant = await onboardTenant(registryDeps, tenantId)
  check('tenant onboarded', tenant.status === 'ready', tenant.did)
  const schema = await publishSchema(catalogue, tenantId, { name: `${run}-account`, version: '1.0', attributes: ['name', 'expiresOn'] })
  let started = performance.now()
  const credDef = await publishCredentialDefinition(catalogue, tenantId, schema.id)
  notes.publishSeconds = Math.round((performance.now() - started) / 100) / 10
  const [firstRegistry] = await db.select().from(revocationRegistries).where(eq(revocationRegistries.credentialDefinitionObjectId, credDef.id))
  check('cred def published revocable with an active registry', credDef.revocable && firstRegistry?.status === 'active', { credDef: credDef.unqualifiedId, registry: firstRegistry?.unqualifiedId })
  check('endorser signed 113 and the first 114 only', audit.filter((a) => a.allowed).map((a) => a.kind).join(',') === 'nym,schema,credentialDefinition,revocationRegistryDefinition,revocationStatusList', audit.map((a) => `${a.kind}:${a.allowed}`))

  // --- holder (the phone) ---------------------------------------------------------------------------------------
  const holder = new Agent({
    dependencies: agentDependencies,
    modules: {
      askar: new AskarModule({ askar, store: { id: `holder-${run}`, key: randomBytes(32).toString('base64url'), database: { type: 'sqlite', config: { inMemory: true } } } }),
      ...ledgerModules(new BasicTailsFileService({ tailsDirectoryPath: holderDir })),
      didcomm: new DidCommModule({
        endpoints: [`http://127.0.0.1:${PORTS.holder}`],
        transports: { outbound: [new DidCommHttpOutboundTransport()], inbound: [new DidCommHttpInboundTransport({ port: PORTS.holder })] },
        useDidSovPrefixWhereAllowed: true,
        connections: { autoAcceptConnections: true },
        credentials: { autoAcceptCredentials: DidCommAutoAcceptCredential.Always, credentialProtocols: [new DidCommCredentialV1Protocol({ indyCredentialFormat: new LegacyIndyDidCommCredentialFormatService() })] },
        proofs: { autoAcceptProofs: DidCommAutoAcceptProof.Never, proofProtocols: [new DidCommProofV1Protocol({ indyProofFormat: new LegacyIndyDidCommProofFormatService() })] },
      }),
    },
  })
  await holder.initialize()
  cleanup.push(() => holder.shutdown())
  const invitation = await createInvitation(exchanges, tenantId, { multiUse: false })
  const received = await holder.modules.didcomm.oob.receiveInvitationFromUrl(invitation.invitationUrl, { label: 'holder' })
  await holder.modules.didcomm.connections.returnWhenIsConnected(received.connectionRecord!.id, { timeoutMs: 30_000 })
  const connectionId = await until('issuer connection', 30_000, async () =>
    agent.modules.tenants.withTenantAgent({ tenantId }, async (t) => (await t.modules.didcomm.connections.findAllByOutOfBandId(invitation.outOfBandId))[0]?.id)
  )

  const issue = async (name: string) => {
    const done = new Promise<void>((resolve) => {
      const sub = holder.events.observable<any>('DidCommCredentialStateChanged').subscribe((event) => {
        if (event.payload.credentialExchangeRecord.state === DidCommCredentialState.Done) {
          sub.unsubscribe()
          resolve()
        }
      })
    })
    const offered = await offerCredential(exchanges, tenantId, { connectionId, credentialDefinitionObjectId: credDef.id, values: { name, expiresOn: '20301231' } })
    await Promise.race([done, sleep(30_000).then(() => Promise.reject(new Error(`credential ${name} not done`)))])
    // The issuer's side finishes when the holder's ack arrives.
    await until(`issuer side of ${name} done`, 30_000, async () =>
      agent.modules.tenants.withTenantAgent({ tenantId }, async (t) => (await t.modules.didcomm.credentials.findById(offered.credentialExchangeId))?.state === DidCommCredentialState.Done)
    )
    return offered.credentialExchangeId
  }

  /** A proof through agent-service's builder (non_revoked from = to = now); the holder answers with Credo's selection. */
  const prove = async (): Promise<boolean> => {
    const holderRequest = new Promise<string>((resolve) => {
      const sub = holder.events.observable<any>('DidCommProofStateChanged').subscribe((event) => {
        if (event.payload.proofRecord.state === DidCommProofState.RequestReceived) {
          sub.unsubscribe()
          resolve(event.payload.proofRecord.id)
        }
      })
    })
    const request = await requestProof(exchanges, tenantId, { connectionId, name: 'check', groups: [{ key: 'g', attributes: ['name'], credentialDefinitionIds: [credDef.unqualifiedId!] }] })
    const holderRecordId = await holderRequest
    try {
      const selected = await holder.modules.didcomm.proofs.selectCredentialsForRequest({ proofExchangeRecordId: holderRecordId })
      await holder.modules.didcomm.proofs.acceptRequest({ proofExchangeRecordId: holderRecordId, proofFormats: selected.proofFormats })
    } catch {
      return false
    }
    return until('verifier result', 30_000, async () =>
      agent.modules.tenants.withTenantAgent({ tenantId }, async (t) => {
        const record = await t.modules.didcomm.proofs.findById(request.proofExchangeId)
        if (record?.state === DidCommProofState.Done) return { verified: record.isVerified === true }
        if (record?.state === DidCommProofState.Abandoned) return { verified: false }
        return null
      })
    ).then((r) => r.verified)
  }

  const change = async (exchangeId: string, op: 'revoke' | 'suspend' | 'reinstate') => {
    await requestRevocationChange(db, tenantId, exchangeId, op)
    const t0 = performance.now()
    const settled = await processPendingRevocations(agent, db, logger)
    await sleep(1_500)
    return { settled, ms: Math.round(performance.now() - t0) }
  }

  // --- issue, prove, suspend, reinstate, revoke --------------------------------------------------------------
  started = performance.now()
  const first = await issue('Alice')
  notes.firstIssueMs = Math.round(performance.now() - started)
  check('issued credential proves', await prove())
  notes.suspend = await change(first, 'suspend')
  check('suspended: no proof', !(await prove()))
  notes.reinstate = await change(first, 'reinstate')
  check('reinstated: proves', await prove())
  notes.revoke = await change(first, 'revoke')
  check('revoked: no proof', !(await prove()))
  let refused = false
  try {
    await requestRevocationChange(db, tenantId, first, 'reinstate')
  } catch (error) {
    refused = error instanceof RevocationError && error.status === 409
  }
  check('reinstate after revoke refused', refused)

  const outboxRows = (await db.select().from(outbox).where(eq(outbox.recordType, 'revocation'))).filter((r) => r.recordId === first).sort((a, b) => a.id - b.id)
  check('outbox: revocable from issue, then each change once the ledger has it', outboxRows.map((r) => `${r.previousState ?? '-'}>${r.state}`).join(',') === '->active,active>suspended,suspended>active,active>revoked', outboxRows.map((r) => [r.previousState, r.state]))

  // --- an erased exchange stays revocable (decision 6) --------------------------------------------------------
  const second = await issue('Bob')
  const erased = await eraseExchange(exchanges, tenantId, 'credential', second)
  check('exchange erased', erased.erased)
  const revokeErased = await change(second, 'revoke')
  notes.revokeErased = revokeErased
  check('erased exchange revoked on the ledger', revokeErased.settled === 1)

  // --- a burst of changes becomes one entry -------------------------------------------------------------------
  const third = await issue('Carol')
  const fourth = await issue('Dave')
  await requestRevocationChange(db, tenantId, third, 'suspend')
  await requestRevocationChange(db, tenantId, fourth, 'suspend')
  const burst = await processPendingRevocations(agent, db, logger)
  check('two changes settled in one run', burst === 2)

  // --- rollover: registry 1 is full after 5 credentials; registry 2 was started at the 4th ---------------------
  await issue('Erin')
  await until('second registry active', 90_000, async () => (await db.select().from(revocationRegistries).where(eq(revocationRegistries.credentialDefinitionObjectId, credDef.id))).find((r) => r.tag === '2' && r.status === 'active'))
  const registries = await db.select().from(revocationRegistries).where(eq(revocationRegistries.credentialDefinitionObjectId, credDef.id))
  check('registry 1 full, registry 2 active', registries.find((r) => r.tag === '1')?.status === 'full' && registries.find((r) => r.tag === '2')?.status === 'active', registries.map((r) => [r.tag, r.status, r.nextIndex]))
  check('offers still accepted', await hasRegistryWithRoom(db, credDef.id))
  const sixth = await issue('Frank')
  check('credential from registry 2 proves', await prove())
  notes.sixth = sixth
  notes.endorsements = audit.map((a) => `${a.kind}:${a.allowed ? 'allowed' : a.reason}`)

  passed = Object.values(checks).every(Boolean)
} catch (error) {
  console.error('revocation check FAILED:', error)
} finally {
  console.log('\nnotes:', JSON.stringify(notes, null, 2))
  for (const fn of cleanup.reverse()) await fn().catch(() => undefined)
}

console.log(`\n=== revocation check ${passed ? 'PASSED' : 'FAILED'} (${Object.values(checks).filter(Boolean).length}/${Object.keys(checks).length}) ===`)
process.exit(passed ? 0 : 1)
