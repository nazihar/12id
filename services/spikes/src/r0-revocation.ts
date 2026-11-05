/**
 * Spike R0 (implement/32-credential-revocation.md): revocation on Credo 0.7 with our author/endorser flow,
 * against a local von-network. Throwaway; results go to implement/33-credential-revocation-findings.md.
 *
 *   GENESIS_URL=http://localhost:9000/genesis GENESIS_SHA256=<sha> INDY_NAMESPACE=twelveid:r0 \
 *   LEDGER_REGISTER_URL=http://localhost:9000/register node src/r0-revocation.ts
 *
 * Needs the local Postgres (127.0.0.1:55432). Ports 3601 (issuer), 3602 (tails files), 3603 (holder).
 *
 * Questions (plan R0):
 *   Q1  the legacy indy format issues a revocable credential through a subclass
 *   Q2  registry definition and status lists through the external endorser, private key kept
 *   Q3  does a REVOC_REG_ENTRY from the role-less tenant need the endorser?
 *   Q4  suspend (revoke) → refused; reinstate (issued) → passes; revoke → refused
 *   Q5  a presentation built on the status list from before the suspension is refused (with `from`)
 *   Q6  a non-revocable credential answers a request with `non_revoked`
 *   Q7  a corrupted tails file on the holder
 *   M   tails size and creation time at 1,000 / 10,000 / 100,000; issuance and proof times
 */
import './bindings.ts'
import { anoncreds, askar, indyVdr } from './bindings.ts'

import { AsyncLocalStorage } from 'node:async_hooks'
import { randomBytes } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  AnonCredsCredentialMetadataKey,
  AnonCredsIssuerServiceSymbol,
  AnonCredsModule,
  AnonCredsRegistryService,
  AnonCredsRevocationRegistryDefinitionPrivateRecord,
  AnonCredsRevocationRegistryDefinitionPrivateRepository,
  AnonCredsRevocationRegistryDefinitionRecord,
  AnonCredsRevocationRegistryDefinitionRecordMetadataKeys,
  AnonCredsRevocationRegistryDefinitionRepository,
  AnonCredsRevocationRegistryState,
  BasicTailsFileService,
  DidCommCredentialV1Protocol,
  DidCommProofV1Protocol,
  LegacyIndyDidCommCredentialFormatService,
  LegacyIndyDidCommProofFormatService,
  dateToTimestamp,
  fetchCredentialDefinition,
  fetchRevocationStatusList,
  getUnqualifiedCredentialDefinitionId,
  getUnqualifiedRevocationRegistryDefinitionId,
  parseIndyCredentialDefinitionId,
  parseIndyRevocationRegistryId,
} from '@credo-ts/anoncreds'
import { AskarModule, AskarMultiWalletDatabaseScheme } from '@credo-ts/askar'
import { Agent, type AgentContext, CacheModule, DidsModule, InMemoryLruCache, LogLevel } from '@credo-ts/core'
import {
  DidCommAutoAcceptCredential,
  DidCommAutoAcceptProof,
  DidCommCredentialState,
  DidCommHttpOutboundTransport,
  DidCommModule,
  DidCommProofState,
} from '@credo-ts/didcomm'
import { IndyVdrAnonCredsRegistry, IndyVdrIndyDidRegistrar, IndyVdrIndyDidResolver, IndyVdrModule, IndyVdrSovDidResolver } from '@credo-ts/indy-vdr'
import { DidCommHttpInboundTransport, agentDependencies } from '@credo-ts/node'
import { TenantsModule } from '@credo-ts/tenants'

import { INDY_NAMESPACE, createEndorserAgent, createSpikeEndorserDid, env, loadGenesis, withTimeout } from './common.ts'
import { checkEndorsementPolicy, onboardTenant } from './ledger.ts'
import { PlainLogger } from './logger.ts'

const runId = `r0${Date.now()}`
const ISSUER_PORT = 3601
const TAILS_PORT = 3602
const HOLDER_PORT = 3603
const ISSUER_ENDPOINT = `http://127.0.0.1:${ISSUER_PORT}`
const TAILS_BASE_URL = `http://127.0.0.1:${TAILS_PORT}/tails`
const REGISTRY_SIZE = Number(process.env.REGISTRY_SIZE ?? 1000)
const workDir = join(tmpdir(), `12id-${runId}`)
const issuerTailsDir = join(workDir, 'issuer-tails')
const holderDir = join(workDir, 'holder')
/** Where Credo's BasicTailsFileService keeps downloaded tails files. */
const holderTailsDir = join(holderDir, 'anoncreds', 'tails')
mkdirSync(issuerTailsDir, { recursive: true })
mkdirSync(holderDir, { recursive: true })

const results: Record<string, unknown> = {}
const verdicts: Record<string, boolean> = {}
const cleanup: Array<() => Promise<unknown>> = []
const log = (...args: unknown[]) => console.log(...args)
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const logLevel = process.env.LOG_LEVEL === 'debug' ? LogLevel.Debug : LogLevel.Warn

// --- tails files: written by the issuer, served over HTTP (the edge's job in production) ---------------------------

