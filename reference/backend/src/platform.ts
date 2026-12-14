/**
 * The 12id platform API calls a customer backend makes. Each is one HTTPS request with the
 * organisation's API key; the key is what tells the platform which organisation is calling.
 * Reference: https://docs.12id.com (API reference).
 */

export class PlatformError extends Error {
  readonly status: number
  readonly body: unknown
  constructor(method: string, path: string, status: number, body: unknown) {
    super(`${method} ${path} answered ${status} ${JSON.stringify(body)}`)
    this.status = status
    this.body = body
  }
}

/**
 * The photo the user's live face is compared with (base64 JPEG or PNG, one face). Where the
 * organisation's policy requires a face check, a command without it is refused with 422
 * `biometric_reference_required`; 12id deletes the image as soon as the check is decided.
 */
export interface FaceReference {
  referenceImage: string
}

/**
 * What a proof request may carry for the face check. `params` are the numbers a template's
 * conditional rule is decided from (e.g. `{ amount: 7200 }` for "amount ≥ 5000"). The rule is set in
 * the console and 12id applies it: send the numbers with every request and do not decide here. A
 * request that lacks one the rule names is refused with 422 `biometric_param_required`.
 */
export interface ProofFaceCheck {
  referenceImage?: string
  params?: Record<string, number>
}

/**
 * The answer to an offer: the credential exchange, or, when the organisation approves each credential of
 * this definition in the console first, the request that waits (`credential.issuance_request_changed`
 * webhooks follow; once approved, the exchange's own `credential.state_changed` webhooks).
 */
export type OfferAnswer = { id: string; state: string } | { status: 'awaiting-approval'; issuanceRequest: { id: string; status: string } }

export interface Platform {
  createWallet(externalId: string, idempotencyKey: string): Promise<{ id: string; walletToken: string }>
  reissueWalletToken(walletId: string): Promise<{ id: string; walletToken: string }>
  createInvitation(externalId: string): Promise<{ invitationId: string; invitationUrl: string }>
  offerCredential(input: { connectionId: string; credentialDefinitionId: string; attributes: Record<string, string>; externalId: string; biometric?: FaceReference }, idempotencyKey: string): Promise<OfferAnswer>
  requestProof(input: { connectionId: string; templateId: string; externalId: string; biometric?: ProofFaceCheck }, idempotencyKey: string): Promise<{ id: string; state: string }>
  revokeWallet(walletId: string): Promise<void>
  eraseConnection(connectionId: string): Promise<void>
}

export function platformClient(baseUrl: string, apiKey: string): Platform {
  async function post<T>(path: string, body: unknown, idempotencyKey?: string, method = 'POST'): Promise<T> {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${apiKey}`,
        // A DELETE has no body, and the platform refuses a JSON content type without one.
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        // A retry with the same key returns the first answer instead of doing the work twice.
        ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    })
    const json = (await response.json().catch(() => ({}))) as T
    if (!response.ok) throw new PlatformError(method, path, response.status, json)
    return json
  }

  return {
    // One wallet per app installation. `externalId` is our own reference; the platform never learns who the user is.
    createWallet: (externalId, idempotencyKey) => post('/v1/wallets', { externalId }, idempotencyKey),
    // A new token for the same wallet, when the SDK says the previous one was rejected; that one stops working.
    reissueWalletToken: (walletId) => post(`/v1/wallets/${encodeURIComponent(walletId)}/token`, {}),
    // The invitation the app passes to the SDK's connect(). `externalId` comes back on the connection's webhooks.
    createInvitation: (externalId) => post('/v1/connections/invitations', { externalId }),
    // Asynchronous: the answer is the exchange record, or the approval request it waits on; progress arrives as webhooks.
    offerCredential: (input, idempotencyKey) => post('/v1/credentials/offer', input, idempotencyKey),
    // Asynchronous: the result arrives as proof.state_changed with `verified` and `disclosed`.
    requestProof: (input, idempotencyKey) => post('/v1/proofs/request', input, idempotencyKey),
    // The wallet's token stops working at once; 12id removes its mediator connection 30 days later.
    revokeWallet: async (walletId) => {
      await post(`/v1/wallets/${encodeURIComponent(walletId)}`, undefined, undefined, 'DELETE')
    },
    // The person's whole relationship with the organisation: the connection and every exchange on it. 409 while an exchange still runs.
    eraseConnection: async (connectionId) => {
      await post(`/v1/connections/${encodeURIComponent(connectionId)}/erase`, {})
    },
  }
}
