import assert from 'node:assert/strict'
import { type IncomingMessage, type Server, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, beforeEach, describe, it } from 'node:test'

import { eq } from 'drizzle-orm'

import type { Database } from '../src/db/client.ts'
import * as schema from '../src/db/schema.ts'
import { createPrismProvider, prismUserRef } from '../src/providers/prism.ts'
import { catalogueEntry } from '../src/providers/registry.ts'
import { ProviderError } from '../src/providers/types.ts'
import { capturingLogger, closeTestDatabase, defaultCheck, fakeJpeg, testDatabase, testService } from './helpers.ts'

const CLIENT_ID = '12iD-test'
const CLIENT_SECRET = 'prism-secret-0123456789abcdef'

interface Recorded {
  method: string
  path: string
  headers: IncomingMessage['headers']
  body: string
}

/** A small stand-in for Prism's gateway: token, open session, read session. */
class FakePrism {
  server!: Server
  url = ''
  requests: Recorded[] = []
  tokensIssued = 0
  /** Set to make the next N session reads answer 401 (an expired token). */
  rejectNextReads = 0
  scope: string | undefined = 'sessions:write sessions:read'
  openStatus = 201
  sessions = new Map<string, { userRef: string; mode: string; reference: string }>()
  /** What GET /verify/session/{id} answers for a session; defaults to a pass of the session's own user_ref. */
  results = new Map<string, Record<string, unknown>>()

  async start() {
    this.server = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const body = Buffer.concat(chunks).toString('utf8')
      const path = req.url ?? ''
      this.requests.push({ method: req.method ?? '', path, headers: req.headers, body })
      const send = (status: number, json: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(JSON.stringify(json))
      }
      const bearer = (req.headers.authorization ?? '').replace(/^Bearer /, '')

      if (req.method === 'POST' && path === '/api/v1/oauth2/token') {
        const form = new URLSearchParams(body)
        if (form.get('client_id') !== CLIENT_ID || form.get('client_secret') !== CLIENT_SECRET) {
          return send(401, { error: 'invalid_client', error_description: 'client authentication failed' })
        }
        this.tokensIssued += 1
        return send(200, { access_token: `tok-${this.tokensIssued}`, token_type: 'Bearer', expires_in: 600, ...(this.scope === undefined ? {} : { scope: this.scope }) })
      }
      if (!bearer.startsWith('tok-')) return send(401, { statusCode: 401, error: 'Unauthorized', message: 'Invalid or expired credential' })

      if (req.method === 'POST' && path === '/api/v1/verify/session') {
        if (this.openStatus !== 201) return send(this.openStatus, { statusCode: this.openStatus, error: 'Too Many Requests', message: 'slow down' })
        const parsed = JSON.parse(body) as { user_ref: string; mode: string; reference_image_base64: string }
        const id = `sess-${this.sessions.size + 1}`
        this.sessions.set(id, { userRef: parsed.user_ref, mode: parsed.mode, reference: parsed.reference_image_base64 })
        return send(201, { session_id: id, session_token: `st_${id}`, expires_in_seconds: 1800, mode: parsed.mode, challenge_sequence: ['blink_follow_dot'] })
      }
      const read = /^\/api\/v1\/verify\/session\/([^/]+)$/.exec(path)
      if (req.method === 'GET' && read) {
        if (this.rejectNextReads > 0) {
          this.rejectNextReads -= 1
          return send(401, { statusCode: 401, error: 'Unauthorized', message: 'Invalid or expired credential' })
        }
        const session = this.sessions.get(read[1]!)
        if (!session) return send(404, { statusCode: 404, error: 'Not Found', message: 'Session not found' })
        return send(200, this.results.get(read[1]!) ?? passed(session.userRef))
      }
      send(404, { statusCode: 404, error: 'Not Found' })
    })
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
  }

  reset() {
    this.requests = []
    this.tokensIssued = 0
    this.rejectNextReads = 0
    this.scope = 'sessions:write sessions:read'
    this.openStatus = 201
    this.sessions.clear()
    this.results.clear()
  }

  stop() {
    return new Promise<void>((resolve) => this.server.close(() => resolve()))
  }
}