/** Writes tails files into one directory named by their hash; the URL is `${TAILS_BASE_URL}/<hash>`. */
class SpikeTailsFileService extends BasicTailsFileService {
  private readonly dir: string
  private readonly baseUrl: string
  public constructor(dir: string, baseUrl: string) {
    super({ tailsDirectoryPath: dir })
    this.dir = dir
    this.baseUrl = baseUrl
  }
  public override async getTailsBasePath(): Promise<string> {
    return this.dir
  }
  public override async uploadTailsFile(_agentContext: AgentContext, options: { revocationRegistryDefinition: { value: { tailsLocation: string; tailsHash: string } } }) {
    const { tailsLocation, tailsHash } = options.revocationRegistryDefinition.value
    const target = join(this.dir, tailsHash)
    if (tailsLocation !== target && existsSync(tailsLocation)) renameSync(tailsLocation, target)
    return { tailsFileUrl: `${this.baseUrl}/${tailsHash}` }
  }
  public override async getTailsFile(agentContext: AgentContext, options: { revocationRegistryDefinition: { value: { tailsLocation: string; tailsHash: string } } }) {
    const local = join(this.dir, options.revocationRegistryDefinition.value.tailsHash)
    if (existsSync(local)) return { tailsFilePath: local }
    return super.getTailsFile(agentContext, options as never)
  }
}

function serveTails(dir: string) {
  const server = createServer((request, response) => {
    const hash = request.url?.match(/^\/tails\/([1-9A-HJ-NP-Za-km-z]+)$/)?.[1]
    const path = hash ? join(dir, hash) : null
    if (!path || !existsSync(path)) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': statSync(path).size })
    createReadStream(path).pipe(response)
  })
  server.listen(TAILS_PORT)
  return server
}

// --- Q1: the legacy indy format with revocation --------------------------------------------------------------------

interface RevocationInput {
  revocationRegistryDefinitionId: string
  revocationRegistryIndex: number
  revocationStatusList: unknown
}
const revocationInput = new AsyncLocalStorage<RevocationInput>()
let injections = 0

/** Registry per revocable cred def (unqualified id) and its next index; production keeps this in agent-service's DB. */
const registries = new Map<string, { revocationRegistryDefinitionId: string; nextIndex: number; size: number }>()

/**
 * Credo 0.7's legacy format never passes a registry to `createCredential`. This subclass allocates an index for a
 * revocable cred def and hands registry, index and status list to the issuer service through an async context, so
 * Credo's own value encoding (not exported) is reused.
 */
class RevocableLegacyIndyCredentialFormatService extends LegacyIndyDidCommCredentialFormatService {
  public override async acceptRequest(agentContext: AgentContext, options: Parameters<LegacyIndyDidCommCredentialFormatService['acceptRequest']>[1]) {
    try {
      return await this.acceptRevocable(agentContext, options)
    } catch (error) {
      console.error('acceptRequest failed:', error)
      throw error
    }
  }

  private async acceptRevocable(agentContext: AgentContext, options: Parameters<LegacyIndyDidCommCredentialFormatService['acceptRequest']>[1]) {
    const request = options.requestAttachment.getDataAsJson<{ cred_def_id: string }>()
    const { credentialDefinition } = await fetchCredentialDefinition(agentContext, request.cred_def_id)
    const registry = registries.get(request.cred_def_id)
    if (!credentialDefinition.value.revocation) return super.acceptRequest(agentContext, options)
    if (!registry) throw new Error(`no active registry for revocable ${request.cred_def_id}`)
    if (registry.nextIndex > registry.size) throw new Error(`registry ${registry.revocationRegistryDefinitionId} is full`)
    const index = registry.nextIndex++
    const { revocationStatusList } = await fetchRevocationStatusList(agentContext, registry.revocationRegistryDefinitionId, dateToTimestamp(new Date()))
    const result = await revocationInput.run(
      { revocationRegistryDefinitionId: registry.revocationRegistryDefinitionId, revocationRegistryIndex: index, revocationStatusList },
      () => super.acceptRequest(agentContext, options)
    )
    options.credentialExchangeRecord.metadata.add(AnonCredsCredentialMetadataKey, {
      revocationRegistryId: registry.revocationRegistryDefinitionId,
      credentialRevocationId: String(index),
    })
    options.credentialExchangeRecord.setTags({ anonCredsRevocationRegistryId: registry.revocationRegistryDefinitionId, anonCredsCredentialRevocationId: String(index) })
    return result
  }
}

/** Wraps the issuer service instance: `createCredential` gets the revocation input of the current async context. */
function decorateIssuer(agent: { dependencyManager: Agent['dependencyManager'] }) {
  const issuer = agent.dependencyManager.resolve<{ createCredential: (ctx: AgentContext, options: Record<string, unknown>) => Promise<unknown> }>(AnonCredsIssuerServiceSymbol)
  const original = issuer.createCredential.bind(issuer)
  issuer.createCredential = (ctx, options) => {
    const input = revocationInput.getStore()
    if (input) injections++
    return original(ctx, input ? { ...options, ...input } : options)
  }
}

// --- agents --------------------------------------------------------------------------------------------------------

async function ledgerModules(tailsFileService: BasicTailsFileService) {
  return {
    indyVdr: new IndyVdrModule({ indyVdr, networks: [{ isProduction: false, indyNamespace: INDY_NAMESPACE, genesisTransactions: await loadGenesis(), connectOnStartup: true }] }),
    anoncreds: new AnonCredsModule({ anoncreds, registries: [new IndyVdrAnonCredsRegistry()], tailsFileService }),
    dids: new DidsModule({ registrars: [new IndyVdrIndyDidRegistrar()], resolvers: [new IndyVdrIndyDidResolver(), new IndyVdrSovDidResolver()] }),
  }
}

