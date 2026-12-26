/**
 * smoke:sdk-android-speed (implement/56): how long the phone needs from "Approve" to the sent proof, and on
 * what. The sample app on a phone against staging, driven as in sdk-android.ts (same tunnel, same env).
 *
 *   cd sdk-android && ./gradlew :sample:assembleDebug -PsdkDebugLog && adb install -r sample/build/outputs/apk/debug/sample-arm64-v8a-debug.apk
 *   node smoke/sdk-android-speed.ts --label before
 *
 * -PsdkDebugLog is needed: the times of the single steps come from the SDK's Debug lines.
 *
 * Phases: one card, the request on the screen for --read seconds (4) before the tap; one card, tapped at once;
 * --cards (20) cards of one kind, --read seconds again. --approvals (10) for the first, half for the others.
 * The sample's screen reads a request's options when it arrives, so with --read 0 its reads can overlap the tap's.
 * The table is written to stdout, everything to --out (default speed-<label>.json). It holds no message contents.
 */
import { execFile } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { promisify } from 'node:util'

import { consoleClient, env, now, offerAttributes, platformClient, publishCatalogue, sleep, startReceiver } from './platform-common.ts'

const APP = 'com.onetwoid.sample'
const arg = (name: string, fallback: string) => {
  const at = process.argv.indexOf(`--${name}`)
  return at < 0 ? fallback : (process.argv[at + 1] ?? fallback)
}
const label = arg('label', 'run')
const approvals = Number(arg('approvals', '10'))
const cards = Number(arg('cards', '20'))
const readSeconds = Number(arg('read', '4'))
const out = arg('out', `speed-${label}.json`)

const api = platformClient(env('PLATFORM_API', 'https://api.12id.naziharitsolution.com'), env('PLATFORM_API_KEY'))
const setup = consoleClient()
const webhookUrl = env('WEBHOOK_URL', 'https://smoke-issuer.12id.naziharitsolution.com/webhook')
const externalId = `speed-${Date.now()}`
const serial = process.env.ADB_SERIAL ? ['-s', process.env.ADB_SERIAL] : []
const execFileAsync = promisify(execFile)
const adb = async (...args: string[]) => (await execFileAsync('adb', [...serial, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })).stdout.trim()

interface Dump {
  state: string
  error?: string
  credentials?: unknown[]
  offers?: unknown[]
  proofRequests?: unknown[]
}

interface Line {
  at: number
  text: string
}

/** The app's log lines, with the phone's clock and without the class name the SDK puts in front. */
async function log(): Promise<Line[]> {
  const raw = await adb('logcat', '-d', '-v', 'threadtime', '-s', 'onetwoid-sample', 'onetwoid-sdk')
  return raw.split('\n').flatMap((line) => {
    const m = /^(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)\.(\d{3})\s+\d+\s+\d+\s+\w\s+\S+\s*: (.*)$/.exec(line.trim())
    if (!m) return []
    const [month, day, hour, minute, second, ms] = m.slice(1, 7).map(Number)
    return [{ at: Date.UTC(2000, month! - 1, day, hour, minute, second, ms), text: m[7]!.replace(/^\[\w+\] /, '') }]
  })
}

/** The log is cleared before each action, so the next `dump` line is this action's. */
async function action(name: string, extras: string[] = [], timeoutMs = 30_000): Promise<Dump> {
  await adb('logcat', '-c')
  await adb('shell', 'am', 'broadcast', '-a', `${APP}.${name}`, '-p', APP, '--ez', 'brief', 'true', ...extras)
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const line = (await log()).find((l) => l.text.startsWith('dump {'))
    if (line) {
      const dump = JSON.parse(line.text.slice(5)) as Dump
      if (dump.error) throw new Error(`${name}: ${dump.error}`)
      return dump
    }
    await sleep(300)
  }
  throw new Error(`${name}: no dump within ${timeoutMs} ms`)
}

async function waitForDump(what: string, done: (d: Dump) => boolean, timeoutMs: number, pauseMs = 1_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const dump = await action('DUMP').catch(() => undefined)
    if (dump && done(dump)) return dump
    await sleep(pauseMs)
  }
  throw new Error(`timed out waiting for ${what}`)
}

interface Sample {
  phase: string
  total: number
  /** Until the card is chosen (proofRequestOptions). */
  choose: number
  /** Ledger reads answered after the tap: how many, and the time at least one was open (they can run side by side). */
  reads: number
  readsMs: number
  tailsMs: number
  stateMs: number
  proofMs: number
  /** From the first send of the proof to the end. */
  sendMs: number
  /** Everything else: the platform's face-check answer, the wallet's storage. */
  otherMs: number
  /** The SDK's own `Step <name>: <n> ms` lines, added up by name; some hold others or run side by side. */
  steps: Record<string, number>
}

