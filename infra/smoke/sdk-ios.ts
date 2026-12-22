/**
 * smoke:sdk-ios (implement/38, S3): the 1·2 iD sample app (sdk-ios/sample, debug build) in the iOS Simulator against
 * staging. Everything server-side goes through the public platform API and is observed through signed webhooks. The
 * iOS counterpart of sdk-android.ts and sdk-android-dropped.ts.
 *
 * Runs on a Mac. The app's debug build takes commands from files in its own folder (Debug/DebugCommands.swift), can
 * break its connection to the organisation's agent (FaultyConnection.swift), and can stop itself at a chosen moment.
 *
 * Plumbing and env as sdk-android.ts: the tunnel `ssh -N -R 3200:127.0.0.1:3201 12id-staging`, PLATFORM_API_KEY,
 * PLATFORM_TENANT_ID, CRED_DEF_ID (optional). Build the app and start a Simulator first:
 *   cd sdk-ios/sample && xcodebuild build -scheme Sample -destination 'platform=iOS Simulator,name=iPhone 17' -derivedDataPath DerivedData
 *   xcrun simctl boot 'iPhone 17'
 * SIMULATOR picks the device (default: booted), APP_PATH the built app. ONLY=7,8 runs those steps after 1 and 2.
 *
 * Steps: 1 fresh install → Ready; 2 connect; 3 expected offer → pending → accept → done; 4 offer pushed while the app is
 * open → declined; 5 the open, idle app sends no pickups for 60 s; 6 an offer without a push is collected when the app
 * opens; 7 push to the suspended app: offer collected in the background, a second one inside the 30 s wake-up debounce by
 * the follow-up checks; 8 push to an app that is not running; 9 proof → verified, second one declined; 10 suspended
 * credential offers no candidate, reinstated one proves again; 11–17 the connection breaks while the user answers
 * (implement/40); 18 the app is stopped while it stores a card, and has the card after the next start (I8); 19 restart
 * keeps the mediator connection and the credentials; 20 a wiped wallet with a spent invitation recovers.
 */