function didcomm(options: { port: number; credentialFormat: LegacyIndyDidCommCredentialFormatService; autoAcceptProofs: boolean }) {
  return new DidCommModule({
    endpoints: [`http://127.0.0.1:${options.port}`],
    transports: { outbound: [new DidCommHttpOutboundTransport()], inbound: [new DidCommHttpInboundTransport({ port: options.port })] },
    useDidSovPrefixWhereAllowed: true,
    connections: { autoAcceptConnections: true },
    credentials: {
      autoAcceptCredentials: DidCommAutoAcceptCredential.Always,
      credentialProtocols: [new DidCommCredentialV1Protocol({ indyCredentialFormat: options.credentialFormat })],
    },
    proofs: {
      autoAcceptProofs: options.autoAcceptProofs ? DidCommAutoAcceptProof.Always : DidCommAutoAcceptProof.Never,
      proofProtocols: [new DidCommProofV1Protocol({ indyProofFormat: new LegacyIndyDidCommProofFormatService() })],
    },
  })
}

async function createIssuerRoot() {
  const agent = new Agent({
    config: { logger: new PlainLogger(logLevel, 'issuer') },
    dependencies: agentDependencies,
    modules: {
      askar: new AskarModule({
        askar,
        multiWalletDatabaseScheme: AskarMultiWalletDatabaseScheme.ProfilePerWallet,
        store: {
          id: `spike_${runId}`,
          key: randomBytes(32).toString('base64url'),
          database: {
            type: 'postgres',
            config: { host: env('POSTGRES_HOST', '127.0.0.1:55432'), connectTimeout: 10 },
            credentials: {
              account: env('POSTGRES_USER', 'postgres'),
              password: env('POSTGRES_PASSWORD', 'spike-only'),
              adminAccount: env('POSTGRES_USER', 'postgres'),
              adminPassword: env('POSTGRES_PASSWORD', 'spike-only'),
            },
          },
        },
      }),
      ...(await ledgerModules(new SpikeTailsFileService(issuerTailsDir, TAILS_BASE_URL))),
      cache: new CacheModule({ cache: new InMemoryLruCache({ limit: 500 }) }),
      didcomm: didcomm({ port: ISSUER_PORT, credentialFormat: new RevocableLegacyIndyCredentialFormatService(), autoAcceptProofs: true }),
      tenants: new TenantsModule({ sessionLimit: 20, sessionAcquireTimeout: 10_000 }),
    },
  })
  await agent.modules.askar.provisionStore()
  await agent.initialize()
  decorateIssuer(agent)
  return agent
}

async function createHolder() {
  const agent = new Agent({
    config: { logger: new PlainLogger(logLevel, 'holder') },
    dependencies: agentDependencies,
    modules: {
      askar: new AskarModule({ askar, store: { id: `holder-${runId}`, key: randomBytes(32).toString('base64url'), database: { type: 'sqlite', config: { inMemory: true } } } }),
      ...(await ledgerModules(new BasicTailsFileService({ tailsDirectoryPath: holderDir }))),
      didcomm: didcomm({ port: HOLDER_PORT, credentialFormat: new LegacyIndyDidCommCredentialFormatService(), autoAcceptProofs: false }),
    },
  })
  await agent.initialize()
  return agent
}

type IssuerRoot = Awaited<ReturnType<typeof createIssuerRoot>>
type Holder = Awaited<ReturnType<typeof createHolder>>
// biome-ignore lint: tenant agents inherit the root's modules at runtime; the types do not say so.
type TenantAgent = any

// --- endorsement (endorser-service policy for 113 and 114, R1) -----------------------------------------------------

interface LedgerRequest {
  identifier?: string
  endorser?: string
  signature?: string
  signatures?: Record<string, string>
  operation: { type: string; credDefId?: string; revocRegDefId?: string; [key: string]: unknown }
}

function checkRevocationPolicy(kind: 'revRegDef' | 'revRegEntry', request: string, endorserNym: string, tenantNym: string): string | null {
  const r = JSON.parse(request) as LedgerRequest
  const expected = kind === 'revRegDef' ? '113' : '114'
  if (String(r.operation.type) !== expected) return `expected type ${expected}, got ${r.operation.type}`
  if (r.identifier !== tenantNym) return 'author is not the tenant'
  if (r.endorser !== endorserNym) return 'endorser field does not name our endorser'
  if (!r.signature) return 'author signature missing'
  if (r.signatures) return 'already multi-signed'
  const ref = kind === 'revRegDef' ? r.operation.credDefId : r.operation.revocRegDefId
  const prefix = kind === 'revRegDef' ? `${tenantNym}:3:` : `${tenantNym}:4:`
  if (typeof ref !== 'string' || !ref.startsWith(prefix)) return `${kind === 'revRegDef' ? 'credDefId' : 'revocRegDefId'} ${String(ref)} is not the tenant's`
  return null
}

// --- proofs --------------------------------------------------------------------------------------------------------

function todayNumber() {
  const d = new Date()
  return d.getUTCFullYear() * 10_000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate()
}

