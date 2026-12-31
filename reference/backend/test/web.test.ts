import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'

import type { Config } from '../src/config.ts'
import type { Platform } from '../src/platform.ts'
import { createApp } from '../src/server.ts'
import { Store } from '../src/store.ts'
import { type Catalogue, tenantProblems } from '../src/tenant-check.ts'
import { DEMO_STAFF_ID } from '../src/web.ts'

const config: Config = {
  platformApiUrl: 'http://platform.invalid',
  platformApiKey: '12id_sk_test',
  webhookSecret: 'whsec_test',
  accessCode: 'open-sesame',
  port: 0,
  dataFile: '',
  appDownloadUrl: null,
  contactEmail: null,
  bankName: 'Test & Co',
  tenant: {
    credentialDefinitionId: 'cred-def-1',
    credential: { validDays: 365, attributes: { memberId: '{memberId}' } },
    actions: {
      transfer: { proofTemplateId: 'template-transfer', faceCheckParams: ['amount'] },
      webSignIn: { proofTemplateId: 'template-sign-in' },
      staffCheck: { proofTemplateId: 'template-staff', faceCheckParams: ['faceCheck'] },
      cashWithdrawal: { proofTemplateId: 'template-cash', faceCheckParams: ['amount'] },
    },
  },
}

const proofs: any[] = []
const platform: Platform = {
  createWallet: async () => ({ id: 'wallet-1', walletToken: '12id_wt_1' }),
  reissueWalletToken: async (id) => ({ id, walletToken: '12id_wt_2' }),
  createInvitation: async () => ({ invitationId: 'oob-1', invitationUrl: 'https://agent.test/?oob=abc' }),
  offerCredential: async () => ({ id: 'credential-1', state: 'offer-sent' }),
  async requestProof(input) {
    proofs.push(input)
    return { id: `proof-${proofs.length}`, state: 'request-sent' }
  },
  revokeWallet: async () => {},
  eraseConnection: async () => {},
}

let dir: string
let app: Server
let base: string
let store: Store

async function start(settings: Config) {
  const server = createApp({ config: settings, platform, store, log: () => {} })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), '12id-web-'))
  store = new Store(join(dir, 'store.json'))
  ;({ server: app, url: base } = await start(config))
})
after(async () => {
  await new Promise((resolve) => app.close(resolve))
  rmSync(dir, { recursive: true, force: true })
})