/** A prismid.result.v1 answer. */
function passed(userRef: string, overrides: { status?: string; decision?: string | null; score?: number | null; faceMatch?: string; similarity?: number; mode?: string } = {}) {
  return {
    id: 'x',
    status: overrides.status ?? 'passed',
    decision: overrides.decision === undefined ? 'pass' : overrides.decision,
    score: overrides.score === undefined ? 0.912 : overrides.score,
    fraud_flags: [],
    mode: overrides.mode ?? 'reference_match',
    result: {
      schema: 'prismid.result.v1',
      user_ref: userRef,
      mode: overrides.mode ?? 'reference_match',
      status: overrides.status ?? 'passed',
      decision: overrides.decision === undefined ? 'pass' : overrides.decision,
      liveness: { outcome: 'passed', hold: null, passive_score: 0.97, active_score: 0.91, active_abstained: null },
      face_match: { outcome: overrides.faceMatch ?? 'matched', similarity: overrides.similarity ?? 0.80234 },
      step_up: { outcome: 'not_required', factor: null },
      reason_codes: [],
      flags: [],
      attempts: { liveness_used: 2, liveness_allowed: 10 },
      build: 'abc1234',
    },
  }
}

const prism = new FakePrism()
before(() => prism.start())
after(() => prism.stop())

const config = () => ({ baseUrl: prism.url, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, locale: 'bn' })
const ctx = () => ({ tenantId: 'tenant-p', config: config(), externalId: 'unused' })

