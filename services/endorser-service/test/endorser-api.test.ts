import assert from 'node:assert/strict'
import { Writable } from 'node:stream'
import { describe, it } from 'node:test'

import { INTERNAL_TOKEN_HEADER } from '@12id/credo-base/endorsement-contract.ts'
import { pino } from 'pino'

import type { BindResult, TenantBindings } from '../src/db/bindings.ts'
import { type AuditEntry, buildEndorserApi } from '../src/http/endorser-api.ts'

const ENDORSER = 'N3YX7unyWS1iSNXeVc4seL'
const TENANT_NYM = 'EAHqZgP3xBtmKuCMe57eWu'
const OTHER_NYM = 'KaZDBincU3GEZYuNeMJH3M'
const TOKEN = 't'.repeat(40)

const silent = pino({ level: 'silent' }, new Writable({ write: (_c, _e, cb) => cb() }))

function memoryBindings(initial: Record<string, string> = {}): TenantBindings {
  const map = new Map(Object.entries(initial))
  return {
    nymForTenant: async (tenantId) => map.get(tenantId) ?? null,
    bind: async (tenantId, nym): Promise<BindResult> => {
      const existing = map.get(tenantId)
      if (existing === nym) return { result: 'already_bound', nym }
      if (existing) return { result: 'conflict', reason: 'tenant is already bound to a different nym' }
      if ([...map.values()].includes(nym)) return { result: 'conflict', reason: 'nym is bound to another tenant' }
      map.set(tenantId, nym)
      return { result: 'bound', nym }
    },
  }
}

function setup(overrides: { bindings?: TenantBindings; auditFails?: boolean } = {}) {
  const audit: AuditEntry[] = []
  const signed: string[] = []
  const api = buildEndorserApi({
    logger: silent,
    token: TOKEN,
    endorserNym: ENDORSER,
    bindings: overrides.bindings ?? memoryBindings({ 'tenant-a': TENANT_NYM }),
    sign: async (request) => {
      signed.push(request)
      return `${request}#signed`
    },
    audit: {
      record: async (entry) => {
        if (overrides.auditFails) throw new Error('audit database down')
        audit.push(entry)
      },
    },
  })
  return { api, audit, signed }
}

const auth = { [INTERNAL_TOKEN_HEADER]: TOKEN }
const schemaRequest = JSON.stringify({ identifier: TENANT_NYM, endorser: ENDORSER, signature: 'sig', operation: { type: '101' } })

describe('authentication', () => {
  it('health needs no token; everything else does', async () => {
    const { api } = setup()
    assert.equal((await api.inject({ method: 'GET', url: '/healthz' })).statusCode, 200)
    const missing = await api.inject({ method: 'POST', url: '/endorse', payload: {} })
    assert.equal(missing.statusCode, 401)
    const wrong = await api.inject({ method: 'POST', url: '/endorse', payload: {}, headers: { [INTERNAL_TOKEN_HEADER]: 'x'.repeat(40) } })
    assert.equal(wrong.statusCode, 401)
    await api.close()
  })

  it('refuses to start with a short token', () => {
    assert.throws(() =>
      buildEndorserApi({ logger: silent, token: 'short', endorserNym: ENDORSER, bindings: memoryBindings(), sign: async (r) => r, audit: { record: async () => undefined } })
    )
  })
})