import { execFile, spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { promisify } from 'node:util'

import { consoleClient, env, now, offerAttributes, platformClient, publishCatalogue, sleep, startReceiver } from './platform-common.ts'

const APP = 'com.onetwoid.sample'
const appPath = env('APP_PATH', new URL('../../sdk-ios/sample/DerivedData/Build/Products/Debug-iphonesimulator/Sample.app', import.meta.url).pathname)
const device = env('SIMULATOR', 'booted')
const api = platformClient(env('PLATFORM_API', 'https://api.12id.naziharitsolution.com'), env('PLATFORM_API_KEY'))
// Setup routes are console only (review K1): publishing, templates, the webhook endpoint.
const setup = consoleClient()
const webhookUrl = env('WEBHOOK_URL', 'https://smoke-issuer.12id.naziharitsolution.com/webhook')
const externalId = `sdk-ios-${Date.now()}`
const only = process.env.ONLY?.split(',').map(Number)

// --- the Simulator ---------------------------------------------------------------------------------------------------
// Asynchronous on purpose: this process also serves the webhook receiver and the stand-in customer backend.
const execFileAsync = promisify(execFile)
const simctl = async (...args: string[]) => (await execFileAsync('xcrun', ['simctl', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })).stdout.trim()

interface Dump {
  state: string
  error?: string
  connections?: { id: string; label: string; status: string }[]
  credentials?: { id: string; attributes: Record<string, string> }[]
  offers?: { id: string; attributes: Record<string, string> }[]
  proofRequests?: { id: string; name: string }[]
  /** STATUS only: credential id → active | revoked | notRevocable | unknown. */
  statuses?: Record<string, string>
  /** STATUS only: proof request id → group key → candidate credential ids. */
  candidates?: Record<string, Record<string, string[]>>
  /** ACCEPT_TWICE only. */
  outcomes?: string[]
}

let folder = ''
let commands = 0
const launch = () => simctl('launch', device, APP)
const terminate = () => simctl('terminate', device, APP).catch(() => undefined)
/** Another app in front puts ours in the background; iOS suspends it some seconds later. */
const toBackground = () => simctl('launch', device, 'com.apple.Preferences')
const appLog = () => (existsSync(`${folder}/app.log`) ? readFileSync(`${folder}/app.log`, 'utf8') : '')
/** The SDK logs one line per mediator pickup. */
const pickups = () => appLog().split('\n').filter((l) => l.includes('mediator pickup ('))

async function push() {
  const child = spawn('xcrun', ['simctl', 'push', device, APP, '-'], { stdio: ['pipe', 'ignore', 'pipe'] })
  let stderr = ''
  child.stderr.on('data', (chunk) => (stderr += chunk))
  child.stdin.end(JSON.stringify({ aps: { 'content-available': 1 }, type: 'wallet.sync_requested' }))
  const code = await new Promise((resolve) => child.on('close', resolve))
  if (code !== 0) throw new Error(`simctl push failed: ${stderr.trim()}`)
}

/** Gives the app a command and returns its answer: the app's state, or the error. */
async function tell(name: string, extras: Record<string, unknown> = {}, timeoutMs = 60_000): Promise<Dump> {
  const base = `${folder}/${++commands}`
  writeFileSync(`${base}.command.tmp`, JSON.stringify({ name, ...extras }))
  renameSync(`${base}.command.tmp`, `${base}.command.json`)
  await simctl('spawn', device, 'notifyutil', '-p', 'com.onetwoid.sample.command')
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (existsSync(`${base}.reply.json`)) return JSON.parse(readFileSync(`${base}.reply.json`, 'utf8')) as Dump
    await sleep(200)
  }
  // The app would still run it at its next start.
  rmSync(`${base}.command.json`, { force: true })
  throw new Error(`${name}: no answer within ${timeoutMs} ms`)
}
async function action(name: string, extras: Record<string, unknown> = {}, timeoutMs?: number): Promise<Dump> {
  const dump = await tell(name, extras, timeoutMs)
  if (dump.error) throw new Error(`${name}: ${dump.error}`)
  return dump
}
/** Reads the app's state (a local read: DUMP never asks the mediator) until `done` holds. */
async function waitForDump(label: string, done: (d: Dump) => boolean, timeoutMs = 60_000): Promise<Dump> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const dump = await action('DUMP', {}, Math.max(1_000, deadline - Date.now()))
    if (done(dump)) return dump
    await sleep(1_000)
  }
  throw new Error(`timed out waiting for ${label}`)
}
const waitReady = (timeoutMs = 120_000) => waitForDump('Ready', (d) => d.state === 'ready', timeoutMs)
/** The action must fail the way an app can act on. */
async function failsAsUnavailable(name: string) {
  const { error } = await tell(name)
  if (!error?.startsWith('networkUnavailable')) throw new Error(`${name}: expected networkUnavailable, got ${error ?? 'no error'}`)
}
const drop = (when: 'before' | 'after') => action('DROP', { when })
const expect = (condition: boolean, message: string) => {
  if (!condition) throw new Error(message)
}

// --- the organisation ------------------------------------------------------------------------------------------------
let secret = ''
const wallets = new Map<string, string>()
const tokenRequests = { count: 0 }
const receiver = startReceiver(Number(env('RECEIVER_PORT', '3201')), { secret: () => secret, walletBackend: { api, wallets, requests: tokenRequests } })
let connectionId = ''
let credDefId = ''
let walletId = ''
const issued: string[] = []

const offer = async (name: string) =>
  (await api.must<{ id: string }>('POST', '/v1/credentials/offer', { connectionId, credentialDefinitionId: credDefId, attributes: offerAttributes(name), externalId })).id