function proofRequest(credDefIds: string[], nonRevoked: 'from-to' | 'to-only' | 'none') {
  const restrictions = credDefIds.map((id) => ({ cred_def_id: id }))
  const now = Math.floor(Date.now() / 1000)
  return {
    name: 'r0',
    version: '1.0',
    requested_attributes: { g: { names: ['name'], restrictions } },
    requested_predicates: { g_not_expired: { name: 'expiresOn', p_type: '>=' as const, p_value: todayNumber(), restrictions } },
    ...(nonRevoked === 'from-to' ? { non_revoked: { from: now, to: now } } : nonRevoked === 'to-only' ? { non_revoked: { to: now } } : {}),
  }
}

interface ProofOutcome {
  verified: boolean
  verifierState?: string
  verifierError?: string
  holderError?: string
  holderSaw?: unknown
  ms: number
}

/** Runs one proof: the issuer tenant asks, the holder selects (optionally forcing a timestamp) and answers. */
async function runProof(
  root: IssuerRoot,
  holder: Holder,
  ctx: { tenantId: string; connectionId: string },
  request: ReturnType<typeof proofRequest>,
  options: { forceTimestamp?: number } = {}
): Promise<ProofOutcome> {
  const started = performance.now()
  const holderRequest = new Promise<string>((resolve) => {
    const sub = holder.events.observable<any>('DidCommProofStateChanged').subscribe((event) => {
      if (event.payload.proofRecord.state === DidCommProofState.RequestReceived) {
        sub.unsubscribe()
        resolve(event.payload.proofRecord.id)
      }
    })
  })
  let verifierRecordId = ''
  const verifierEnd = new Promise<{ state: string; isVerified?: boolean; errorMessage?: string }>((resolve) => {
    const sub = root.events.observable<any>('DidCommProofStateChanged').subscribe((event) => {
      const record = event.payload.proofRecord
      if (record.id !== verifierRecordId) return
      if ([DidCommProofState.Done, DidCommProofState.Abandoned, DidCommProofState.Declined].includes(record.state)) {
        sub.unsubscribe()
        resolve({ state: record.state, isVerified: record.isVerified, errorMessage: record.errorMessage })
      }
    })
  })
  await root.modules.tenants.withTenantAgent({ tenantId: ctx.tenantId }, async (t: TenantAgent) => {
    const record = await t.modules.didcomm.proofs.requestProof({ connectionId: ctx.connectionId, protocolVersion: 'v1', proofFormats: { indy: request } })
    verifierRecordId = record.id
  })
  const holderRecordId = await withTimeout(holderRequest, 30_000, 'holder proof request')

  let holderSaw: unknown
  try {
    const available = await holder.modules.didcomm.proofs.getCredentialsForRequest({ proofExchangeRecordId: holderRecordId })
    const indy = (available.proofFormats as any).indy
    holderSaw = Object.fromEntries(
      Object.entries(indy.attributes as Record<string, any[]>).map(([k, v]) => [k, v.map((c) => ({ credDefId: c.credentialInfo.credentialDefinitionId, revoked: c.revoked, timestamp: c.timestamp }))])
    )
    let formats: any
    if (options.forceTimestamp !== undefined) {
      // A dishonest holder: ignore Credo's revocation filter and build the presentation on an old status list.
      const unfiltered = await holder.modules.didcomm.proofs.getCredentialsForRequest({ proofExchangeRecordId: holderRecordId, proofFormats: { indy: { filterByNonRevocationRequirements: false } } as never })
      const candidate = (unfiltered.proofFormats as any).indy.attributes.g[0]
      if (!candidate) throw new Error('no candidate even without the revocation filter')
      const ts = options.forceTimestamp
      formats = { indy: { attributes: { g: { credentialId: candidate.credentialId, credentialInfo: candidate.credentialInfo, revealed: true, timestamp: ts } }, predicates: { g_not_expired: { credentialId: candidate.credentialId, credentialInfo: candidate.credentialInfo, timestamp: ts } }, selfAttestedAttributes: {} } }
    } else {
      formats = (await holder.modules.didcomm.proofs.selectCredentialsForRequest({ proofExchangeRecordId: holderRecordId })).proofFormats
    }
    await holder.modules.didcomm.proofs.acceptRequest({ proofExchangeRecordId: holderRecordId, proofFormats: formats })
  } catch (error) {
    await root.modules.tenants.withTenantAgent({ tenantId: ctx.tenantId }, async (t: TenantAgent) => t.modules.didcomm.proofs.deleteById(verifierRecordId).catch(() => undefined))
    return { verified: false, holderError: (error as Error).message, holderSaw, ms: Math.round(performance.now() - started) }
  }
  try {
    const end = await withTimeout(verifierEnd, 30_000, 'verifier result')
    return { verified: end.state === DidCommProofState.Done && end.isVerified === true, verifierState: end.state, verifierError: end.errorMessage, holderSaw, ms: Math.round(performance.now() - started) }
  } catch (error) {
    return { verified: false, verifierError: (error as Error).message, holderSaw, ms: Math.round(performance.now() - started) }
  }
}

