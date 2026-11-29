/**
 * Prism face verification (implement/30-prism-biometric.md P1), Prism 1.5.1's server-opened sessions.
 *
 * biometric-service holds the tenant's OAuth2 client and opens each Prism session with the reference
 * photo; the phone gets only the session token and scans. Prism matches the face in its own session,
 * so there is no matchFaces step and no probe image. We then read the result with our own credential
 * and check that it is the session we opened (`user_ref`, mode).
 *
 * Prism's own decision must be `pass`; the check's thresholds then apply on top (owner decision 1).
 * `review` is not a pass: a scan Prism holds for a person fails the attempt. Neither is a session opened by a
 * credential Prism has put in test mode (`test_mode`, since 21 November 2026): Prism says it is never a real
 * customer's verification.
 */
import { createHash, randomUUID } from 'node:crypto'
import { isIP } from 'node:net'

import { z } from 'zod'

import { type BiometricProvider, type ProviderContext, ProviderError, type SessionOutcome, maskSecret } from './types.ts'

const REQUEST_TIMEOUT_MS = 15_000
/** A token is renewed this long before Prism says it expires. */
const TOKEN_MARGIN_MS = 60_000

/** http is allowed only to an address that cannot be on the internet: an on-premises Prism. */
function isPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '')
  if (host === 'localhost' || (!host.includes('.') && !isIP(host))) return true
  if (isIP(host) === 4) {
    const [a, b] = host.split('.').map(Number) as [number, number]
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
  }
  return host === '::1' || /^f[cd]/i.test(host)
}

// No transforms in this schema: the console renders its form from the schema's JSON Schema, which
// cannot represent them. URLs are trimmed where they are used.
const trimUrl = (url: string) => url.replace(/\/+$/, '')

const configSchema = z
  .object({
    baseUrl: z
      .url()
      .refine((url) => {
        const parsed = new URL(url)
        return parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isPrivateHost(parsed.hostname))
      }, 'must be https (http only to a private address)')
      .meta({
        title: 'Prism server URL',
        description: 'Where 12id reaches Prism. On premises, its internal address.',
        examples: ['https://prism.bank.example'],
      }),
    // The console sends an empty field as ''.
    deviceBaseUrl: z
      .union([z.literal(''), z.url().refine((url) => url.startsWith('https://'), 'must be https')])
      .optional()
      .meta({
        title: 'Prism URL for phones',
        description: 'Where phones reach Prism, if not the address above (for example the bank’s public address). Leave empty to use the server URL.',
      }),
    clientId: z.string().trim().min(1).max(200).meta({ title: 'Client id', description: 'The Prism OAuth2 client issued for this organisation.' }),
    clientSecret: z.string().min(1).max(500).meta({
      title: 'Client secret',
      description: 'Stored encrypted and never shown again.',
      writeOnly: true,
    }),
    locale: z.enum(['en', 'bn']).default('en').meta({
      title: 'Language on the phone',
      description: 'The language of the face-scan screens.',
      optionLabels: { en: 'English', bn: 'Bangla' },
    }),
  })
  .strict()

type PrismConfig = z.infer<typeof configSchema>

const tokenResponse = z.object({ access_token: z.string().min(1), expires_in: z.number().positive(), scope: z.string().optional() })
const sessionResponse = z.object({ session_id: z.string().min(1), session_token: z.string().min(1) })

/**
 * A reason code or flag: Prism's documents show strings, its server sends `{ type, detail }` for flags
 * (staging, 2026-11-18). Either is kept as its name; the detail text is not stored.
 */
const codes = z
  .array(z.union([z.string(), z.object({ type: z.string() }).passthrough(), z.unknown()]))
  .nullish()
  .transform((list) => (list ?? []).map((item) => (typeof item === 'string' ? item : typeof item === 'object' && item && typeof (item as { type?: unknown }).type === 'string' ? (item as { type: string }).type : 'unknown')))

/** The fields we read from `GET /verify/session/{id}` (prismid.result.v1); everything else is ignored. */
const resultResponse = z.object({
  status: z.string(),
  decision: z.string().nullish(),
  score: z.number().nullish(),
  mode: z.string().nullish(),
  test_mode: z.boolean().nullish(),
  fraud_flags: codes,
  result: z
    .object({
      user_ref: z.string().nullish(),
      test_mode: z.boolean().nullish(),
      mode: z.string().nullish(),
      liveness: z.object({ outcome: z.string().nullish(), hold: z.unknown(), passive_score: z.number().nullish(), active_score: z.number().nullish() }).partial().nullish(),
      face_match: z.object({ outcome: z.string().nullish(), similarity: z.number().nullish() }).partial().nullish(),
      step_up: z.object({ outcome: z.string().nullish() }).partial().nullish(),
      reason_codes: codes,
      flags: codes,
      attempts: z.object({ liveness_used: z.number().nullish(), liveness_allowed: z.number().nullish() }).partial().nullish(),
      build: z.string().nullish(),
    })
    .nullish(),
})