/** What happened between "speed tap" and "speed sent". */
function measure(phase: string, lines: Line[]): Sample {
  const tap = lines.findIndex((l) => l.text === 'speed tap')
  const end = lines.findIndex((l) => l.text === 'speed sent')
  const chosen = lines.findIndex((l) => l.text === 'speed chosen')
  if (tap < 0 || end < 0 || chosen < 0) throw new Error('the log has no complete tap (built without RESPOND_TIMED?)')
  const during = lines.slice(tap, end + 1)
  const number = (pattern: RegExp) => during.flatMap((l) => pattern.exec(l.text)?.slice(1).map(Number) ?? [])
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)
  const at = (i: number) => lines[i]!.at
  const reads = during.flatMap((l) => {
    const took = /^Ledger read answered after (\d+) ms/.exec(l.text)
    return took ? [{ from: Math.max(at(tap), l.at - Number(took[1])), to: l.at }] : []
  })
  let open = 0
  let until = at(tap)
  for (const read of reads.toSorted((a, b) => a.from - b.from)) {
    open += Math.max(0, read.to - Math.max(read.from, until))
    until = Math.max(until, read.to)
  }
  const tails = number(/^Revocation state: tails file after (\d+) ms/)
  const state = number(/^Revocation state: .*computed in (\d+) ms/)
  const proof = number(/^Proof built in (\d+) ms/)
  const send = during.find((l) => l.text.startsWith('Send outbound message of type') && l.text.includes('/presentation '))
  const steps: Record<string, number> = {}
  for (const l of during) {
    const step = /^Step (.+): (\d+) ms$/.exec(l.text)
    if (step) steps[step[1]!] = (steps[step[1]!] ?? 0) + Number(step[2])
  }
  const sample = {
    phase, total: at(end) - at(tap), choose: at(chosen) - at(tap),
    reads: reads.length, readsMs: open, tailsMs: sum(tails), stateMs: sum(state), proofMs: sum(proof),
    sendMs: send ? at(end) - send.at : 0, otherMs: 0, steps,
  }
  // The revocation state is computed while other reads are open, so this can go below 0.
  sample.otherMs = sample.total - sample.readsMs - sample.tailsMs - sample.stateMs - sample.proofMs - sample.sendMs
  return sample
}

const median = (values: number[]) => values.toSorted((a, b) => a - b)[Math.floor((values.length - 1) / 2)] ?? NaN

let passed = false
let secret = ''
let stayOnBefore = ''
const receiver = startReceiver(Number(env('RECEIVER_PORT', '3201')), { secret: () => secret, walletBackend: { api, wallets: new Map(), requests: { count: 0 } } })
const samples: Sample[] = []
const failures: string[] = []
let stepsMissing = false
/** The steps of the first approval of each phase, as the log names them (ids cut). */
const examples: Record<string, string[]> = {}

const waitState = (type: string, id: string, timeoutMs: number) =>
  receiver.waitFor(`${type} ${id.slice(0, 8)}`, (e) => e.type === type && e.event.data.id === id && ['done', 'abandoned'].includes(String(e.event.data.state)), timeoutMs)