async function issue(root: IssuerRoot, holder: Holder, ctx: { tenantId: string; connectionId: string; holderConnectionId: string }, credDefId: string, name: string) {
  const started = performance.now()
  const done = new Promise<any>((resolve) => {
    const sub = holder.events.observable<any>('DidCommCredentialStateChanged').subscribe((event) => {
      const record = event.payload.credentialExchangeRecord
      if (record.connectionId === ctx.holderConnectionId && record.state === DidCommCredentialState.Done) {
        sub.unsubscribe()
        resolve(record)
      }
    })
  })
  await root.modules.tenants.withTenantAgent({ tenantId: ctx.tenantId }, async (t: TenantAgent) => {
    await t.modules.didcomm.credentials.offerCredential({
      connectionId: ctx.connectionId,
      protocolVersion: 'v1',
      credentialFormats: { indy: { credentialDefinitionId: credDefId, attributes: [{ name: 'name', value: name }, { name: 'employeeNumber', value: '1815' }, { name: 'expiresOn', value: '20301231' }] } },
    })
  })
  const record = await withTimeout(done, 60_000, `credential ${name}`)
  const holderCredential = (await holder.modules.anoncreds.getCredentials({ credentialDefinitionId: credDefId })).find((c: any) => c.attributes.name === name)
  return { ms: Math.round(performance.now() - started), exchangeId: record.id, revocationRegistryId: holderCredential?.revocationRegistryId ?? null, credentialRevocationId: holderCredential?.credentialRevocationId ?? null }
}

// --- run -----------------------------------------------------------------------------------------------------------