async function call(method: string, path: string, body?: unknown, { token, cookie }: { token?: string; cookie?: string } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...(cookie ? { cookie } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  return { status: response.status, json: (await response.json().catch(() => ({}))) as Record<string, any>, setCookie: response.headers.get('set-cookie') }
}

async function webhook(type: string, data: Record<string, unknown>) {
  const body = JSON.stringify({ id: randomUUID(), type, createdAt: new Date().toISOString(), tenantId: 'tenant', data })
  const t = Math.floor(Date.now() / 1000)
  const signature = createHmac('sha256', config.webhookSecret).update(`${t}.${body}`).digest('hex')
  const response = await fetch(`${base}/webhooks/12id`, { method: 'POST', headers: { 'x-12id-signature': `t=${t},v1=${signature}` }, body })
  assert.equal(response.status, 200)
}

/** A customer whose phone holds the card. */
async function customer(name: string, card = true) {
  const { json } = await call('POST', '/session', { name, accessCode: 'open-sesame', installationId: randomUUID() })
  const { id, memberId } = json.user as { id: string; memberId: string }
  await webhook('connection.state_changed', { id: `connection-${id}`, state: 'completed', externalId: id })
  if (card) await webhook('credential.state_changed', { state: 'done', externalId: id })
  return { id, memberId, token: json.sessionToken as string }
}

/** The phone's answer, as 12id reports it. */
const answer = (action: string, memberId: string, extra: Record<string, unknown> = {}) =>
  webhook('proof.state_changed', { state: 'done', externalId: action, verified: true, disclosed: { customer: { memberId } }, ...extra })

const cookieOf = (header: string | null) => header!.split(';')[0]!

async function signIn(user: { memberId: string }) {
  const asked = (await call('POST', '/web/sign-in', { memberId: user.memberId })).json
  await answer(asked.id, user.memberId)
  return cookieOf((await call('GET', `/web/requests/${asked.id}`, undefined, asked as { token: string })).setCookie)
}

test('website sign-in: the phone sees the request, and approving opens the account once', async () => {
  const user = await customer('Ada Lovelace')
  assert.deepEqual((await call('GET', '/actions/pending', undefined, user)).json, { action: null })

  const asked = await call('POST', '/web/sign-in', { memberId: ` ${user.memberId.slice(0, 4)} ${user.memberId.slice(4)}` })
  assert.equal(asked.status, 200)
  assert.deepEqual(proofs.at(-1), { connectionId: `connection-${user.id}`, templateId: 'template-sign-in', externalId: asked.json.id })

  const pending = (await call('GET', '/actions/pending', undefined, user)).json.action
  assert.deepEqual({ id: pending.id, type: pending.type, state: pending.state }, { id: asked.json.id, type: 'webSignIn', state: 'pending' })
  assert.equal(JSON.stringify(pending).includes('token'), false)
  assert.equal(pending.code, '') // Demo app 16 reads it

  const path = `/web/requests/${asked.json.id}`
  const mine = { token: asked.json.token as string }
  assert.deepEqual((await call('GET', path, undefined, mine)).json, { state: 'pending' })
  assert.equal((await call('GET', '/web/account')).status, 401)

  await answer(asked.json.id, user.memberId)
  // Another browser cannot collect the approval: neither without the token nor with a wrong one.
  assert.equal((await call('GET', path)).status, 404)
  assert.equal((await call('GET', path, undefined, { token: 'guess' })).status, 404)
  const done = await call('GET', path, undefined, mine)
  assert.deepEqual(done.json, { state: 'approved' })
  assert.match(done.setCookie!, /^bank_session=.+; HttpOnly; Secure; SameSite=Strict$/)
  assert.equal((await call('GET', path, undefined, mine)).status, 404)

  const cookie = cookieOf(done.setCookie)
  assert.deepEqual((await call('GET', '/web/account', undefined, { cookie })).json, { name: 'Ada Lovelace', memberId: user.memberId, payments: [] })
  await call('POST', '/web/sign-out', {}, { cookie })
  assert.equal((await call('GET', '/web/account', undefined, { cookie })).status, 401)
})

test('declined, cancelled, invalid and too late: no session', async () => {
  const user = await customer('Grace')
  const ask = async () => (await call('POST', '/web/sign-in', { memberId: user.memberId })).json as { id: string; token: string }
  const state = async (asked: { id: string; token: string }) => {
    const { json, setCookie } = await call('GET', `/web/requests/${asked.id}`, undefined, asked)
    assert.equal(setCookie, null)
    return json.state
  }

  const declined = await ask()
  await webhook('proof.state_changed', { state: 'abandoned', externalId: declined.id })
  assert.equal(await state(declined), 'declined')

  const unverified = await ask()
  await answer(unverified.id, user.memberId, { verified: false })
  assert.equal(await state(unverified), 'failed')

  const otherCard = await ask()
  await answer(otherCard.id, '00000000')
  assert.equal(await state(otherCard), 'failed')

  // Cancelled on the page: an approval that arrives afterwards changes nothing.
  const cancelled = await ask()
  assert.equal((await call('POST', `/web/requests/${cancelled.id}/cancel`, {})).status, 404)
  await call('POST', `/web/requests/${cancelled.id}/cancel`, {}, cancelled)
  await answer(cancelled.id, user.memberId)
  assert.equal(await state(cancelled), 'cancelled')

  // Too late, whether the phone's answer or the page's question comes first.
  const passed = new Date(Date.now() - 1_000).toISOString()
  for (const answered of [true, false]) {
    const late = await ask()
    const action = store.action(late.id)!
    store.saveAction({ ...action, outside: { ...action.outside!, expiresAt: passed } })
    if (answered) await answer(late.id, user.memberId)
    assert.equal(await state(late), 'expired')
    assert.deepEqual((await call('GET', '/actions/pending', undefined, user)).json, { action: null })
  }
})

test('one request at a time per customer, and only for customers with a card', async () => {
  const user = await customer('Hedy')
  assert.equal((await call('POST', '/web/sign-in', { memberId: '123' })).json.error, 'unknown_customer')
  assert.equal((await call('POST', '/web/sign-in', {})).json.error, 'unknown_customer')
  const without = await customer('No card', false)
  assert.equal((await call('POST', '/web/sign-in', { memberId: without.memberId })).json.error, 'no_card')

  const first = (await call('POST', '/web/sign-in', { memberId: user.memberId })).json
  assert.equal((await call('POST', '/web/sign-in', { memberId: user.memberId })).json.error, 'request_open')

  // A transfer started in the app takes over; while it waits, a page cannot put another request beside it.
  const transfer = (await call('POST', '/actions', { type: 'transfer', details: { payee: '1', amount: '10' } }, user)).json
  assert.equal(store.action(first.id)?.state, 'cancelled')
  assert.equal((await call('POST', '/web/sign-in', { memberId: user.memberId })).json.error, 'request_open')
  assert.equal((await call('POST', `/actions/${transfer.id}/cancel`, {}, await customer('Other'))).status, 404)
  assert.equal((await call('POST', `/actions/${transfer.id}/cancel`, {}, user)).json.state, 'cancelled')
  assert.equal((await call('POST', '/web/sign-in', { memberId: user.memberId })).status, 200)

  // The app cannot start what belongs to a page.
  for (const type of ['webSignIn', 'staffCheck', 'cashWithdrawal']) assert.equal((await call('POST', '/actions', { type }, user)).json.error, 'unknown_action')
})

test('staff check: behind the staff ID the page shows, no name before the approval, and the face check as 12id reports it', async () => {
  const user = await customer('Katherine Johnson')
  assert.equal((await call('POST', '/staff/checks', { memberId: user.memberId })).status, 401)
  assert.equal((await call('POST', '/staff/session', { staffId: 'STAFF-1002' })).json.error, 'wrong_staff_id')
  assert.ok((await (await fetch(`${base}/staff`)).text()).includes(`Demo staff ID: ${DEMO_STAFF_ID}`))
  const cookie = cookieOf((await call('POST', '/staff/session', { staffId: ' staff-1001 ' })).setCookie)
  assert.deepEqual((await call('GET', '/staff/session', undefined, { cookie })).json, { signedIn: true })

  for (const faceCheck of [true, false]) {
    const asked = await call('POST', '/staff/checks', { memberId: user.memberId, faceCheck }, { cookie })
    assert.equal(JSON.stringify(asked.json).includes('Katherine'), false)
    assert.deepEqual(proofs.at(-1).biometric, { params: { faceCheck: faceCheck ? 1 : 0 } })
    const mine = { token: asked.json.token as string, cookie }
    assert.deepEqual((await call('GET', `/web/requests/${asked.json.id}`, undefined, mine)).json, { state: 'pending' })
    await answer(asked.json.id, user.memberId, faceCheck ? { biometric: { status: 'passed' } } : { biometric: null })
    assert.equal((await call('GET', `/web/requests/${asked.json.id}`, undefined, { token: mine.token })).status, 401)
    assert.deepEqual((await call('GET', `/web/requests/${asked.json.id}`, undefined, mine)).json, { state: 'approved', customer: { name: 'Katherine Johnson', memberId: user.memberId }, faceChecked: faceCheck })
  }
  // A staff session is not a customer's, and the other way round.
  assert.equal((await call('GET', '/web/account', undefined, { cookie })).status, 401)
  assert.equal((await call('POST', '/staff/checks', { memberId: user.memberId }, { cookie: await signIn(user) })).status, 401)
})

test('payment from the website: needs the session, sends the amount for the face-check rule, shows up once approved', async () => {
  const user = await customer('Dorothy')
  assert.equal((await call('POST', '/web/payments', { payee: '2050110044172', amount: '50000' })).status, 401)
  const cookie = await signIn(user)
  for (const amount of ['0', '-5', '1.5', '1e9', '', '12345678901']) assert.equal((await call('POST', '/web/payments', { payee: '2050110044172', amount }, { cookie })).json.error, 'invalid_details')
  assert.equal((await call('POST', '/web/payments', { payee: 'Karim', amount: '10' }, { cookie })).json.error, 'invalid_details')

  for (const [amount, passed] of [['1000', false], ['50000', true]] as const) {
    const asked = (await call('POST', '/web/payments', { payee: '2050110044172', amount }, { cookie })).json as { id: string; token: string }
    assert.deepEqual(proofs.at(-1), { connectionId: `connection-${user.id}`, templateId: 'template-transfer', externalId: asked.id, biometric: { params: { amount: Number(amount) } } })
    assert.deepEqual((await call('GET', '/actions/pending', undefined, user)).json.action.details, { payee: '2050110044172', amount })
    await answer(asked.id, user.memberId, passed ? { biometric: { status: 'passed' } } : {})
    assert.deepEqual((await call('GET', `/web/requests/${asked.id}`, undefined, asked)).json, { state: 'approved', faceChecked: passed })
  }
  const { payments } = (await call('GET', '/web/account', undefined, { cookie })).json
  assert.deepEqual(payments.map((p: { amount: string }) => p.amount).sort(), ['1000', '50000'])
})

test('the pages name the bank from the settings', async () => {
  for (const path of ['/', '/bank', '/staff', '/atm', '/q', '/privacy']) {
    const html = await (await fetch(`${base}${path}`)).text()
    assert.ok(html.includes('Test &#38; Co') && !html.includes('{{') && !html.includes('Jubilee'), path)
  }
})

test('a page is off until its template is set', async () => {
  const page = async (url: string, path: string) => (await fetch(`${url}${path}`)).status
  assert.equal(await page(base, '/bank'), 200)
  assert.equal(await page(base, '/staff'), 200)
  assert.equal(await page(base, '/atm'), 200)
  assert.equal(await page(base, '/shop'), 200)
  assert.equal(await page(base, '/q'), 200)
  // Every link on the home page leads somewhere, except the download, which this test does not configure.
  const home = await (await fetch(`${base}/`)).text()
  const links = [...home.matchAll(/(?:href|src)="(\/[^"]*)"/g)].map(([, link]) => link!).filter((link) => link !== '/app')
  for (const path of ['/bank', '/staff', '/atm', '/shop']) assert.ok(links.includes(path), path)
  for (const link of links) assert.equal(await page(base, link), 200, link)
  // And every page of a scenario leads back.
  for (const path of ['/bank', '/staff', '/atm', '/shop', '/q']) assert.match(await (await fetch(`${base}${path}`)).text(), /<nav class="demos"><a href="\/">/, path)
  assert.equal(await page(base, '/web/common.js'), 200)
  const noTemplates = await start({ ...config, tenant: { ...config.tenant, actions: { transfer: config.tenant.actions.transfer! } } })
  try {
    for (const path of ['/bank', '/staff', '/atm']) assert.equal(await page(noTemplates.url, path), 404)
    assert.equal((await fetch(`${noTemplates.url}/web/sign-in`, { method: 'POST', body: '{}' })).status, 404)
    assert.equal((await fetch(`${noTemplates.url}/staff/session`, { method: 'POST', body: '{}' })).status, 404)
    assert.equal((await fetch(`${noTemplates.url}/atm/withdrawals`, { method: 'POST', body: '{}' })).status, 404)
  } finally {
    noTemplates.server.close()
  }
})

test('the start-up check refuses a template that does not name the customer for a web page', () => {
  const template = (id: string, attributes: string[]) => ({ id, name: id, definition: { groups: [{ attributes }] } })
  const catalogue: Catalogue = {
    definitions: [{ id: 'cred-def-1', credentialDefinitionId: null, schemaId: 's', schemaName: 'customer', schemaVersion: '1.0', tag: 'default', status: 'published' }],
    schemas: [{ id: 's', name: 'customer', version: '1.0', attributes: ['memberId', 'expiresOn'] }],
    templates: [template('template-transfer', ['memberId']), template('template-sign-in', []), template('template-staff', ['memberId']), template('template-cash', ['memberId'])],
  }
  assert.deepEqual(tenantProblems(config.tenant, catalogue), ['the proof template of actions.webSignIn ("template-sign-in") must disclose memberId'])
})

test('cash machine: the customer ID and the amount, no session; the amount decides the face check', async () => {
  const user = await customer('Katherine Johnson')
  const asked = await call('POST', '/atm/withdrawals', { memberId: user.memberId, amount: '10000' })
  assert.equal(asked.status, 200)
  assert.deepEqual(proofs.at(-1), { connectionId: `connection-${user.id}`, templateId: 'template-cash', externalId: asked.json.id, biometric: { params: { amount: 10000 } } })
  const pending = (await call('GET', '/actions/pending', undefined, user)).json.action
  assert.deepEqual({ type: pending.type, details: pending.details }, { type: 'cashWithdrawal', details: { amount: '10000' } })

  // No cash before the phone's answer, and none for another customer's card.
  const mine = { token: asked.json.token as string }
  assert.deepEqual((await call('GET', `/web/requests/${asked.json.id}`, undefined, mine)).json, { state: 'pending' })
  await answer(asked.json.id, user.memberId)
  const { json, setCookie } = await call('GET', `/web/requests/${asked.json.id}`, undefined, mine)
  assert.deepEqual(json, { state: 'approved', faceChecked: false })
  assert.equal(setCookie, null)
  const stolen = (await call('POST', '/atm/withdrawals', { memberId: user.memberId, amount: '500' })).json
  await answer(stolen.id, '00000000')
  assert.equal((await call('GET', `/web/requests/${stolen.id}`, undefined, stolen as { token: string })).json.state, 'failed')

  // The website's account lists the withdrawal, without a payee.
  const payments = (await call('GET', '/web/account', undefined, { cookie: await signIn(user) })).json.payments
  assert.deepEqual(payments.map((p: Record<string, unknown>) => ({ payee: p.payee, amount: p.amount })), [{ payee: undefined, amount: '10000' }])

  for (const amount of ['0', '750', '20500', '-500', '1e3', '', 500, undefined]) {
    assert.equal((await call('POST', '/atm/withdrawals', { memberId: user.memberId, amount })).json.error, 'invalid_details', String(amount))
  }
  assert.equal((await call('POST', '/atm/withdrawals', { memberId: '123', amount: '500' })).json.error, 'unknown_customer')
})

const scan = (code: unknown, user?: { token: string }) => call('POST', '/actions/scan', { code }, user)

test('a QR code: whoever scans it is the customer, once, and the page follows the same request', async () => {
  const user = await customer('Annie Easley')
  const page = (await call('POST', '/web/sign-in', { scan: true })).json as { id: string; token: string; code: string }
  const path = `/web/requests/${page.id}`
  const before = proofs.length
  assert.deepEqual((await call('GET', path, undefined, page)).json, { state: 'pending', scanned: false })
  assert.equal((await call('GET', path)).status, 404)
  assert.equal(proofs.length, before) // Nobody is asked before the scan.

  assert.equal((await scan(page.code)).status, 401)
  assert.equal((await scan('guess', user)).json.error, 'unknown_code')
  assert.equal((await scan(undefined, user)).json.error, 'unknown_code')
  assert.equal((await scan(page.code, await customer('No card', false))).json.error, 'no_card')
  const { action } = (await scan(page.code, user)).json
  assert.deepEqual({ id: action.id, type: action.type, scanned: action.scanned, state: action.state }, { id: page.id, type: 'webSignIn', scanned: true, state: 'pending' })
  assert.deepEqual(proofs.at(-1), { connectionId: `connection-${user.id}`, templateId: 'template-sign-in', externalId: page.id })
  assert.equal((await scan(page.code, await customer('Second phone'))).json.error, 'unknown_code')
  assert.deepEqual((await call('GET', path, undefined, page)).json, { state: 'pending', scanned: true })

  await answer(page.id, user.memberId)
  const done = await call('GET', path, undefined, page)
  assert.equal(done.json.state, 'approved')
  assert.equal((await call('GET', '/web/account', undefined, { cookie: cookieOf(done.setCookie) })).json.name, 'Annie Easley')
})

test('a QR code that was cancelled or ran out does nothing; a scan replaces what waited on that phone', async (t) => {
  const user = await customer('Mary Jackson')
  const withdraw = async () => (await call('POST', '/atm/withdrawals', { scan: true, amount: '10000' })).json as { id: string; token: string; code: string }
  const cancelled = await withdraw()
  assert.equal((await call('POST', `/web/requests/${cancelled.id}/cancel`, {})).status, 404)
  assert.equal((await call('POST', `/web/requests/${cancelled.id}/cancel`, {}, cancelled)).json.state, 'cancelled')
  assert.equal((await scan(cancelled.code, user)).json.error, 'unknown_code')

  const late = await withdraw()
  const now = Date.now()
  t.mock.method(Date, 'now', () => now + 181_000)
  assert.equal((await call('GET', `/web/requests/${late.id}`, undefined, late)).json.state, 'expired')
  assert.equal((await scan(late.code, user)).json.error, 'unknown_code')
  t.mock.restoreAll()

  const typed = (await call('POST', '/web/sign-in', { memberId: user.memberId })).json
  const cash = await withdraw()
  const { action } = (await scan(cash.code, user)).json
  assert.equal(store.action(typed.id)?.state, 'cancelled')
  assert.deepEqual(action.details, { amount: '10000' })
  assert.deepEqual(proofs.at(-1).biometric, { params: { amount: 10000 } })
  await webhook('proof.state_changed', { state: 'abandoned', externalId: cash.id })
  assert.equal((await call('GET', `/web/requests/${cash.id}`, undefined, cash)).json.state, 'declined')
})

test('shop: scanned or with a customer ID, a transfer to the shop, which the amount decides', async () => {
  const user = await customer('Dorothy Vaughan')
  const sale = (await call('POST', '/shop/payments', { scan: true, amount: '1250' })).json as { id: string; token: string; code: string }
  const { action } = (await scan(sale.code, user)).json
  assert.deepEqual({ type: action.type, details: action.details }, { type: 'transfer', details: { payee: '2050770021349', payeeName: 'Demo Store', amount: '1250' } })
  assert.deepEqual(proofs.at(-1), { connectionId: `connection-${user.id}`, templateId: 'template-transfer', externalId: sale.id, biometric: { params: { amount: 1250 } } })
  await answer(sale.id, user.memberId)
  assert.equal((await call('GET', `/web/requests/${sale.id}`, undefined, sale)).json.state, 'approved')

  assert.equal((await call('POST', '/shop/payments', { memberId: user.memberId, amount: '6000' })).status, 200)
  for (const amount of ['0', '-5', '1.5', '', undefined]) assert.equal((await call('POST', '/shop/payments', { scan: true, amount })).json.error, 'invalid_details')
})