try {
  await receiver.listening
  const device = `${await adb('shell', 'getprop', 'ro.product.model')}, Android ${await adb('shell', 'getprop', 'ro.build.version.release')}`
  console.log(`device: ${device}`)
  await adb('logcat', '-G', '16M').catch(() => undefined)
  stayOnBefore = await adb('shell', 'settings', 'get', 'global', 'stay_on_while_plugged_in').catch(() => '')
  await adb('shell', 'svc', 'power', 'stayon', 'true').catch(() => undefined)
  await adb('shell', 'input', 'keyevent', 'KEYCODE_WAKEUP')
  const endpoint = await setup.must<{ secret?: string }>('PUT', '/v1/webhook', { url: webhookUrl })
  secret = endpoint.secret ?? (await setup.must<{ secret: string }>('POST', '/v1/webhook/rotate-secret')).secret
  const credDefId = process.env.CRED_DEF_ID ?? (await publishCatalogue(setup, 'speed-badge')).credentialDefinitionLedgerId

  await adb('shell', 'am', 'force-stop', APP)
  await adb('shell', 'pm', 'clear', APP)
  await sleep(3_000)
  await adb('shell', 'am', 'start', '-n', `${APP}/.MainActivity`)
  await waitForDump('the wallet', (d) => d.state === 'Ready', 120_000, 2_000)
  const invitation = await api.must<{ invitationId: string; invitationUrl: string }>('POST', '/v1/connections/invitations', { externalId })
  await action('CONNECT', ['--es', 'url', invitation.invitationUrl])
  const connected = await receiver.waitFor('connection completed', (e) => e.type === 'connection.state_changed' && e.event.data.invitationId === invitation.invitationId && e.event.data.state === 'completed', 120_000)
  const connectionId = connected.event.data.id as string
  const template = await setup.must<{ id: string }>('POST', '/v1/proof-templates', { name: 'smoke-sdk-android-speed', groups: [{ key: 'employee', attributes: ['name', 'department'], credentials: [{ credentialDefinitionId: credDefId }] }] })

  const issue = async (count: number, total: number) => {
    const ids: string[] = []
    for (let i = 0; i < count; i++) ids.push((await api.must<{ id: string }>('POST', '/v1/credentials/offer', { connectionId, credentialDefinitionId: credDefId, attributes: offerAttributes(`speed ${total - count + i + 1}`), externalId })).id)
    await sleep(3_000)
    // A sync empties the mediator's queue; expectMessages would stop at the first offer.
    await action('SIMULATE_PUSH', [], 90_000)
    await waitForDump(`${count} offers`, (d) => (d.offers?.length ?? 0) >= count, 120_000, 2_000)
    await action('ACCEPT_OFFERS', [], 60_000 + count * 15_000)
    for (const id of ids) {
      const result = await waitState('credential.state_changed', id, 180_000)
      if (result.event.data.state !== 'done') throw new Error(`card ${String(result.event.data.state)}`)
    }
    await waitForDump(`${total} cards`, (d) => (d.credentials?.length ?? 0) >= total, 60_000)
  }

  const approve = async (phase: string, count: number, pauseSeconds: number) => {
    console.log(`\n=== ${phase}: ${count} approvals ===`)
    for (let i = 0; i < count; i++) {
      await action('EXPECT')
      const proof = await api.must<{ id: string }>('POST', '/v1/proofs/request', { connectionId, templateId: template.id, externalId })
      await waitForDump('the proof request', (d) => (d.proofRequests?.length ?? 0) > 0, 60_000, 200)
      await sleep(pauseSeconds * 1000)
      try {
        await action('RESPOND_TIMED', [], 150_000)
        const lines = await log()
        const sample = measure(phase, lines)
        samples.push(sample)
        // The total is right without them, so it is kept.
        if (sample.proofMs === 0) stepsMissing = true
        examples[phase] ??= lines
          .slice(lines.findIndex((l) => l.text === 'speed tap'), lines.findIndex((l) => l.text === 'speed sent') + 1)
          .filter((l) => /^(speed |Get |Ledger read|Revocation state|Proof built|Step |Downloading tails)/.test(l.text) || l.text.startsWith('Send outbound'))
          .map((l, _, all) => `${String(l.at - all[0]!.at).padStart(6)} ms  ${l.text.split(' with id')[0]!.split(' to endpoint')[0]!.split(': did')[0]!.slice(0, 90)}`)
        const result = await waitState('proof.state_changed', proof.id, 60_000)
        const view = await api.must<{ verified: boolean | null }>('GET', `/v1/proofs/${proof.id}`)
        if (result.event.data.state !== 'done' || view.verified !== true) failures.push(`${phase} ${i + 1}: ${String(result.event.data.state)}, verified ${view.verified}`)
        console.log(`  [${now()}] ${i + 1}: ${sample.total} ms (${sample.reads} reads, ${sample.readsMs} ms)`)
      } catch (error) {
        failures.push(`${phase} ${i + 1}: ${error instanceof Error ? error.message : error}`)
        console.log(`  [${now()}] ${i + 1}: FAILED ${error}`)
        await action('DECLINE_PROOFS').catch(() => undefined)
      }
      await sleep(2_000)
    }
  }

  await issue(1, 1)
  await approve(`one card, after ${readSeconds} s`, approvals, readSeconds)
  await approve('one card, at once', Math.ceil(approvals / 2), 0)
  if (cards > 1) {
    await issue(cards - 1, cards)
    await approve(`${cards} cards, after ${readSeconds} s`, Math.ceil(approvals / 2), readSeconds)
  }

  const phases = [...new Set(samples.map((s) => s.phase))]
  const columns = ['total', 'choose', 'reads', 'readsMs', 'tailsMs', 'stateMs', 'proofMs', 'sendMs', 'otherMs'] as const
  console.log(`\n=== medians in ms, ${label} ===`)
  console.table(Object.fromEntries(phases.map((phase) => {
    const own = samples.filter((s) => s.phase === phase)
    return [phase, { count: own.length, ...Object.fromEntries(columns.map((c) => [c, median(own.map((s) => s[c]))])), slowest: Math.max(...own.map((s) => s.total)) }]
  })))
  const stepNames = [...new Set(samples.flatMap((s) => Object.keys(s.steps)))]
  if (stepNames.length > 0) {
    console.log('\nsteps, medians in ms:')
    console.table(Object.fromEntries(stepNames.map((name) => [name, Object.fromEntries(phases.map((phase) => [phase, median(samples.filter((s) => s.phase === phase).map((s) => s.steps[name] ?? 0))]))])))
  }
  for (const [phase, lines] of Object.entries(examples)) console.log(`\n${phase}, first approval:\n${lines.join('\n')}`)
  if (stepsMissing) console.log('\nThe steps are missing from the log, only the totals count: build the sample with -PsdkDebugLog.')
  writeFileSync(out, `${JSON.stringify({ label, device, at: now(), samples, failures, examples }, null, 2)}\n`)
  console.log(`\nsaved to ${out}`)
  passed = failures.length === 0
} catch (error) {
  console.error('FAILED:', error)
} finally {
  receiver.close()
  if (stayOnBefore === '0') await adb('shell', 'svc', 'power', 'stayon', 'false').catch(() => undefined)
}
for (const failure of failures) console.log(`failed: ${failure}`)
console.log(`\n=== smoke:sdk-android-speed ${passed ? 'PASSED' : 'FAILED'} ===`)
process.exit(passed ? 0 : 1)
