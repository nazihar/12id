/**
 * smoke:sdk-android-dropped (fork change F13, implement/40): the connection from the phone to the
 * organisation's agent breaks while the user answers, and no card or proof request is lost.
 *
 * The sample's debug build breaks it (FaultyTransport): "before" = nothing leaves the phone; "after" = the
 * agent gets the whole message, and the phone never hears back. Mediator traffic is untouched.
 *
 * Steps: 1 fresh install → Ready; 2 connect; 3 offer, before → NetworkUnavailable, the offer is still
 * pending, accept again → done; 4 offer, after, no second try → done; 5 offer, after, a second try at once →
 * done; 6 offer accepted twice at the same time → done, one card; 7 proof request, before → still pending,
 * share again → verified; 8 proof request, after, no second try → verified and gone from the list; 9 decline,
 * before → still pending, decline again → abandoned. Then a message is lost to nobody after it reached the phone
 * (fork change F15, implement/44): 10 the app stops with the card in hand; 11 the ledger cannot be reached when the
 * card arrives; 12 the mediator's answer to a push's sync takes longer than sync() waits. Each accepted offer must
 * leave exactly one card.
 *
 * Plumbing and env as smoke/sdk-android.ts (the `-R 3200:127.0.0.1:3201` tunnel, PLATFORM_API_KEY,
 * PLATFORM_TENANT_ID, CRED_DEF_ID optional). ONLY=4 runs one step after connecting.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { writeFileSync } from 'node:fs'

import { consoleClient, env, now, offerAttributes, platformClient, publishCatalogue, sleep, startReceiver } from './platform-common.ts'

const APP = 'com.onetwoid.sample'
const baseUrl = env('PLATFORM_API', 'https://api.12id.naziharitsolution.com')
const api = platformClient(baseUrl, env('PLATFORM_API_KEY'))
const setup = consoleClient()
const webhookUrl = env('WEBHOOK_URL', 'https://smoke-issuer.12id.naziharitsolution.com/webhook')
const externalId = `sdk-dropped-${Date.now()}`
const serial = process.env.ADB_SERIAL ? ['-s', process.env.ADB_SERIAL] : []
// Asynchronous adb: this process also serves the webhook receiver and the stand-in customer backend.
const execFileAsync = promisify(execFile)
const adb = async (...args: string[]) =>
  (await execFileAsync('adb', [...serial, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })).stdout.trim()

interface Dump {
  state: string
  error?: string
  offers?: { id: string }[]
  credentials?: { id: string }[]
  proofRequests?: { id: string }[]
}

const sampleLines = async () => (await adb('logcat', '-d', '-s', 'onetwoid-sample')).split('\n').map((l) => l.trim())
const dumpLines = async () => (await sampleLines()).filter((l) => l.includes(' dump {'))
async function action(name: string, extras: string[] = [], timeoutMs = 30_000): Promise<Dump> {
  const before = (await dumpLines()).length
  await adb('shell', 'am', 'broadcast', '-a', `${APP}.${name}`, '-p', APP, ...extras)
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const lines = await dumpLines()
    if (lines.length > before) {
      const line = lines[lines.length - 1]
      const dump = JSON.parse(line.slice(line.indexOf('dump {') + 5)) as Dump
      if (dump.error) throw new Error(`${name}: ${dump.error}`)
      return dump
    }
    await sleep(500)
  }
  throw new Error(`${name}: no dump within ${timeoutMs} ms`)
}

async function waitForDump(label: string, done: (d: Dump) => boolean, timeoutMs: number): Promise<Dump> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const dump = await action('DUMP').catch(() => undefined)
    if (dump?.state === 'Failed') throw new Error(`wallet failed: ${dump.error}`)
    if (dump && done(dump)) return dump
    await sleep(1_000)
  }
  throw new Error(`timed out waiting for ${label}`)
}

/** The action must fail the way an app can act on: NetworkUnavailable. */
async function failsAsUnavailable(name: string) {
  const error = await action(name, [], 60_000).then(() => 'no error', (e: Error) => e.message)
  if (!error.includes('NetworkUnavailable')) throw new Error(`${name}: expected NetworkUnavailable, got: ${error}`)
}
const drop = (when: 'before' | 'after') => action('DROP', ['--es', 'when', when, '--ei', 'count', '1'])
const only = process.env.ONLY ? Number(process.env.ONLY) : undefined
const results: string[] = []