describe('prism provider', () => {
  beforeEach(() => prism.reset())

  it('validates configuration: https, or http only to a private address', () => {
    const provider = createPrismProvider()
    const ok = (c: Record<string, unknown>) => provider.configSchema.safeParse({ clientId: 'a', clientSecret: 'b', ...c }).success
    assert.ok(ok({ baseUrl: 'https://prism.example.com/' }))
    assert.ok(ok({ baseUrl: 'http://10.1.2.3:8080' }))
    assert.ok(ok({ baseUrl: 'http://prism-gateway:8080' }))
    assert.ok(ok({ baseUrl: 'http://192.168.1.10' }))
    assert.ok(!ok({ baseUrl: 'http://prism.example.com' }))
    assert.ok(!ok({ baseUrl: 'http://8.8.8.8' }))
    assert.ok(ok({ baseUrl: 'https://prism.example.com', deviceBaseUrl: '' }))
    assert.ok(!ok({ baseUrl: 'https://prism.example.com', deviceBaseUrl: 'http://10.0.0.1' }))
    assert.ok(!ok({ baseUrl: 'https://prism.example.com', extra: 1 }))
    const parsed = provider.configSchema.parse({ baseUrl: 'https://prism.example.com/', clientId: 'a', clientSecret: 'b' })
    assert.equal(provider.publicConfig(parsed).baseUrl, 'https://prism.example.com')
    assert.equal(parsed.locale, 'en')
    assert.equal(parsed.deviceBaseUrl, undefined)
  })

  it('shows only the last four characters of the secret', () => {
    const shown = createPrismProvider().publicConfig(config())
    assert.equal(shown.clientSecret, '••••cdef')
    assert.ok(!JSON.stringify(shown).includes(CLIENT_SECRET))
    assert.equal(shown.clientId, CLIENT_ID)
  })

  it('declares a secret field, the recommended thresholds and the capture add-on', () => {
    const provider = createPrismProvider()
    assert.deepEqual(provider.secretKeys, ['clientSecret'])
    assert.deepEqual(provider.recommendedThresholds, { minLivenessScore: 75, minMatchScore: 70 })
    assert.deepEqual(provider.captureModule, { provider: 'prism', minVersion: 1 })
  })

  it('serves a JSON Schema the console can render: titles, a write-only secret, optional device URL', () => {
    const entry = catalogueEntry(createPrismProvider())
    const schema = entry.configSchema as { properties: Record<string, Record<string, unknown>>; required?: string[] }
    console.log('# prism configSchema', JSON.stringify(schema))
    assert.deepEqual(Object.keys(schema.properties), ['baseUrl', 'deviceBaseUrl', 'clientId', 'clientSecret', 'locale'])
    assert.equal(schema.properties.baseUrl!.title, 'Prism server URL')
    assert.equal(schema.properties.deviceBaseUrl!.title, 'Prism URL for phones')
    assert.equal(schema.properties.clientSecret!.writeOnly, true)
    assert.deepEqual(schema.properties.locale!.enum, ['en', 'bn'])
    assert.ok(schema.required?.includes('clientSecret'))
    assert.ok(!schema.required?.includes('deviceBaseUrl'))
    assert.deepEqual(entry.recommendedThresholds, { minLivenessScore: 75, minMatchScore: 70 })
  })

  it('tests the connection with a token and a read that must answer 404, opening no session', async () => {
    await createPrismProvider().testConnection(ctx())
    assert.deepEqual(prism.requests.map((r) => `${r.method} ${r.path.replace(/[0-9a-f-]{36}$/, '<id>')}`), ['POST /api/v1/oauth2/token', 'GET /api/v1/verify/session/<id>'])
    assert.equal(prism.sessions.size, 0)
  })

  it('fails the connection test on a wrong secret or a missing scope', async () => {
    await assert.rejects(createPrismProvider().testConnection({ ...ctx(), config: { ...config(), clientSecret: 'wrong' } }), (e: ProviderError) => e.code === 'access_denied' && /invalid_client/.test(e.message))
    prism.scope = 'sessions:read'
    await assert.rejects(createPrismProvider().testConnection(ctx()), (e: ProviderError) => e.code === 'access_denied' && /sessions:write/.test(e.message))
  })

  it('opens the session with the reference photo, bound to the attempt, and no contact details', async () => {
    const reference = fakeJpeg()
    const created = await createPrismProvider().createSession(ctx(), { checkId: 'check-1', attempt: 2, reference })
    const open = prism.requests.find((r) => r.method === 'POST' && r.path === '/api/v1/verify/session')!
    const body = JSON.parse(open.body)
    assert.deepEqual(Object.keys(body).sort(), ['device_handoff', 'mode', 'reference_image_base64', 'user_ref'])
    assert.equal(body.user_ref, '12id:check-1:2')
    assert.equal(body.mode, 'reference_match')
    assert.equal(body.device_handoff, true)
    assert.equal(body.reference_image_base64, reference.toString('base64'))
    assert.equal(open.headers.authorization, 'Bearer tok-1')
    assert.equal(created.vendorSessionId, 'sess-1')
    assert.deepEqual(created.clientConfig, { baseUrl: prism.url, sessionToken: 'st_sess-1', locale: 'bn' })
  })

  it('gives the phone the device URL when one is set, and never the client secret', async () => {
    const created = await createPrismProvider().createSession({ ...ctx(), config: { ...config(), deviceBaseUrl: 'https://prism.bank.example/' } }, { checkId: 'c', attempt: 1, reference: fakeJpeg() })
    assert.equal((created.clientConfig as { baseUrl: string }).baseUrl, 'https://prism.bank.example')
    assert.ok(!JSON.stringify(created.clientConfig).includes(CLIENT_SECRET))
    assert.ok(!JSON.stringify(created.clientConfig).includes(CLIENT_ID))
  })

  it('reuses the token, and renews it once on a 401', async () => {
    const provider = createPrismProvider()
    await provider.createSession(ctx(), { checkId: 'c', attempt: 1, reference: fakeJpeg() })
    await provider.completeSession(ctx(), { vendorSessionId: 'sess-1', clientOutput: {}, checkId: 'c', attempt: 1 })
    assert.equal(prism.tokensIssued, 1)
    prism.rejectNextReads = 1
    const outcome = await provider.completeSession(ctx(), { vendorSessionId: 'sess-1', clientOutput: {}, checkId: 'c', attempt: 1 })
    assert.equal(outcome.status, 'ready')
    assert.equal(prism.tokensIssued, 2)
    prism.rejectNextReads = 2
    await assert.rejects(provider.completeSession(ctx(), { vendorSessionId: 'sess-1', clientOutput: {}, checkId: 'c', attempt: 1 }), (e: ProviderError) => e.code === 'access_denied')
  })

  it('maps a 429 to vendor_busy', async () => {
    prism.openStatus = 429
    await assert.rejects(createPrismProvider().createSession(ctx(), { checkId: 'c', attempt: 1, reference: fakeJpeg() }), (e: ProviderError) => e.code === 'vendor_busy')
  })

  it('reports an unreachable Prism', async () => {
    await assert.rejects(
      createPrismProvider().testConnection({ ...ctx(), config: { ...config(), baseUrl: 'http://127.0.0.1:1' } }),
      (e: ProviderError) => e.code === 'vendor_unreachable'
    )
  })

  describe('reading the result', () => {
    const provider = createPrismProvider()
    const complete = async (result: Record<string, unknown> | null, attempt = 1) => {
      await provider.createSession(ctx(), { checkId: 'check-r', attempt: 1, reference: fakeJpeg() })
      const id = `sess-${prism.sessions.size}`
      if (result) prism.results.set(id, result)
      return provider.completeSession(ctx(), { vendorSessionId: id, clientOutput: {}, checkId: 'check-r', attempt })
    }
    const ref = prismUserRef('check-r', 1)

    it('a pass gives scores on our 0–100 scale and no probe image', async () => {
      const outcome = await complete(null)
      assert.equal(outcome.status, 'ready')
      if (outcome.status !== 'ready') return
      assert.equal(outcome.livenessScore, 91.2)
      assert.equal(outcome.matchScore, 80.23)
      assert.equal(outcome.probeImage, undefined)
      assert.equal(outcome.raw.scansUsed, 2)
      assert.equal(outcome.raw.decision, 'pass')
      assert.equal(outcome.raw.testMode, false)
      assert.ok(!JSON.stringify(outcome.raw).includes(ref), 'raw does not repeat user_ref')
    })

    it('a session of a credential in Prism’s test mode never passes, wherever the flag is', async () => {
      const inResult = passed(ref)
      ;(inResult.result as Record<string, unknown>).test_mode = true
      for (const answer of [inResult, { ...passed(ref), test_mode: true }]) {
        const outcome = await complete(answer)
        assert.equal(outcome.status, 'failed')
        if (outcome.status === 'failed') {
          assert.equal(outcome.reason, 'vendor_failed')
          assert.equal(outcome.raw.testMode, true)
          assert.equal(outcome.raw.decision, 'pass')
        }
      }
      const off = { ...passed(ref), test_mode: false }
      ;(off.result as Record<string, unknown>).test_mode = false
      assert.equal((await complete(off)).status, 'ready')
    })

    it('pending and processing are not finished', async () => {
      assert.deepEqual(await complete(passed(ref, { status: 'pending', decision: null, score: null })), { status: 'pending' })
      assert.deepEqual(await complete(passed(ref, { status: 'processing', decision: null, score: null })), { status: 'pending' })
    })

    it('a failed scan in a session Prism leaves open is this attempt’s failure, not pending', async () => {
      // As Prism answered on staging, 2026-11-21 (session df94b8c8): liveness failed, the session still pending.
      const open = passed(ref, { status: 'pending', decision: null, score: null, faceMatch: 'not_measured' })
      const result = open.result as Record<string, unknown>
      result.liveness = { outcome: 'failed', hold: null, passive_score: 0.8371, active_score: 0, active_abstained: null }
      result.attempts = { liveness_used: 1, liveness_allowed: 10 }
      const outcome = await complete(open)
      assert.equal(outcome.status, 'failed')
      if (outcome.status === 'failed') {
        assert.equal(outcome.reason, 'vendor_failed')
        assert.equal(outcome.raw.liveness, 'failed')
        assert.equal(outcome.raw.scansUsed, 1)
      }
    })

    it('expired, rejected and review fail the attempt', async () => {
      const reason = async (r: Record<string, unknown>) => {
        const o = await complete(r)
        return o.status === 'failed' ? o.reason : o.status
      }
      assert.equal(await reason(passed(ref, { status: 'expired', decision: null, score: null })), 'vendor_expired')
      assert.equal(await reason(passed(ref, { status: 'rejected', decision: 'reject' })), 'vendor_failed')
      assert.equal(await reason(passed(ref, { status: 'review', decision: 'review' })), 'vendor_failed')
      assert.equal(await reason(passed(ref, { status: 'passed', decision: 'review' })), 'vendor_failed')
      assert.equal(await reason(passed(ref, { score: null })), 'vendor_failed')
    })

    it('a session of another attempt, or another mode, is refused', async () => {
      const other = await complete(null, 2)
      assert.equal(other.status, 'failed')
      if (other.status === 'failed') assert.equal(other.raw.userRefMatches, false)
      const liveness = await complete(passed(ref, { mode: 'liveness_only' }))
      assert.equal(liveness.status, 'failed')
      if (liveness.status === 'failed') assert.equal(liveness.raw.mode, 'liveness_only')
    })

    it('reads the server’s real shape: flags as objects; review after a step-up nobody could answer fails', async () => {
      // As Prism's UAT server answered on staging, 2026-11-18 (detail text shortened).
      const flag = { type: 'illumination_weak', detail: 'the face barely responded to the flash' }
      const real = {
        id: 'x', status: 'review', decision: 'review', score: 0.8801, mode: 'reference_match', fraud_flags: [flag],
        created_at: '2026-11-18T07:24:33.315115Z', updated_at: '2026-11-18T07:31:46.244161Z',
        result: {
          schema: 'prismid.result.v1', session_id: 'x', user_ref: ref, mode: 'reference_match', device_handoff: true,
          status: 'review', decision: 'review', decided_by: 'system', score: 0.8801,
          liveness: { outcome: 'passed', hold: null, passive_score: 0.7775, active_score: 1, active_abstained: null },
          face_match: { outcome: 'matched', similarity: 0.5514000058174133 },
          step_up: { outcome: 'unavailable', factor: null },
          reason_codes: ['step_up_not_cleared'], flags: [flag],
          attempts: { liveness_used: 1, liveness_allowed: 10 },
          timestamps: { created_at: '…', decided_at: null, device_joined_at: '…', expires_at: '…', updated_at: '…' },
          build: '9cf7c2d',
        },
      }
      const outcome = await complete(real)
      assert.equal(outcome.status, 'failed')
      if (outcome.status !== 'failed') return
      assert.equal(outcome.reason, 'vendor_failed')
      assert.deepEqual(outcome.raw.flags, ['illumination_weak'])
      assert.deepEqual(outcome.raw.reasonCodes, ['step_up_not_cleared'])
      assert.equal(outcome.raw.stepUp, 'unavailable')
      assert.ok(!JSON.stringify(outcome.raw).includes('barely'), 'the flag’s detail text is not kept')

      // The same with a pass: flag objects do not stop a pass from being read.
      const passing = { ...real, status: 'passed', decision: 'pass', result: { ...real.result, status: 'passed', decision: 'pass', reason_codes: [], step_up: { outcome: 'not_required', factor: null } } }
      const ok = await complete(passing)
      assert.equal(ok.status, 'ready')
      if (ok.status === 'ready') assert.deepEqual([ok.livenessScore, ok.matchScore], [88.01, 55.14])
    })

    it('no face measured gives a null match score', async () => {
      const outcome = await complete(passed(ref, { faceMatch: 'no_face_in_the_reference' }))
      assert.equal(outcome.status, 'ready')
      if (outcome.status === 'ready') assert.equal(outcome.matchScore, null)
    })

    it('a session Prism does not know fails', async () => {
      const outcome = await provider.completeSession(ctx(), { vendorSessionId: 'nope', clientOutput: {}, checkId: 'check-r', attempt: 1 })
      assert.equal(outcome.status, 'failed')
    })
  })
})