describe('POST /tenants/bind', () => {
  it('binds once, then reports already_bound, and refuses a rebind', async () => {
    const { api } = setup({ bindings: memoryBindings() })
    const first = await api.inject({ method: 'POST', url: '/tenants/bind', headers: auth, payload: { tenantId: 'tenant-a', nym: TENANT_NYM } })
    assert.equal(first.statusCode, 200)
    assert.equal(first.json().result, 'bound')
    const again = await api.inject({ method: 'POST', url: '/tenants/bind', headers: auth, payload: { tenantId: 'tenant-a', nym: TENANT_NYM } })
    assert.equal(again.json().result, 'already_bound')
    const rebind = await api.inject({ method: 'POST', url: '/tenants/bind', headers: auth, payload: { tenantId: 'tenant-a', nym: OTHER_NYM } })
    assert.equal(rebind.statusCode, 409)
    await api.close()
  })

  it('validates the nym format', async () => {
    const { api } = setup()
    const response = await api.inject({ method: 'POST', url: '/tenants/bind', headers: auth, payload: { tenantId: 'tenant-a', nym: 'not-a-nym' } })
    assert.equal(response.statusCode, 400)
    await api.close()
  })
})

describe('error responses', () => {
  it('a database failure returns a generic 500 without the SQL text', async () => {
    const failing: TenantBindings = {
      nymForTenant: async () => null,
      bind: async () => {
        throw new Error('Failed query: insert into "tenant_bindings" ("tenant_id", "nym") values ($1, $2)\nparams: tenant-a,EAHqZgP3xBtmKuCMe57eWu')
      },
    }
    const { api } = setup({ bindings: failing })
    const response = await api.inject({ method: 'POST', url: '/tenants/bind', headers: auth, payload: { tenantId: 'tenant-a', nym: TENANT_NYM } })
    assert.equal(response.statusCode, 500)
    assert.deepEqual(response.json(), { error: 'internal', reason: 'internal error' })
    assert.doesNotMatch(response.body, /Failed query|tenant_bindings|params/)
    await api.close()
  })
})

describe('postgresErrorCode', () => {
  it('reads the SQLSTATE from pg errors and from drizzle-wrapped errors', async () => {
    const { postgresErrorCode } = await import('@12id/credo-base/fastify-errors.ts')
    assert.equal(postgresErrorCode({ code: '23505' }), '23505')
    assert.equal(postgresErrorCode(Object.assign(new Error('Failed query'), { cause: { code: '23505' } })), '23505')
    assert.equal(postgresErrorCode(new Error('plain')), undefined)
  })
})