let passed = false
let stayOnBefore = ''
let secret = ''
const wallets = new Map<string, string>()
const receiver = startReceiver(Number(env('RECEIVER_PORT', '3201')), { secret: () => secret, walletBackend: { api, wallets, requests: { count: 0 } } })

try {
  await receiver.listening
  console.log(`device: ${await adb('shell', 'getprop', 'ro.product.model')}, Android ${await adb('shell', 'getprop', 'ro.build.version.release')}`)
  await adb('logcat', '-c').catch(() => undefined)
  stayOnBefore = await adb('shell', 'settings', 'get', 'global', 'stay_on_while_plugged_in').catch(() => '')
  await adb('shell', 'svc', 'power', 'stayon', 'true').catch(() => undefined)
  await adb('shell', 'input', 'keyevent', 'KEYCODE_WAKEUP')
  const endpoint = await setup.must<{ secret?: string }>('PUT', '/v1/webhook', { url: webhookUrl })
  secret = endpoint.secret ?? (await setup.must<{ secret: string }>('POST', '/v1/webhook/rotate-secret')).secret
  const credDefId = process.env.CRED_DEF_ID ?? (await publishCatalogue(setup, 'smoke-badge')).credentialDefinitionLedgerId

  console.log('\n=== 1 ONBOARDING (fresh install) ===')
  await adb('shell', 'am', 'force-stop', APP)
  await adb('shell', 'pm', 'clear', APP)
  await sleep(3_000)
  await adb('shell', 'am', 'start', '-n', `${APP}/.MainActivity`)
  await waitForDump('Ready', (d) => d.state === 'Ready', 120_000)
  console.log(`  [${now()}] wallet Ready`)

  console.log('\n=== 2 CONNECT ===')
  const invitation = await api.must<{ invitationId: string; invitationUrl: string }>('POST', '/v1/connections/invitations', { externalId })
  await action('CONNECT', ['--es', 'url', invitation.invitationUrl], 60_000)
  const connected = await receiver.waitFor('connection completed', (e) => e.type === 'connection.state_changed' && e.event.data.invitationId === invitation.invitationId && e.event.data.state === 'completed', 120_000)
  const connectionId = connected.event.data.id as string
  console.log(`  [${now()}] connected ${connectionId.slice(0, 8)}`)

  const final = async (type: 'credential' | 'proof', id: string) => {
    const hit = await receiver.waitFor(`${type} ${id.slice(0, 8)} done|abandoned`, (e) => e.type === `${type}.state_changed` && e.event.data.id === id && ['done', 'abandoned', 'declined'].includes(String(e.event.data.state)), 90_000)
    return String(hit.event.data.state)
  }
  const cards = async () => (await action('DUMP')).credentials?.length ?? 0
  const offer = async (name: string) => {
    await action('EXPECT', ['--ei', 'seconds', '30'])
    const sent = await api.must<{ id: string }>('POST', '/v1/credentials/offer', { connectionId, credentialDefinitionId: credDefId, attributes: offerAttributes(name), externalId })
    await waitForDump('the offer', (d) => d.offers?.length === 1, 60_000)
    return sent.id
  }
  const step = async (n: number, title: string, run: () => Promise<string>) => {
    if (only !== undefined && only !== n) return
    console.log(`\n=== ${n} ${title} ===`)
    const startedAt = Date.now()
    const detail = await run()
    results.push(`${n} ${title}: ${detail} (${((Date.now() - startedAt) / 1000).toFixed(1)} s)`)
    console.log(`  [${now()}] ${detail}`)
  }
  /** One card more than before, no offer left, and the organisation sees `done`. */
  const issued = async (id: string, before: number) => {
    const state = await final('credential', id)
    const dump = await waitForDump('one card more and no offer', (d) => d.offers?.length === 0 && (d.credentials?.length ?? 0) > before, 30_000)
    if (state !== 'done' || dump.credentials!.length !== before + 1) throw new Error(`credential ${state}, ${dump.credentials!.length - before} new card(s)`)
    return 'done, 1 new card'
  }

  await step(3, 'offer, dropped before sending, accepted again', async () => {
    const before = await cards()
    const id = await offer('dropped-before')
    await drop('before')
    await failsAsUnavailable('ACCEPT_OFFERS')
    if ((await action('DUMP')).offers?.length !== 1) throw new Error('the offer is gone after a failed send')
    await action('ACCEPT_OFFERS', [], 60_000)
    return `still pending after the failure; ${await issued(id, before)}`
  })
  await step(4, 'offer, dropped after sending, no second try', async () => {
    const before = await cards()
    const id = await offer('dropped-after')
    await drop('after')
    await failsAsUnavailable('ACCEPT_OFFERS')
    return issued(id, before)
  })
  await step(5, 'offer, dropped after sending, a second try at once', async () => {
    const before = await cards()
    const id = await offer('dropped-after-retry')
    await drop('after')
    await action('ACCEPT_RETRY', [], 60_000)
    return issued(id, before)
  })
  await step(6, 'offer accepted twice at the same time', async () => {
    const before = await cards()
    const id = await offer('double-tap')
    await action('ACCEPT_TWICE', [], 60_000)
    const line = (await sampleLines()).filter((l) => l.includes('double tap: ')).at(-1) ?? ''
    if (!line.includes('[NotFound, sent]')) throw new Error(`expected one accept to be sent and one NotFound: ${line}`)
    return `one sent, one NotFound; ${await issued(id, before)}`
  })

  const template = await setup.must<{ id: string }>('POST', '/v1/proof-templates', {
    name: 'smoke-sdk-android-dropped',
    groups: [{ key: 'employee', attributes: ['name', 'department'], credentials: [{ credentialDefinitionId: credDefId }] }],
  })
  const request = async () => {
    // ONLY=7 or 8: there is no card from the steps before.
    if ((await cards()) === 0) {
      const id = await offer('for-the-proof')
      await action('ACCEPT_OFFERS', [], 60_000)
      await issued(id, 0)
    }
    await action('EXPECT', ['--ei', 'seconds', '30'])
    const sent = await api.must<{ id: string }>('POST', '/v1/proofs/request', { connectionId, templateId: template.id, externalId })
    await waitForDump('the proof request', (d) => d.proofRequests?.length === 1, 60_000)
    return sent.id
  }
  const verified = async (id: string) => {
    const state = await final('proof', id)
    const view = await api.must<{ verified: boolean | null }>('GET', `/v1/proofs/${id}`)
    await waitForDump('no proof request left', (d) => d.proofRequests?.length === 0, 30_000)
    if (state !== 'done' || view.verified !== true) throw new Error(`proof ${state}, verified=${view.verified}`)
    return 'done, verified, gone from the list'
  }
  await step(7, 'proof request, dropped before sending, shared again', async () => {
    const id = await request()
    await drop('before')
    await failsAsUnavailable('RESPOND_PROOFS')
    if ((await action('DUMP')).proofRequests?.length !== 1) throw new Error('the proof request is gone after a failed send')
    await action('RESPOND_PROOFS', [], 60_000)
    return `still pending after the failure; ${await verified(id)}`
  })
  await step(8, 'proof request, dropped after sending, no second try', async () => {
    const id = await request()
    await drop('after')
    await failsAsUnavailable('RESPOND_PROOFS')
    return verified(id)
  })
  await step(9, 'offer declined, dropped before sending, declined again', async () => {
    const id = await offer('declined')
    await drop('before')
    await failsAsUnavailable('DECLINE_OFFERS')
    if ((await action('DUMP')).offers?.length !== 1) throw new Error('the offer is gone after a failed decline')
    await action('DECLINE_OFFERS', [], 60_000)
    const state = await final('credential', id)
    const left = (await action('DUMP')).offers?.length
    if (state === 'done' || left !== 0) throw new Error(`credential ${state}, ${left} offer(s) left`)
    return `still pending after the failure; ${state}`
  })

  const logged = async (text: string, since: number, timeoutMs: number) => {
    const deadline = Date.now() + timeoutMs
    while ((await sampleLines()).filter((l) => l.includes(text)).length <= since) {
      if (Date.now() > deadline) throw new Error(`the app never logged "${text}"`)
      await sleep(500)
    }
  }
  const count = async (text: string) => (await sampleLines()).filter((l) => l.includes(text)).length
  const open = () => adb('shell', 'am', 'start', '-n', `${APP}/.MainActivity`)
  const home = () => adb('shell', 'input', 'keyevent', 'KEYCODE_HOME')

  await step(10, 'the app stops with a card in hand', async () => {
    const before = await cards()
    const id = await offer('stopped')
    const text = 'stopped with a message in hand'
    const since = await count(text)
    await action('ARRIVAL', ['--es', 'fault', 'die'])
    // The app may end before it can log the action's dump.
    await adb('shell', 'am', 'broadcast', '-a', `${APP}.ACCEPT_OFFERS`, '-p', APP)
    await logged(text, since, 60_000)
    await sleep(3_000)
    await open()
    await waitForDump('Ready', (d) => d.state === 'Ready', 60_000)
    return `after the next start: ${await issued(id, before)}`
  })
  await step(11, 'the ledger cannot be reached when a card arrives', async () => {
    const before = await cards()
    const id = await offer('no-ledger')
    const text = 'ledger away with a message in hand'
    const since = await count(text)
    await action('ARRIVAL', ['--es', 'fault', 'ledger'])
    await action('ACCEPT_OFFERS', [], 60_000)
    await logged(text, since, 60_000)
    // Longer than a ledger read takes to give up (up to a minute).
    await sleep(75_000)
    if ((await cards()) !== before) throw new Error('the card was stored although the ledger was away')
    await action('LEDGER_BACK')
    await home()
    await sleep(2_000)
    await open()
    return `not stored while the ledger was away; after reopening the app: ${await issued(id, before)}`
  })
  await step(12, "the mediator's answer takes longer than sync() waits", async () => {
    const before = await cards()
    await home()
    await sleep(2_000)
    const sent = await api.must<{ id: string }>('POST', '/v1/credentials/offer', { connectionId, credentialDefinitionId: credDefId, attributes: offerAttributes('slow'), externalId })
    await receiver.waitFor('the offer is sent', (e) => e.type === 'credential.state_changed' && e.event.data.id === sent.id, 30_000)
    await sleep(3_000)
    const syncs = await count('drained=false')
    await action('ARRIVAL', ['--es', 'fault', 'slow'])
    await action('SIMULATE_PUSH')
    await logged('drained=false', syncs, 40_000)
    await waitForDump('the offer', (d) => d.offers?.length === 1, 60_000)
    await open()
    await action('ACCEPT_OFFERS', [], 60_000)
    return `sync() gave up in time, the offer arrived all the same; ${await issued(sent.id, before)}`
  })

  const badSignatures = receiver.events.filter((e) => !e.signatureValid).length
  console.log('\n=== smoke:sdk-android-dropped results ===')
  for (const line of results) console.log(line)
  console.log(`signatures: ${badSignatures === 0 ? 'all valid' : `${badSignatures} INVALID`}`)
  console.log(`externalId: ${externalId}`)
  passed = results.length > 0 && badSignatures === 0
} catch (error) {
  console.error('SMOKE FAILED:', error)
  for (const line of results) console.log(`  ${line}`)
} finally {
  receiver.close()
  if (stayOnBefore === '0') await adb('shell', 'svc', 'power', 'stayon', 'false').catch(() => undefined)
  const logFile = process.env.APP_LOG_OUT ?? 'smoke/sdk-android-dropped.last.log'
  try {
    writeFileSync(logFile, await adb('logcat', '-d', '-s', 'onetwoid-sample', 'onetwoid-sdk', 'AndroidRuntime'))
    console.log(`app log saved to ${logFile}`)
  } catch (error) {
    console.log(`app log not saved: ${error}`)
  }
}
console.log(`\n=== smoke:sdk-android-dropped ${passed ? 'PASSED' : 'FAILED'} ===`)
process.exit(passed ? 0 : 1)