const expectedOffer = async (name: string) => {
  await action('EXPECT')
  const id = await offer(name)
  await waitForDump('the offer', (d) => d.offers?.length === 1)
  return id
}
const final = async (type: 'credential' | 'proof', id: string, timeoutMs = 120_000) => {
  const hit = await receiver.waitFor(`${type} ${id.slice(0, 8)} at its end`, (e) => e.type === `${type}.state_changed` && e.event.data.id === id && ['done', 'abandoned', 'declined'].includes(String(e.event.data.state)), timeoutMs)
  return String(hit.event.data.state)
}
const wakeUp = (after: number) =>
  receiver.waitFor('wallet.sync_requested', (e) => e.type === 'wallet.sync_requested' && e.event.data.walletId === walletId && receiver.events.indexOf(e) >= after, 30_000)
const wakeUps = (after: number) => receiver.events.slice(after).filter((e) => e.type === 'wallet.sync_requested' && e.event.data.walletId === walletId).length
/** The platform sends at most one wake-up per wallet every 30 s. */
const pastTheDebounce = () => sleep(32_000)
const cards = async () => (await action('DUMP')).credentials?.length ?? 0
/** `count` cards more than before, no offer left, and the organisation sees `done`. */
const stored = async (ids: string[], before: number) => {
  for (const id of ids) {
    const state = await final('credential', id)
    expect(state === 'done', `credential ${state}`)
  }
  const dump = await waitForDump('the card, and no offer', (d) => d.offers?.length === 0 && (d.credentials?.length ?? 0) > before, 30_000)
  const count = dump.credentials!.length - before
  expect(count === ids.length, `${count} new card(s) for ${ids.length} offer(s)`)
  issued.push(...ids)
  return `done, ${count} new card(s)`
}

let templateId: string | undefined
const proofRequest = async () => {
  if (!templateId) {
    templateId = (await setup.must<{ id: string }>('POST', '/v1/proof-templates', { name: 'smoke-sdk-ios', groups: [{ key: 'employee', attributes: ['name', 'department'], credentials: [{ credentialDefinitionId: credDefId }] }] })).id
    await sleep(3_000)
  }
  if ((await cards()) === 0) {
    const id = await expectedOffer('for-the-proof')
    await action('ACCEPT_OFFERS')
    await stored([id], 0)
  }
  await action('EXPECT')
  const sent = await api.must<{ id: string }>('POST', '/v1/proofs/request', { connectionId, templateId, externalId })
  await waitForDump('the proof request', (d) => d.proofRequests?.length === 1)
  return sent.id
}
const verified = async (id: string) => {
  const state = await final('proof', id)
  const view = await api.must<{ verified: boolean | null; disclosed: unknown }>('GET', `/v1/proofs/${id}`)
  await waitForDump('no proof request left', (d) => d.proofRequests?.length === 0, 30_000)
  expect(state === 'done' && view.verified === true, `proof ${state}, verified=${view.verified}`)
  return `done, verified ${JSON.stringify(view.disclosed ?? {})}`
}
const revocation = (id: string, status: string) =>
  receiver.waitFor(`${id.slice(0, 8)} ${status}`, (e) => e.type === 'credential.revocation_changed' && e.event.data.id === id && (e.event.data.revocation as { status?: string } | null)?.status === status, 120_000)

const results: string[] = []
const step = async (n: number, title: string, run: () => Promise<string>) => {
  if (n > 2 && only && !only.includes(n)) return
  console.log(`\n=== ${n} ${title} ===`)
  const startedAt = Date.now()
  const detail = await run()
  results.push(`${n} ${title}: ${detail} (${((Date.now() - startedAt) / 1000).toFixed(1)} s)`)
  console.log(`  [${now()}] ${detail}`)
}