let passed = false
try {
  const tailsServer = serveTails(issuerTailsDir)
  cleanup.push(async () => tailsServer.close())

  const endorser = await createEndorserAgent()
  cleanup.push(() => endorser.shutdown())
  const endorserIdentity = await createSpikeEndorserDid(endorser, `${runId}-endorser`)
  const endorserNym = endorserIdentity.nym
  log('spike endorser DID:', endorserIdentity.did)

  const root = await createIssuerRoot()
  cleanup.push(() => root.shutdown())

  // Onboarding (T2 flow) also publishes a NON-revocable cred def (tag 'default'): the "old" definition for Q6.
  const tenant = await onboardTenant(root as never, endorser, endorserIdentity.did, {
    label: `${runId}-bank`,
    schemaName: `${runId}-account`,
    attributes: ['name', 'employeeNumber', 'expiresOn'],
  })
  log('tenant:', tenant.did, 'old cred def:', tenant.unqualifiedCredentialDefinitionId)
  const withTenant = <T>(fn: (t: TenantAgent) => Promise<T>) => root.modules.tenants.withTenantAgent({ tenantId: tenant.tenantId }, fn as never) as Promise<T>

  const endorse = async (kind: 'revRegDef' | 'revRegEntry' | 'credDef', request: string) => {
    const refusal =
      kind === 'credDef'
        ? checkEndorsementPolicy({ kind: 'credDef', request, endorserNym, expectedAuthor: tenant.nym })
        : checkRevocationPolicy(kind, request, endorserNym, tenant.nym)
    if (refusal) throw new Error(`endorser policy refused ${kind}: ${refusal}`)
    return endorser.modules.indyVdr.endorseTransaction(request, endorserIdentity.did)
  }

  // --- revocable cred def (tag 'revocable'), external endorser ------------------------------------------------
  const credDef = await withTenant(async (t) => {
    const action = await t.modules.anoncreds.registerCredentialDefinition({
      credentialDefinition: { issuerId: tenant.did, schemaId: tenant.schemaId, tag: 'revocable' },
      options: { supportRevocation: true, endorserMode: 'external', endorserDid: endorserIdentity.did },
    })
    const s = action.credentialDefinitionState
    if (s.state !== 'action') throw new Error(`revocable cred def: ${JSON.stringify(s)}`)
    const endorsed = await endorse('credDef', s.credentialDefinitionRequest)
    const done = await t.modules.anoncreds.registerCredentialDefinition({
      credentialDefinition: s.credentialDefinition,
      options: { supportRevocation: true, endorserMode: 'external', endorsedTransaction: endorsed },
    })
    if (done.credentialDefinitionState.state !== 'finished') throw new Error(`revocable cred def submit: ${JSON.stringify(done.credentialDefinitionState)}`)
    const id = done.credentialDefinitionState.credentialDefinitionId as string
    const c = parseIndyCredentialDefinitionId(id)
    return { id, unqualified: getUnqualifiedCredentialDefinitionId(c.namespaceIdentifier, c.schemaSeqNo, c.tag) }
  })
  log('revocable cred def:', credDef.unqualified)

  // --- M: tails size and creation time (local only, nothing published) -----------------------------------------
  const sizing: Array<{ size: number; seconds: number; tailsBytes: number }> = []
  await withTenant(async (t) => {
    const issuer = t.dependencyManager.resolve(AnonCredsIssuerServiceSymbol)
    const { credentialDefinition } = await t.modules.anoncreds.getCredentialDefinition(credDef.id)
    for (const size of (process.env.SIZES ?? '1000,10000,100000').split(',').map(Number)) {
      const dir = join(workDir, `sizing-${size}`)
      mkdirSync(dir, { recursive: true })
      const started = performance.now()
      const { revocationRegistryDefinition } = await issuer.createRevocationRegistryDefinition(t.context, {
        issuerId: tenant.did, tag: `sizing${size}`, credentialDefinitionId: credDef.id, credentialDefinition, maximumCredentialNumber: size, tailsDirectoryPath: dir,
      })
      sizing.push({ size, seconds: Math.round((performance.now() - started) / 100) / 10, tailsBytes: statSync(revocationRegistryDefinition.value.tailsLocation).size })
      rmSync(dir, { recursive: true, force: true })
      log('  sizing:', sizing.at(-1))
    }
  })
  results.sizing = sizing

  // --- Q2: registry definition through the external endorser, private key saved BEFORE endorsement -------------
  const registry = await withTenant(async (t) => {
    const issuer = t.dependencyManager.resolve(AnonCredsIssuerServiceSymbol)
    const tails = new SpikeTailsFileService(issuerTailsDir, TAILS_BASE_URL)
    const ledger = t.dependencyManager.resolve(AnonCredsRegistryService).getRegistryForIdentifier(t.context, tenant.did)
    const { credentialDefinition } = await t.modules.anoncreds.getCredentialDefinition(credDef.id)

    const created = performance.now()
    const { revocationRegistryDefinition, revocationRegistryDefinitionPrivate } = await issuer.createRevocationRegistryDefinition(t.context, {
      issuerId: tenant.did, tag: '1', credentialDefinitionId: credDef.id, credentialDefinition, maximumCredentialNumber: REGISTRY_SIZE, tailsDirectoryPath: issuerTailsDir,
    })
    const { tailsFileUrl } = await tails.uploadTailsFile(t.context, { revocationRegistryDefinition })
    revocationRegistryDefinition.value.tailsLocation = tailsFileUrl

    const action = await ledger.registerRevocationRegistryDefinition(t.context, { revocationRegistryDefinition, options: { endorserMode: 'external', endorserDid: endorserIdentity.did } })
    const a = action.revocationRegistryDefinitionState as any
    if (a.state !== 'action') throw new Error(`rev reg def: ${JSON.stringify(a)}`)
    const id = a.revocationRegistryDefinitionId as string
    // Legacy wire = unqualified ids, and Credo looks registry records up by the exact id: keep them unqualified.
    const parsed = parseIndyRevocationRegistryId(id)
    const unqualifiedId = getUnqualifiedRevocationRegistryDefinitionId(parsed.namespaceIdentifier, parsed.schemaSeqNo, parsed.credentialDefinitionTag, parsed.revocationRegistryTag)
    const unqualifiedDefinition = { ...revocationRegistryDefinition, issuerId: tenant.nym, credDefId: credDef.unqualified }
    log('  113 operation keys:', Object.keys(JSON.parse(a.revocationRegistryDefinitionRequest).operation))
    // The private key, saved before the endorsement round trip (the trap in plan 32 gap 2). Under BOTH ids:
    // issuing (legacy wire) looks it up by the unqualified id, the status-list calls by the qualified one.
    const privateRepo0 = t.dependencyManager.resolve(AnonCredsRevocationRegistryDefinitionPrivateRepository)
    for (const [rid, cid] of [[unqualifiedId, credDef.unqualified], [id, credDef.id]]) {
      await privateRepo0.save(t.context, new AnonCredsRevocationRegistryDefinitionPrivateRecord({ revocationRegistryDefinitionId: rid, credentialDefinitionId: cid, value: revocationRegistryDefinitionPrivate, state: AnonCredsRevocationRegistryState.Created }))
    }
    const endorsed = await endorse('revRegDef', a.revocationRegistryDefinitionRequest)
    const done = await ledger.registerRevocationRegistryDefinition(t.context, { revocationRegistryDefinition, options: { endorserMode: 'external', endorsedTransaction: endorsed } })
    if (done.revocationRegistryDefinitionState.state !== 'finished') throw new Error(`rev reg def submit: ${JSON.stringify(done.revocationRegistryDefinitionState)}`)
    const defRepo = t.dependencyManager.resolve(AnonCredsRevocationRegistryDefinitionRepository)
    // Status lists are resolved from the local record first and need issuanceType in its metadata.
    for (const [rid, definition] of [[unqualifiedId, unqualifiedDefinition], [id, revocationRegistryDefinition]] as const) {
      const record = new AnonCredsRevocationRegistryDefinitionRecord({ revocationRegistryDefinitionId: rid, revocationRegistryDefinition: definition })
      record.metadata.set(AnonCredsRevocationRegistryDefinitionRecordMetadataKeys.RevocationRegistryDefinitionMetadata, { issuanceType: 'ISSUANCE_BY_DEFAULT' })
      await defRepo.save(t.context, record)
    }

    // Initial status list (ISSUANCE_BY_DEFAULT: every index issued).
    const listAction = await t.modules.anoncreds.registerRevocationStatusList({ revocationStatusList: { issuerId: tenant.did, revocationRegistryDefinitionId: id }, options: { endorserMode: 'external', endorserDid: endorserIdentity.did } })
    const l = listAction.revocationStatusListState as any
    if (l.state !== 'action') throw new Error(`status list: ${JSON.stringify(l)}`)
    log('  114 operation keys:', Object.keys(JSON.parse(l.revocationStatusListRequest).operation))
    const listEndorsed = await endorse('revRegEntry', l.revocationStatusListRequest)
    const listDone = await t.modules.anoncreds.registerRevocationStatusList({ revocationStatusList: { issuerId: tenant.did, revocationRegistryDefinitionId: id }, options: { endorserMode: 'external', endorsedTransaction: listEndorsed } })
    if (listDone.revocationStatusListState.state !== 'finished') throw new Error(`status list submit: ${JSON.stringify(listDone.revocationStatusListState)}`)

    const privateRepo = t.dependencyManager.resolve(AnonCredsRevocationRegistryDefinitionPrivateRepository)
    for (const rid of [unqualifiedId, id]) {
      const privateRecord = await privateRepo.getByRevocationRegistryDefinitionId(t.context, rid)
      privateRecord.state = AnonCredsRevocationRegistryState.Active
      await privateRepo.update(t.context, privateRecord)
    }
    return {
      id,
      unqualified: unqualifiedId,
      tailsUrl: tailsFileUrl,
      initialTimestamp: listDone.revocationStatusListState.revocationStatusList?.timestamp as number,
      seconds: Math.round((performance.now() - created) / 100) / 10,
    }
  })
  log('registry:', registry)
  results.registry = registry
  registries.set(credDef.unqualified, { revocationRegistryDefinitionId: registry.unqualified, nextIndex: 1, size: REGISTRY_SIZE })
  verdicts['Q2 registry via external endorser'] = true

  // Endorser policy probes for 113/114 (refusals expected).
  results.policyProbes = {
    entryForOtherTenantsRegistry: checkRevocationPolicy('revRegEntry', JSON.stringify({ identifier: tenant.nym, endorser: endorserNym, signature: 'x', operation: { type: '114', revocRegDefId: 'Other111111111111111111:4:x' } }), endorserNym, tenant.nym),
    defForOtherTenantsCredDef: checkRevocationPolicy('revRegDef', JSON.stringify({ identifier: tenant.nym, endorser: endorserNym, signature: 'x', operation: { type: '113', credDefId: 'Other111111111111111111:3:CL:1:x' } }), endorserNym, tenant.nym),
    entryDisguisedAsDef: checkRevocationPolicy('revRegDef', JSON.stringify({ identifier: tenant.nym, endorser: endorserNym, signature: 'x', operation: { type: '114', revocRegDefId: `${tenant.nym}:4:x` } }), endorserNym, tenant.nym),
  }

  // --- holder, connection --------------------------------------------------------------------------------------
  const holder = await createHolder()
  cleanup.push(() => holder.shutdown())
  const invitation = await withTenant(async (t) => {
    const oob = await t.modules.didcomm.oob.createInvitation({ label: 'r0-bank' })
    return { id: oob.id, url: oob.outOfBandInvitation.toUrl({ domain: ISSUER_ENDPOINT }) }
  })
  const received = await holder.modules.didcomm.oob.receiveInvitationFromUrl(invitation.url, { label: 'r0-holder' })
  const holderConnectionId = received.connectionRecord!.id
  await holder.modules.didcomm.connections.returnWhenIsConnected(holderConnectionId, { timeoutMs: 30_000 })
  const connectionId = await withTenant(async (t) => {
    for (let i = 0; i < 60; i++) {
      const [c] = await t.modules.didcomm.connections.findAllByOutOfBandId(invitation.id)
      if (c) return (await t.modules.didcomm.connections.returnWhenIsConnected(c.id, { timeoutMs: 30_000 })).id
      await sleep(500)
    }
    throw new Error('issuer has no connection')
  })
  const ctx = { tenantId: tenant.tenantId, connectionId, holderConnectionId }

  // --- Q1: issue ------------------------------------------------------------------------------------------------
  const revocable = await issue(root, holder, ctx, credDef.unqualified, 'Alice revocable')
  const old = await issue(root, holder, ctx, tenant.unqualifiedCredentialDefinitionId, 'Alice old')
  results.issued = { revocable, old, injections }
  verdicts['Q1 revocable credential from the legacy format'] = [registry.unqualified, registry.id].includes(revocable.revocationRegistryId as string) && revocable.credentialRevocationId === '1' && injections === 1

  // --- proofs ---------------------------------------------------------------------------------------------------
  const proofs: Record<string, ProofOutcome> = {}
  proofs.revocableActive = await runProof(root, holder, ctx, proofRequest([credDef.unqualified], 'from-to'))
  proofs.revocableNoInterval = await runProof(root, holder, ctx, proofRequest([credDef.unqualified], 'none'))
  proofs.oldWithNonRevoked = await runProof(root, holder, ctx, proofRequest([tenant.unqualifiedCredentialDefinitionId], 'from-to'))
  proofs.oldWithoutNonRevoked = await runProof(root, holder, ctx, proofRequest([tenant.unqualifiedCredentialDefinitionId], 'none'))
  proofs.bothDefsListed = await runProof(root, holder, ctx, proofRequest([tenant.unqualifiedCredentialDefinitionId, credDef.unqualified], 'from-to'))
  verdicts['Q6 non-revocable credential answers non_revoked'] = proofs.oldWithNonRevoked.verified
  verdicts['baseline revocable proof'] = proofs.revocableActive.verified
  // Credo's holder downloads the tails file at its first proof, not when it stores the credential.
  const holderTails = readdirTails()
  results.holderTailsFiles = holderTails

  // --- Q3: a REVOC_REG_ENTRY without the endorser --------------------------------------------------------------
  results.entryWithoutEndorser = await withTenant(async (t) => {
    const r = await t.modules.anoncreds.updateRevocationStatusList({
      revocationStatusList: { revocationRegistryDefinitionId: registry.id, revokedCredentialIndexes: [REGISTRY_SIZE - 1] },
      options: { endorserMode: 'internal', endorserDid: tenant.did },
    })
    return { state: r.revocationStatusListState.state, reason: (r.revocationStatusListState as any).reason }
  })
  // Not the first entry for this registry, so it is an EDIT: indy-node's edit_revoc_reg_entry is owner_constraint (no endorser).
  verdicts['Q3 later entry accepted from the owner alone'] = (results.entryWithoutEndorser as any).state === 'finished'

  const updateStatus = async (change: { revoked?: number[]; issued?: number[] }) =>
    withTenant(async (t) => {
      const started = performance.now()
      const list = { revocationRegistryDefinitionId: registry.id, revokedCredentialIndexes: change.revoked, issuedCredentialIndexes: change.issued }
      const action = await t.modules.anoncreds.updateRevocationStatusList({ revocationStatusList: list, options: { endorserMode: 'external', endorserDid: endorserIdentity.did } })
      const a = action.revocationStatusListState as any
      if (a.state !== 'action') throw new Error(`update: ${JSON.stringify(a)}`)
      const endorsed = await endorse('revRegEntry', a.revocationStatusListRequest)
      const done = await t.modules.anoncreds.updateRevocationStatusList({ revocationStatusList: list, options: { endorserMode: 'external', endorsedTransaction: endorsed } })
      if (done.revocationStatusListState.state !== 'finished') throw new Error(`update submit: ${JSON.stringify(done.revocationStatusListState)}`)
      return { timestamp: done.revocationStatusListState.revocationStatusList?.timestamp as number, ms: Math.round(performance.now() - started) }
    })

  // --- Q4/Q5: suspend, stale timestamp, reinstate, corrupt tails, revoke ---------------------------------------
  const index = Number(revocable.credentialRevocationId)
  const suspended = await updateStatus({ revoked: [index] })
  await sleep(2_000)
  proofs.suspended = await runProof(root, holder, ctx, proofRequest([credDef.unqualified], 'from-to'))
  proofs.staleWithFrom = await runProof(root, holder, ctx, proofRequest([credDef.unqualified], 'from-to'), { forceTimestamp: registry.initialTimestamp })
  proofs.staleToOnly = await runProof(root, holder, ctx, proofRequest([credDef.unqualified], 'to-only'), { forceTimestamp: registry.initialTimestamp })
  proofs.suspendedNoInterval = await runProof(root, holder, ctx, proofRequest([credDef.unqualified], 'none'))
  const reinstated = await updateStatus({ issued: [index] })
  await sleep(2_000)
  proofs.reinstated = await runProof(root, holder, ctx, proofRequest([credDef.unqualified], 'from-to'))

  // Q7: corrupt the holder's cached tails file (flip bytes in the middle), prove, restore.
  const tailsPath = join(holderTailsDir, holderTails[0] ?? 'missing')
  if (existsSync(tailsPath)) {
    const original = readFileSync(tailsPath)
    const corrupted = Buffer.from(original)
    for (let i = Math.floor(corrupted.length / 2); i < Math.floor(corrupted.length / 2) + 64; i++) corrupted[i] = corrupted[i]! ^ 0xff
    writeFileSync(tailsPath, corrupted)
    proofs.corruptedTails = await runProof(root, holder, ctx, proofRequest([credDef.unqualified], 'from-to'))
    writeFileSync(tailsPath, original)
  }

  const revoked = await updateStatus({ revoked: [index] })
  await sleep(2_000)
  proofs.revoked = await runProof(root, holder, ctx, proofRequest([credDef.unqualified], 'from-to'))
  results.ledgerWrites = { suspended, reinstated, revoked }

  // Batch: 30 indexes in one entry (issue none; indexes beyond the one issued are still valid slots).
  const batch = await updateStatus({ revoked: Array.from({ length: 30 }, (_, i) => i + 10) })
  results.batchOf30 = batch

  verdicts['Q4 suspended refused'] = !proofs.suspended.verified
  verdicts['Q5 stale timestamp refused with from'] = !proofs.staleWithFrom.verified
  verdicts['Q4 reinstated passes'] = proofs.reinstated.verified
  verdicts['Q4 revoked refused'] = !proofs.revoked.verified
  results.proofs = proofs

  // --- M: issuance and proof timings ----------------------------------------------------------------------------
  const timings = { revocableIssue: [] as number[], oldIssue: [] as number[], revocableProof: [] as number[], oldProof: [] as number[] }
  for (let i = 0; i < 3; i++) {
    timings.revocableIssue.push((await issue(root, holder, ctx, credDef.unqualified, `Timing r${i}`)).ms)
    timings.oldIssue.push((await issue(root, holder, ctx, tenant.unqualifiedCredentialDefinitionId, `Timing o${i}`)).ms)
  }
  // Fresh holder credentials only: the first revocable one is revoked now.
  for (let i = 0; i < 3; i++) {
    timings.revocableProof.push((await runProof(root, holder, ctx, proofRequest([credDef.unqualified], 'from-to'))).ms)
    timings.oldProof.push((await runProof(root, holder, ctx, proofRequest([tenant.unqualifiedCredentialDefinitionId], 'none'))).ms)
  }
  results.timings = timings

  passed = Object.values(verdicts).every(Boolean)
} catch (error) {
  console.error('R0 FAILED:', error)
} finally {
  console.log('\nresults:', JSON.stringify(results, null, 2))
  console.log('\nverdicts:', JSON.stringify(verdicts, null, 2))
  for (const fn of cleanup.reverse()) await fn().catch(() => undefined)
}

function readdirTails(): string[] {
  try {
    return readdirSync(holderTailsDir).filter((f) => /^[1-9A-HJ-NP-Za-km-z]{40,}$/.test(f))
  } catch {
    return []
  }
}

console.log(`\n=== R0 ${passed ? 'PASSED' : 'FAILED'} ===`)
process.exit(passed ? 0 : 1)