describe('POST /endorse', () => {
  it('signs an allowed request and audits it', async () => {
    const { api, audit, signed } = setup()
    const response = await api.inject({ method: 'POST', url: '/endorse', headers: auth, payload: { tenantId: 'tenant-a', kind: 'schema', request: schemaRequest } })
    assert.equal(response.statusCode, 200)
    assert.equal(response.json().endorsedRequest, `${schemaRequest}#signed`)
    assert.equal(signed.length, 1)
    assert.equal(audit.length, 1)
    assert.equal(audit[0].allowed, true)
    assert.equal(audit[0].operationType, '101')
    assert.match(audit[0].requestSha256, /^[0-9a-f]{64}$/)
    await api.close()
  })

  it('refuses a disallowed request without signing, and audits the refusal', async () => {
    const { api, audit, signed } = setup()
    const nymWithRole = JSON.stringify({ identifier: ENDORSER, operation: { type: '1', dest: TENANT_NYM, role: '101' } })
    const response = await api.inject({ method: 'POST', url: '/endorse', headers: auth, payload: { tenantId: 'tenant-a', kind: 'nym', request: nymWithRole } })
    assert.equal(response.statusCode, 403)
    assert.match(response.json().reason, /role-less/)
    assert.equal(signed.length, 0)
    assert.equal(audit.length, 1)
    assert.equal(audit[0].allowed, false)
    await api.close()
  })

  it('does not release a signature when the audit write fails', async () => {
    const { api } = setup({ auditFails: true })
    const response = await api.inject({ method: 'POST', url: '/endorse', headers: auth, payload: { tenantId: 'tenant-a', kind: 'schema', request: schemaRequest } })
    assert.equal(response.statusCode, 500)
    assert.doesNotMatch(response.body, /#signed/)
    await api.close()
  })

  it('rejects an unknown kind before any policy check', async () => {
    const { api, audit } = setup()
    const response = await api.inject({ method: 'POST', url: '/endorse', headers: auth, payload: { tenantId: 'tenant-a', kind: 'attrib', request: schemaRequest } })
    assert.equal(response.statusCode, 400)
    assert.equal(audit.length, 0)
    await api.close()
  })
})

describe('daily ledger-write ceiling (review M3)', () => {
  function capped(ceiling: number, writtenToday: number) {
    const audit: AuditEntry[] = []
    const asked: Array<{ tenantId: string; since: Date }> = []
    const now = new Date('2026-09-22T12:00:00Z')
    const api = buildEndorserApi({
      logger: silent,
      token: TOKEN,
      endorserNym: ENDORSER,
      bindings: memoryBindings({ 'tenant-a': TENANT_NYM }),
      sign: async (request) => `${request}#signed`,
      audit: {
        record: async (entry) => void audit.push(entry),
        ledgerWritesSince: async (tenantId, since) => {
          asked.push({ tenantId, since })
          return writtenToday
        },
      },
      dailyLedgerWriteCeiling: ceiling,
      now: () => now,
    })
    return { api, audit, asked, now }
  }

  it('refuses a schema or cred def once the tenant reached the ceiling in the last 24 h, and audits the refusal', async () => {
    const { api, audit, asked, now } = capped(3, 3)
    const response = await api.inject({ method: 'POST', url: '/endorse', headers: auth, payload: { kind: 'schema', request: schemaRequest, tenantId: 'tenant-a' } })
    assert.equal(response.statusCode, 403)
    assert.match(response.json().reason, /daily ledger-write ceiling reached: 3 .* \(limit 3\)/)
    assert.equal(audit.at(-1)?.allowed, false)
    assert.equal(asked[0].tenantId, 'tenant-a')
    assert.equal(now.getTime() - asked[0].since.getTime(), 24 * 60 * 60 * 1000, 'a rolling 24 h window')
    await api.close()
  })

  it('signs below the ceiling, never counts NYMs, and 0 turns it off', async () => {
    const below = capped(3, 2)
    assert.equal((await below.api.inject({ method: 'POST', url: '/endorse', headers: auth, payload: { kind: 'schema', request: schemaRequest, tenantId: 'tenant-a' } })).statusCode, 200)
    await below.api.close()

    const nymRequest = JSON.stringify({ identifier: ENDORSER, operation: { type: '1', dest: TENANT_NYM } })
    const full = capped(3, 99)
    assert.equal((await full.api.inject({ method: 'POST', url: '/endorse', headers: auth, payload: { kind: 'nym', request: nymRequest, tenantId: 'tenant-a' } })).statusCode, 200, 'onboarding is never blocked')
    assert.equal(full.asked.length, 0)
    await full.api.close()

    // A registry's first entry belongs to a definition that was already counted (implement/32 R1).
    const firstEntry = JSON.stringify({ identifier: TENANT_NYM, endorser: ENDORSER, signature: 'sig', operation: { type: '114', revocRegDefId: `${TENANT_NYM}:4:${TENANT_NYM}:3:CL:8:revocable:CL_ACCUM:1`, revocDefType: 'CL_ACCUM', value: { accum: 'a', issued: [1, 2], revoked: [] } } })
    const atCeiling = capped(3, 99)
    assert.equal((await atCeiling.api.inject({ method: 'POST', url: '/endorse', headers: auth, payload: { kind: 'revocationStatusList', request: firstEntry, tenantId: 'tenant-a' } })).statusCode, 200, 'a registry is never stranded')
    assert.equal(atCeiling.asked.length, 0)
    await atCeiling.api.close()

    const off = capped(0, 99)
    assert.equal((await off.api.inject({ method: 'POST', url: '/endorse', headers: auth, payload: { kind: 'schema', request: schemaRequest, tenantId: 'tenant-a' } })).statusCode, 200)
    assert.equal(off.asked.length, 0)
    await off.api.close()
  })
})
