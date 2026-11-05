import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { type EndorsementRequest, type TenantRegistry, checkEndorsement } from '../src/policy.ts'

// Nyms from the T2 run (implement/8-phase-2-findings.md).
const ENDORSER = 'N3YX7unyWS1iSNXeVc4seL'
const TENANT_NYM = 'EAHqZgP3xBtmKuCMe57eWu'
const OTHER_NYM = 'KaZDBincU3GEZYuNeMJH3M'

const tenants: TenantRegistry = {
  nymForTenant: async (tenantId) => (tenantId === 'tenant-a' ? TENANT_NYM : tenantId === 'tenant-b' ? OTHER_NYM : null),
}

const check = (input: Omit<EndorsementRequest, 'tenantId'> & { tenantId?: string }) =>
  checkEndorsement({ tenantId: 'tenant-a', ...input }, ENDORSER, tenants)

// Shapes as Credo builds them (T2 log).
const nymRequest = (overrides: Record<string, unknown> = {}, operation: Record<string, unknown> = {}) =>
  JSON.stringify({ identifier: ENDORSER, operation: { type: '1', dest: TENANT_NYM, verkey: 'x', ...operation }, ...overrides })
const authoredRequest = (type: string, overrides: Record<string, unknown> = {}) =>
  JSON.stringify({ identifier: TENANT_NYM, endorser: ENDORSER, signature: 'sig', operation: { type }, ...overrides })

describe('NYM endorsement', () => {
  it('allows the tenant-built, unsigned, role-less NYM', async () => {
    assert.deepEqual(await check({ kind: 'nym', request: nymRequest() }), {
      allowed: true,
      kind: 'nym',
      author: ENDORSER,
      operationType: '1',
    })
  })

  const refusals: Array<[string, string, RegExp]> = [
    ['a role', nymRequest({}, { role: '101' }), /role-less/],
    ['a trustee role', nymRequest({}, { role: '0' }), /role-less/],
    ['another DID', nymRequest({}, { dest: OTHER_NYM }), /not the DID registered/],
    ['a pre-signed request', nymRequest({ signature: 'x' }), /already signed/],
    ['a foreign author', nymRequest({ identifier: OTHER_NYM }), /endorser name/],
    ['an ATTRIB', nymRequest({}, { type: '100' }), /expected NYM/],
  ]
  for (const [label, request, reason] of refusals) {
    it(`refuses ${label}`, async () => {
      const decision = await check({ kind: 'nym', request })
      assert.equal(decision.allowed, false)
      assert.match((decision as { reason: string }).reason, reason)
    })
  }
})

describe('SCHEMA and CLAIM_DEF endorsement', () => {
  it('allows a schema authored by the tenant', async () => {
    assert.equal((await check({ kind: 'schema', request: authoredRequest('101') })).allowed, true)
  })

  it('allows a cred def authored by the tenant', async () => {
    assert.equal((await check({ kind: 'credentialDefinition', request: authoredRequest('102') })).allowed, true)
  })

  const refusals: Array<[string, EndorsementRequest['kind'], string, RegExp, string?]> = [
    ['a cred def sent as a schema', 'schema', authoredRequest('102'), /expected type 101/],
    ['another tenant as author', 'schema', authoredRequest('101', { identifier: OTHER_NYM }), /not the DID registered/],
    ['a request for a tenant it does not belong to', 'schema', authoredRequest('101'), /not the DID registered/, 'tenant-b'],
    ['a different endorser', 'schema', authoredRequest('101', { endorser: OTHER_NYM }), /our endorser/],
    ['a missing author signature', 'credentialDefinition', authoredRequest('102', { signature: undefined }), /signature missing/],
    ['an already multi-signed request', 'schema', authoredRequest('101', { signatures: { a: 'b' } }), /multi-signed/],
    ['an unknown tenant', 'schema', authoredRequest('101'), /no registered DID/, 'tenant-x'],
    ['non-JSON', 'schema', 'not json', /not a ledger request/],
  ]
  for (const [label, kind, request, reason, tenantId] of refusals) {
    it(`refuses ${label}`, async () => {
      // Spreading `tenantId: undefined` would override the default tenant, so only pass it when set.
      const decision = await check({ kind, request, ...(tenantId ? { tenantId } : {}) })
      assert.equal(decision.allowed, false)
      assert.match((decision as { reason: string }).reason, reason)
    })
  }
})

describe('revocation registry endorsement (implement/32 R1)', () => {
  // Operation shapes as Credo 0.7 builds them (implement/33 R0).
  const REGISTRY = `${TENANT_NYM}:4:${TENANT_NYM}:3:CL:8:revocable:CL_ACCUM:1`
  const definition = (operation: Record<string, unknown> = {}) =>
    authoredRequest('113', {
      operation: { type: '113', id: REGISTRY, credDefId: `${TENANT_NYM}:3:CL:8:revocable`, revocDefType: 'CL_ACCUM', tag: '1', value: {}, ...operation },
    })
  const entry = (value: Record<string, unknown> = {}, operation: Record<string, unknown> = {}) =>
    authoredRequest('114', {
      operation: { type: '114', revocRegDefId: REGISTRY, revocDefType: 'CL_ACCUM', value: { accum: 'a', issued: [1, 2, 3], revoked: [], ...value }, ...operation },
    })

  it('allows a registry definition for a credential definition of the tenant', async () => {
    assert.equal((await check({ kind: 'revocationRegistryDefinition', request: definition() })).allowed, true)
  })

  it('allows the first entry of a registry of the tenant', async () => {
    assert.equal((await check({ kind: 'revocationStatusList', request: entry() })).allowed, true)
  })

  const refusals: Array<[string, EndorsementRequest['kind'], string, RegExp]> = [
    ["a definition for another tenant's credential definition", 'revocationRegistryDefinition', definition({ credDefId: `${OTHER_NYM}:3:CL:8:x` }), /not a credential definition of this tenant/],
    ['a definition without credDefId', 'revocationRegistryDefinition', definition({ credDefId: undefined }), /not a credential definition of this tenant/],
    ['an entry sent as a definition', 'revocationRegistryDefinition', entry(), /expected type 113/],
    ["an entry for another tenant's registry", 'revocationStatusList', entry({}, { revocRegDefId: `${OTHER_NYM}:4:x` }), /not a registry of this tenant/],
    ['a later entry (it has prevAccum)', 'revocationStatusList', entry({ prevAccum: 'p' }), /only the first entry/],
    ['an entry that revokes', 'revocationStatusList', entry({ revoked: [7] }), /revokes nothing/],
    ['an entry without a value', 'revocationStatusList', entry({}, { value: undefined }), /no value/],
    ['an entry from another author', 'revocationStatusList', authoredRequest('114', { identifier: OTHER_NYM, operation: { type: '114', revocRegDefId: REGISTRY, value: {} } }), /not the DID registered/],
  ]
  for (const [label, kind, request, reason] of refusals) {
    it(`refuses ${label}`, async () => {
      const decision = await check({ kind, request })
      assert.equal(decision.allowed, false)
      assert.match((decision as { reason: string }).reason, reason)
    })
  }
})