describe('prism through the service (database)', async () => {
  let db: Database | null = null
  beforeEach(async () => {
    prism.reset()
    db = await testDatabase()
  })
  after(closeTestDatabase)

  const skip = () => {
    if (!db) {
      console.log('# skipped: TEST_DATABASE_URL unreachable')
      return true
    }
    return false
  }

  it('keeps the stored secret when a save sends it empty or masked, and replaces it when sent', async () => {
    if (skip()) return
    const service = testService(db!, [createPrismProvider()])
    await service.putTenantProvider('t', 'prism', config())
    assert.equal((await service.testTenantProvider('t')).status, 'ok')

    // Only an option changed and the secret came back empty: still tested, still the old secret.
    const saved = await service.putTenantProvider('t', 'prism', { ...config(), clientSecret: '', locale: 'en' })
    assert.equal(saved.provider?.status, 'ok')
    assert.equal(saved.provider?.publicConfig.locale, 'en')
    assert.equal((await service.testTenantProvider('t')).status, 'ok')

    // The masked value an older console would send back is treated the same way.
    await service.putTenantProvider('t', 'prism', { ...config(), clientSecret: '••••cdef' })
    assert.equal((await service.testTenantProvider('t')).status, 'ok')

    // A new secret is a new connection: untested, and a wrong one fails the test.
    const changed = await service.putTenantProvider('t', 'prism', { ...config(), clientSecret: 'another-secret' })
    assert.equal(changed.provider?.status, 'untested')
    assert.equal((await service.testTenantProvider('t')).status, 'failed')
  })

  it('refuses an empty secret when nothing is stored', async () => {
    if (skip()) return
    const service = testService(db!, [createPrismProvider()])
    await assert.rejects(service.putTenantProvider('t2', 'prism', { ...config(), clientSecret: '' }), /clientSecret/)
  })

  it('a waiting configuration keeps the active secret too', async () => {
    if (skip()) return
    const service = testService(db!, [createPrismProvider()])
    await service.putTenantProvider('t3', 'prism', config())
    await service.putPendingProvider('t3', 'prism', { ...config(), clientSecret: '', locale: 'en' })
    await service.activatePendingProvider('t3')
    assert.equal((await service.testTenantProvider('t3')).status, 'ok')
  })

  it('runs a check end to end: the reference goes to Prism, the result is read and decided', async () => {
    if (skip()) return
    const { logger, lines } = capturingLogger()
    const service = testService(db!, [createPrismProvider()], logger)
    await service.putTenantProvider('t4', 'prism', config())
    await service.testTenantProvider('t4')
    const body = { ...defaultCheck('t4', { minLivenessScore: 75, minMatchScore: 50 }) }
    const { checkId } = await service.createCheck(body)

    const started = await service.startSession(checkId)
    assert.deepEqual(started.captureModule, { provider: 'prism', minVersion: 1 })
    const session = prism.sessions.get(started.vendorSessionId)!
    assert.equal(session.reference, body.referenceImage, 'Prism received the check’s reference photo')
    assert.equal(session.userRef, prismUserRef(checkId, 1))

    const done = await service.completeSession(started.sessionId, {})
    assert.equal(done.result.decision, 'passed')
    assert.equal(done.result.livenessScore, 91.2)
    assert.equal(done.result.matchScore, 80.23)
    assert.equal(done.check.status, 'passed')

    const [result] = await db!.select().from(schema.results).where(eq(schema.results.sessionId, started.sessionId))
    assert.equal(result!.probeSha256, null)
    const [check] = await db!.select().from(schema.checks).where(eq(schema.checks.id, checkId))
    assert.equal(check!.referenceCiphertext, null, 'the reference is wiped once decided')

    assert.ok(!lines.join('').includes(CLIENT_SECRET), 'the secret never reaches the logs')
    assert.ok(!lines.join('').includes('st_'), 'the session token never reaches the logs')
  })

  it('our thresholds apply on top of a Prism pass', async () => {
    if (skip()) return
    const service = testService(db!, [createPrismProvider()])
    await service.putTenantProvider('t5', 'prism', config())
    await service.testTenantProvider('t5')
    const { checkId } = await service.createCheck(defaultCheck('t5', { minLivenessScore: 75, minMatchScore: 90, maxAttempts: 1 }))
    const started = await service.startSession(checkId)
    const done = await service.completeSession(started.sessionId, {})
    assert.equal(done.result.decision, 'failed')
    assert.equal(done.result.reason, 'match_below_threshold')
    assert.equal(done.check.status, 'failed')
  })

  it('a pending Prism result leaves the session open for another read', async () => {
    if (skip()) return
    const service = testService(db!, [createPrismProvider()])
    await service.putTenantProvider('t6', 'prism', config())
    await service.testTenantProvider('t6')
    const { checkId } = await service.createCheck(defaultCheck('t6', { minLivenessScore: 75, minMatchScore: 50 }))
    const started = await service.startSession(checkId)
    prism.results.set(started.vendorSessionId, passed(prismUserRef(checkId, 1), { status: 'processing', decision: null, score: null }))
    await assert.rejects(service.completeSession(started.sessionId, {}), /result_not_ready|no result/)
    prism.results.delete(started.vendorSessionId)
    assert.equal((await service.completeSession(started.sessionId, {})).result.decision, 'passed')
  })
})