/** Face-match outcomes that carry a real similarity reading. */
const MEASURED_MATCH = new Set(['matched', 'weak_match', 'different_people'])

/** Our binding of one Prism session to one attempt of one check. */
export const prismUserRef = (checkId: string, attempt: number) => `12id:${checkId}:${attempt}`

const toScore = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 10_000) / 100

export interface PrismProviderOptions {
  /** Test seam. */
  fetch?: typeof fetch
}

export function createPrismProvider(options: PrismProviderOptions = {}): BiometricProvider {
  const doFetch = options.fetch ?? fetch
  const tokens = new Map<string, { token: string; renewAt: number }>()

  // The secret's hash, so a rotated secret never reuses the old one's token.
  const cacheKey = (config: PrismConfig) => `${trimUrl(config.baseUrl)}|${config.clientId}|${createHash('sha256').update(config.clientSecret).digest('hex')}`

  async function request(url: string, init: RequestInit): Promise<Response> {
    try {
      return await doFetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
    } catch (error) {
      throw new ProviderError('vendor_unreachable', `Prism did not answer at ${new URL(url).origin}: ${(error as Error).message}`)
    }
  }

  /** Prism's own message for a refused call; never contains our secret (we never send it in a URL). */
  async function refusal(response: Response, what: string): Promise<ProviderError> {
    const body = (await response.json().catch(() => ({}))) as { error_code?: string; error?: string; message?: string; error_description?: string }
    const detail = [body.error_code ?? body.error, body.message ?? body.error_description].filter(Boolean).join(': ') || response.statusText
    const message = `${what}: Prism answered ${response.status} (${detail})`
    if (response.status === 401 || response.status === 403) return new ProviderError('access_denied', message)
    if (response.status === 429) return new ProviderError('vendor_busy', message)
    return new ProviderError('vendor_error', message)
  }

  async function token(config: PrismConfig, fresh = false): Promise<{ token: string; scope: string | undefined }> {
    const key = cacheKey(config)
    const cached = tokens.get(key)
    if (!fresh && cached && cached.renewAt > Date.now()) return { token: cached.token, scope: undefined }
    const response = await request(`${trimUrl(config.baseUrl)}/api/v1/oauth2/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: config.clientId, client_secret: config.clientSecret }).toString(),
    })
    if (!response.ok) {
      tokens.delete(key)
      throw await refusal(response, 'token')
    }
    const parsed = tokenResponse.safeParse(await response.json().catch(() => null))
    if (!parsed.success) throw new ProviderError('vendor_error', 'token: Prism answered without an access token')
    tokens.set(key, { token: parsed.data.access_token, renewAt: Date.now() + parsed.data.expires_in * 1000 - TOKEN_MARGIN_MS })
    return { token: parsed.data.access_token, scope: parsed.data.scope }
  }

  /** A call with the tenant's bearer token; a 401 renews the token once. */
  async function authorized(config: PrismConfig, path: string, init: RequestInit = {}): Promise<Response> {
    const send = async (fresh: boolean) => {
      const { token: bearer } = await token(config, fresh)
      return request(`${trimUrl(config.baseUrl)}${path}`, { ...init, headers: { ...init.headers, authorization: `Bearer ${bearer}`, accept: 'application/json' } })
    }
    const first = await send(false)
    if (first.status !== 401) return first
    await first.body?.cancel()
    return send(true)
  }

  return {
    id: 'prism',
    displayName: 'Prism face verification',
    configSchema,
    captureModule: { provider: 'prism', minVersion: 1 },
    connectionKeys: ['baseUrl', 'clientId', 'clientSecret'],
    secretKeys: ['clientSecret'],
    // Prism's face-match line since 28 November 2026: 0.70 passes, 0.30-0.70 is review (CHANGES-1.5.md), so a lower
    // match threshold never applies. Prism's composite line is not published; 75 is ours, and Prism's own decision
    // must be pass anyway (decision 1).
    recommendedThresholds: { minLivenessScore: 75, minMatchScore: 70 },

    publicConfig(config) {
      const c = configSchema.parse(config)
      return { baseUrl: trimUrl(c.baseUrl), ...(c.deviceBaseUrl ? { deviceBaseUrl: trimUrl(c.deviceBaseUrl) } : {}), clientId: c.clientId, clientSecret: maskSecret(c.clientSecret), locale: c.locale }
    },

    /** The token with both scopes, then a read Prism must answer 404 to. Opens no session. */
    async testConnection(ctx) {
      const config = configSchema.parse(ctx.config)
      tokens.delete(cacheKey(config))
      const { scope } = await token(config, true)
      if (scope !== undefined) {
        const scopes = scope.split(/\s+/)
        const lacking = ['sessions:write', 'sessions:read'].filter((s) => !scopes.includes(s))
        if (lacking.length) throw new ProviderError('access_denied', `the Prism client lacks the scope ${lacking.join(' and ')}`)
      }
      const probe = await authorized(config, `/api/v1/verify/session/${randomUUID()}`)
      if (probe.status === 404) {
        await probe.body?.cancel()
        return
      }
      throw await refusal(probe, 'reading a session')
    },

    async createSession(ctx, input) {
      const config = configSchema.parse(ctx.config)
      const response = await authorized(config, '/api/v1/verify/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // No `notify`: we send Prism no contact details (30-prism-biometric.md design).
        body: JSON.stringify({
          user_ref: prismUserRef(input.checkId, input.attempt),
          mode: 'reference_match',
          device_handoff: true,
          reference_image_base64: input.reference.toString('base64'),
        }),
      })
      if (!response.ok) throw await refusal(response, 'opening a session')
      const parsed = sessionResponse.safeParse(await response.json().catch(() => null))
      if (!parsed.success) throw new ProviderError('vendor_error', 'opening a session: Prism answered without a session id and token')
      return {
        vendorSessionId: parsed.data.session_id,
        clientConfig: { baseUrl: trimUrl(config.deviceBaseUrl || config.baseUrl), sessionToken: parsed.data.session_token, locale: config.locale },
      }
    },

    async completeSession(ctx, input): Promise<SessionOutcome> {
      const config = configSchema.parse(ctx.config)
      const response = await authorized(config, `/api/v1/verify/session/${encodeURIComponent(input.vendorSessionId)}`)
      if (response.status === 404) {
        await response.body?.cancel()
        return { status: 'failed', reason: 'vendor_failed', raw: { note: 'Prism has no such session for this client' } }
      }
      if (!response.ok) throw await refusal(response, 'reading the result')
      const parsed = resultResponse.safeParse(await response.json().catch(() => null))
      if (!parsed.success) throw new ProviderError('vendor_error', 'reading the result: Prism answered in an unexpected shape')
      const r = parsed.data
      const doc = r.result ?? undefined
      const testMode = r.test_mode === true || doc?.test_mode === true

      const raw: Record<string, unknown> = {
        status: r.status,
        decision: r.decision ?? null,
        score: r.score ?? null,
        liveness: doc?.liveness?.outcome ?? null,
        livenessHold: doc?.liveness?.hold ?? null,
        passiveScore: doc?.liveness?.passive_score ?? null,
        activeScore: doc?.liveness?.active_score ?? null,
        faceMatch: doc?.face_match?.outcome ?? null,
        similarity: doc?.face_match?.similarity ?? null,
        stepUp: doc?.step_up?.outcome ?? null,
        reasonCodes: doc?.reason_codes ?? [],
        flags: doc?.flags ?? r.fraud_flags,
        scansUsed: doc?.attempts?.liveness_used ?? null,
        scansAllowed: doc?.attempts?.liveness_allowed ?? null,
        build: doc?.build ?? null,
        testMode,
      }

      if (r.status === 'pending' || r.status === 'processing') {
        // A failed scan leaves Prism's session open for another scan in the same session (up to 10). 12iD counts one
        // scan per attempt (follow-up F1): the phone only completes once Prism's screen has closed, so a failed
        // liveness then is this attempt's result. Waiting would end in the app's "network unavailable" (staging,
        // 2026-11-21, session df94b8c8).
        if (doc?.liveness?.outcome === 'failed') return { status: 'failed', reason: 'vendor_failed', raw: { ...raw, note: 'the scan failed; Prism left the session open for another scan' } }
        return { status: 'pending' }
      }
      if (r.status === 'expired') return { status: 'failed', reason: 'vendor_expired', raw }

      // The session must be the one we opened for this attempt.
      const expectedRef = prismUserRef(input.checkId, input.attempt)
      const mode = doc?.mode ?? r.mode
      if (doc?.user_ref !== expectedRef || mode !== 'reference_match') {
        return { status: 'failed', reason: 'vendor_failed', raw: { ...raw, note: 'the Prism session does not belong to this attempt', userRefMatches: doc?.user_ref === expectedRef, mode: mode ?? null } }
      }

      if (testMode) return { status: 'failed', reason: 'vendor_failed', raw: { ...raw, note: 'a session of a Prism credential in test mode is never a customer’s verification' } }
      if (r.status !== 'passed' || r.decision !== 'pass') return { status: 'failed', reason: 'vendor_failed', raw }
      if (typeof r.score !== 'number') return { status: 'failed', reason: 'vendor_failed', raw: { ...raw, note: 'a pass without a score' } }

      const matchOutcome = doc?.face_match?.outcome
      const similarity = doc?.face_match?.similarity
      const matchScore = matchOutcome && MEASURED_MATCH.has(matchOutcome) && typeof similarity === 'number' ? toScore(similarity) : null
      return { status: 'ready', livenessScore: toScore(r.score), matchScore, raw }
    },

    async matchFaces() {
      throw new Error('prism matches inside its own session; matchFaces is never called')
    },
  }
}