let passed = false
try {
  await receiver.listening
  const endpoint = await setup.must<{ secret?: string }>('PUT', '/v1/webhook', { url: webhookUrl })
  secret = endpoint.secret ?? (await setup.must<{ secret: string }>('POST', '/v1/webhook/rotate-secret')).secret
  credDefId = process.env.CRED_DEF_ID ?? (await publishCatalogue(setup, 'smoke-badge')).credentialDefinitionLedgerId

  await step(1, 'fresh install', async () => {
    await terminate()
    await simctl('uninstall', device, APP).catch(() => undefined)
    await simctl('install', device, appPath)
    folder = `${await simctl('get_app_container', device, APP, 'data')}/Documents/smoke`
    mkdirSync(folder, { recursive: true })
    const startedAt = Date.now()
    await launch()
    await waitReady()
    walletId = [...wallets.values()][0] ?? ''
    expect(!!walletId, 'the app never asked the backend for a wallet token')
    return `Ready after ${((Date.now() - startedAt) / 1000).toFixed(1)} s, token requests: ${tokenRequests.count}`
  })
  await step(2, 'connect', async () => {
    const invitation = await api.must<{ invitationId: string; invitationUrl: string }>('POST', '/v1/connections/invitations', { externalId })
    await action('CONNECT', { url: invitation.invitationUrl })
    const connected = await receiver.waitFor('connection completed', (e) => e.type === 'connection.state_changed' && e.event.data.invitationId === invitation.invitationId && e.event.data.state === 'completed', 120_000)
    connectionId = connected.event.data.id as string
    const dump = await waitForDump('the connection', (d) => d.connections?.[0]?.status === 'connected', 30_000)
    return `completed; the app lists ${dump.connections!.length} connection ("${dump.connections![0]!.label}")`
  })

  await step(3, 'expected offer, accepted', async () => {
    const before = await cards()
    const startedAt = Date.now()
    const id = await expectedOffer('live')
    const seconds = ((Date.now() - startedAt) / 1000).toFixed(1)
    await action('ACCEPT_OFFERS')
    return `pending after ${seconds} s; ${await stored([id], before)}`
  })
  await step(4, 'offer pushed while the app is open, declined', async () => {
    await pastTheDebounce()
    const events = receiver.events.length
    const id = await offer('declined')
    await wakeUp(events)
    await push()
    await waitForDump('the pushed offer', (d) => d.offers?.length === 1)
    await action('DECLINE_OFFERS')
    const state = await final('credential', id)
    expect(state !== 'done', 'the declined credential was issued')
    return state
  })
  await step(5, 'the open, idle app does not poll', async () => {
    // Let the last window and the follow-up checks finish first.
    await sleep(35_000)
    const before = pickups().length
    await sleep(60_000)
    const sent = pickups().slice(before)
    expect(sent.length === 0, `${sent.length} pickup(s) in 60 s: ${sent.join(' | ')}`)
    return '0 pickups in 60 s'
  })
  await step(6, 'offer without a push, collected when the app opens', async () => {
    await toBackground()
    await pastTheDebounce()
    const before = pickups().length
    await offer('missed-push')
    await sleep(10_000)
    expect(pickups().length === before, 'the app in the background polled')
    const openedAt = Date.now()
    await launch()
    await waitForDump('the offer', (d) => d.offers?.length === 1, 30_000)
    const seconds = ((Date.now() - openedAt) / 1000).toFixed(1)
    await action('DECLINE_OFFERS')
    return `collected ${seconds} s after opening`
  })
  /** An offer arrives by push while another app is in front; the user then opens the app and accepts. */
  const pushedInBackground = async (secondOffer: boolean) => {
    const events = receiver.events.length
    const ids = [await offer('offline')]
    await wakeUp(events)
    await push()
    await waitForDump('the offer, collected in the background', (d) => d.offers?.length === 1, 45_000)
    let tail = ''
    if (secondOffer) {
      const sentAt = Date.now()
      ids.push(await offer('offline-2'))
      await waitForDump('the second offer, collected by the follow-up checks', (d) => d.offers?.length === 2, 25_000)
      tail = `second one by the follow-up checks after ${((Date.now() - sentAt) / 1000).toFixed(1)} s, ${wakeUps(events)} wake-up(s); `
    }
    await launch()
    const before = await cards()
    await action('ACCEPT_OFFERS')
    return `collected in the background; ${tail}${await stored(ids, before)}`
  }
  await step(7, 'push to the suspended app', async () => {
    await toBackground()
    await pastTheDebounce()
    return pushedInBackground(true)
  })
  await step(8, 'push to an app that is not running', async () => {
    await toBackground()
    await terminate()
    await pastTheDebounce()
    return pushedInBackground(false)
  })
  await step(9, 'proof shared, second one declined', async () => {
    const id = await proofRequest()
    await action('RESPOND_PROOFS')
    const shared = await verified(id)
    const second = await proofRequest()
    await action('DECLINE_PROOFS')
    const state = await final('proof', second)
    expect(state !== 'done', 'the declined proof is done')
    return `${shared}; declined → ${state}`
  })
  await step(10, 'suspended, then reinstated', async () => {
    if (!issued.length) await verified(await proofRequest().then(async (id) => (await action('RESPOND_PROOFS'), id)))
    const ids = [...issued]
    for (const id of ids) {
      const deadline = Date.now() + 60_000
      while ((await api.must<{ revocation: { status: string } | null }>('GET', `/v1/credentials/${id}`)).revocation?.status !== 'active') {
        expect(Date.now() < deadline, `credential ${id} is not revocable and active`)
        await sleep(2_000)
      }
    }
    const allAre = (d: Dump, status: string) => Object.values(d.statuses ?? {}).length === ids.length && Object.values(d.statuses!).every((s) => s === status)
    expect(allAre(await action('STATUS'), 'active'), 'not every credential reads active before')
    for (const id of ids) await api.must('POST', `/v1/credentials/${id}/suspend`, { reason: 'smoke: iOS check' })
    await Promise.all(ids.map((id) => revocation(id, 'suspended')))
    expect(allAre(await action('STATUS'), 'revoked'), 'not every credential reads revoked')
    const refused = await proofRequest()
    const candidates = Object.values((await action('STATUS')).candidates ?? {}).flatMap((groups) => Object.values(groups).flat())
    expect(candidates.length === 0, `${candidates.length} candidate(s) while suspended`)
    await action('DECLINE_PROOFS')
    await final('proof', refused)
    const reinstated = receiver.events.length
    for (const id of ids) await api.must('POST', `/v1/credentials/${id}/reinstate`, {})
    await Promise.all(ids.map((id) => receiver.waitFor(`${id.slice(0, 8)} active again`, (e) => receiver.events.indexOf(e) >= reinstated && e.type === 'credential.revocation_changed' && e.event.data.id === id && (e.event.data.revocation as { status?: string } | null)?.status === 'active', 120_000)))
    expect(allAre(await action('STATUS'), 'active'), 'not every credential reads active again')
    const id = await proofRequest()
    await action('RESPOND_PROOFS')
    await verified(id)
    return `${ids.length} card(s): revoked and no candidate, then active and proven`
  })

  await step(11, 'offer, dropped before sending, accepted again', async () => {
    const before = await cards()
    const id = await expectedOffer('dropped-before')
    await drop('before')
    await failsAsUnavailable('ACCEPT_OFFERS')
    expect((await action('DUMP')).offers?.length === 1, 'the offer is gone after a failed send')
    await action('ACCEPT_OFFERS')
    return `still pending after the failure; ${await stored([id], before)}`
  })
  await step(12, 'offer, dropped after sending, no second try', async () => {
    const before = await cards()
    const id = await expectedOffer('dropped-after')
    await drop('after')
    await failsAsUnavailable('ACCEPT_OFFERS')
    return stored([id], before)
  })
  await step(13, 'offer, dropped after sending, a second try at once', async () => {
    const before = await cards()
    const id = await expectedOffer('dropped-after-retry')
    await drop('after')
    await action('ACCEPT_RETRY')
    return stored([id], before)
  })
  await step(14, 'offer accepted twice at the same time', async () => {
    const before = await cards()
    const id = await expectedOffer('double-tap')
    const { outcomes } = await action('ACCEPT_TWICE')
    expect(outcomes?.length === 2 && outcomes[0]!.startsWith('notFound') && outcomes[1] === 'sent', `expected one sent and one notFound: ${outcomes}`)
    return `one sent, one notFound; ${await stored([id], before)}`
  })
  await step(15, 'proof request, dropped before sending, shared again', async () => {
    const id = await proofRequest()
    await drop('before')
    await failsAsUnavailable('RESPOND_PROOFS')
    expect((await action('DUMP')).proofRequests?.length === 1, 'the proof request is gone after a failed send')
    await action('RESPOND_PROOFS')
    return `still pending after the failure; ${await verified(id)}`
  })
  await step(16, 'proof request, dropped after sending, no second try', async () => {
    const id = await proofRequest()
    await drop('after')
    await failsAsUnavailable('RESPOND_PROOFS')
    return verified(id)
  })
  await step(17, 'offer declined, dropped before sending, declined again', async () => {
    const id = await expectedOffer('declined-dropped')
    await drop('before')
    await failsAsUnavailable('DECLINE_OFFERS')
    expect((await action('DUMP')).offers?.length === 1, 'the offer is gone after a failed decline')
    await action('DECLINE_OFFERS')
    const state = await final('credential', id)
    expect(state !== 'done', 'the declined credential was issued')
    return `still pending after the failure; ${state}`
  })

  await step(18, 'the app is stopped while it stores a card', async () => {
    const before = await cards()
    const id = await expectedOffer('stopped')
    // Storing a card starts with reading its schema from the ledger. The mediator has deleted the message by then.
    await action('DIE_AT', { line: 'Get Schema with id' })
    await tell('ACCEPT_OFFERS', {}, 15_000).catch(() => undefined)
    const deadline = Date.now() + 60_000
    while (!appLog().includes('sample stopped at')) {
      expect(Date.now() < deadline, 'the app was not stopped: the card never came')
      await sleep(500)
    }
    await sleep(3_000)
    await launch()
    await waitReady()
    return `stopped with the card in hand; after the next start: ${await stored([id], before)}`
  })
  await step(19, 'restart', async () => {
    const before = await cards()
    const events = receiver.events.length
    const tokens = tokenRequests.count
    await terminate()
    await launch()
    const dump = await waitReady()
    await sleep(15_000)
    // Mediating again would show as another token request, and as a wake-up.
    expect(tokenRequests.count === tokens && wakeUps(events) === 0, 'the app mediated again')
    expect(dump.credentials?.length === before, `${dump.credentials?.length} of ${before} card(s) after the restart`)
    return `${before} card(s), same mediator connection`
  })
  await step(20, 'wallet wiped, SDK state kept (spent invitation)', async () => {
    await action('WIPE_WALLET_KEEP_STATE').catch(() => undefined)
    await terminate()
    const tokens = tokenRequests.count
    const startedAt = Date.now()
    await launch()
    await waitReady(180_000)
    expect(tokenRequests.count > tokens, 'no new invitation was fetched')
    return `Ready after ${((Date.now() - startedAt) / 1000).toFixed(0)} s with a new invitation`
  })

  const badSignatures = receiver.events.filter((e) => !e.signatureValid).length
  console.log('\n=== smoke:sdk-ios results ===')
  for (const line of results) console.log(line)
  console.log(`signatures: ${badSignatures === 0 ? 'all valid' : `${badSignatures} INVALID`}`)
  console.log(`externalId: ${externalId}`)
  passed = badSignatures === 0
} catch (error) {
  console.error('SMOKE FAILED:', error)
  for (const line of results) console.log(`  ${line}`)
} finally {
  receiver.close()
  const logFile = process.env.APP_LOG_OUT ?? 'smoke/sdk-ios.last.log'
  try {
    copyFileSync(`${folder}/app.log`, logFile)
    console.log(`app log saved to ${logFile}`)
  } catch (error) {
    console.log(`app log not saved: ${error}`)
  }
}
console.log(`\n=== smoke:sdk-ios ${passed ? 'PASSED' : 'FAILED'} ===`)
process.exit(passed ? 0 : 1)
