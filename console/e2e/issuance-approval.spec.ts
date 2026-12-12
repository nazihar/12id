/**
 * Approval before issuing (implement/36, MTB row 6.100), in a browser. The owner switches it on for one
 * credential definition; the backend's offers then wait instead of reaching the holder; the overview
 * counts them; a person with "Approve credentials" opens one (values and holder), approves it (the offer
 * goes to agent-service), and rejects the other two at once with a reason. The backend reads each outcome.
 *
 * Local run: the local platform-api on 3510 with AGENT_API_URL=http://127.0.0.1:<AGENT_STUB_PORT> and
 * CATALOGUE_CACHE_MS=0; this spec answers agent-service there (catalogue, connection, offer).
 */
import { type Server, createServer } from 'node:http'

import { type Browser, type Page } from '@playwright/test'
import pg from 'pg'

import { expect, test, watchCsp } from './csp'
import { AGENT_STUB_PORT, PLATFORM_DATABASE_URL, consoleEnv } from './env'
import { linkFromMail, signInWithTotp } from './operator'
import { strongPassword } from './passwords'

const RESET_LINK = /http:\/\/localhost:3600\/api\/auth\/reset-password\/\S+/g
const slugFor = (name: string, tenantId: string) => `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${tenantId.slice(0, 8)}`
const PLATFORM_API_URL = consoleEnv.PLATFORM_API_URL

const catalogue = [
  { id: 'schema-e2e', kind: 'schema', name: 'account-card', version: '1.0', tag: '', status: 'published', qualifiedId: 'q-s', unqualifiedId: 'E2E:2:account-card:1.0', lastError: null, attributes: ['name', 'accountNumber', 'expiresOn'] },
  { id: 'cd-e2e', kind: 'credential_definition', name: 'account-card', version: '1.0', tag: 'default', status: 'published', qualifiedId: 'q-cd', unqualifiedId: 'E2E:3:CL:7:default', lastError: null, schemaObjectId: 'schema-e2e', revocable: false, registries: null },
]

/** Stands in for agent-service: the catalogue, a completed connection, and offers (recorded). */
function agentStub() {
  const offers: Array<{ connectionId: string; values: Record<string, string> }> = []
  const json = (response: import('node:http').ServerResponse, status: number, body: unknown) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  const server: Server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk: Buffer) => (body += chunk.toString()))
    request.on('end', () => {
      const url = new URL(request.url ?? '/', 'http://stub')
      const path = url.pathname
      if (path === '/outbox') return json(response, 200, { rows: [] })
      if (path === '/outbox/ack') return json(response, 200, { acknowledged: 0 })
      if (/^\/tenants\/[^/]+\/catalogue$/.test(path)) return json(response, 200, catalogue)
      if (/^\/tenants\/[^/]+\/catalogue\/page$/.test(path)) {
        const items = catalogue.filter((item) => item.kind === url.searchParams.get('kind'))
        return json(response, 200, { items, total: items.length, page: 1, pageSize: Number(url.searchParams.get('pageSize') ?? 25) })
      }
      const connection = /^\/tenants\/[^/]+\/connections\/([^/]+)$/.exec(path)
      if (connection) return json(response, 200, { id: connection[1], state: 'completed', theirLabel: 'Holder phone', outOfBandId: 'oob-e2e', createdAt: new Date().toISOString() })
      if (request.method === 'POST' && /^\/tenants\/[^/]+\/credentials\/offer$/.test(path)) {
        const offer = JSON.parse(body) as { connectionId: string; values: Record<string, string> }
        offers.push(offer)
        return json(response, 200, { credentialExchangeId: `cx-${crypto.randomUUID()}`, threadId: `th-${crypto.randomUUID()}`, state: 'offer-sent' })
      }
      json(response, 404, { error: 'not_found', reason: 'stub' })
    })
  })
  return { offers, start: () => new Promise<void>((resolve) => server.listen(AGENT_STUB_PORT, '127.0.0.1', resolve)), stop: () => new Promise<void>((resolve) => server.close(() => resolve())) }
}

async function platformDb<T>(run: (client: pg.Client) => Promise<T>) {
  const client = new pg.Client({ connectionString: PLATFORM_DATABASE_URL })
  await client.connect()
  try {
    return await run(client)
  } finally {
    await client.end()
  }
}

async function enrollEmailCodes(page: Page, password: string) {
  await expect(page).toHaveURL(/\/setup-2fa/)
  await page.getByLabel('Confirm your password').fill(password)
  await page.getByRole('button', { name: 'Email me codes instead' }).click()
  await expect(page).toHaveURL(/\/account/)
}

async function newPage(browser: Browser) {
  return (await browser.newContext()).newPage()
}

const confirm = (page: Page, name: string) => page.getByRole('alertdialog').getByRole('button', { name, exact: true }).click()

test('an offer waits for approval: approved one is sent, rejected ones are not, the backend hears each', async ({ browser, page, cspViolations }) => {
  test.setTimeout(300_000)
  const agent = agentStub()
  await agent.start()
  try {
    const stamp = Date.now()
    const name = `Issuance ${stamp}`
    const ownerEmail = `issuance-owner+${stamp}@12id.test`
    const password = strongPassword()
    const tenantId = await platformDb(async (db) => (await db.query<{ id: string }>("insert into tenants (name, agent_tenant_id, status) values ($1, $2, 'ready') returning id", [name, `e2e-${crypto.randomUUID()}`])).rows[0].id)
    // The holder's connection, as the outbox would have recorded it: its label is what the approver sees.
    await platformDb((db) => db.query("insert into connections (tenant_id, record_id, state, their_label) values ($1, 'conn-e2e', 'completed', 'Rahim Uddin')", [tenantId]))
    const base = `/t/${slugFor(name, tenantId)}`

    await signInWithTotp(page)
    await page.goto(`/ops/tenants/${tenantId}`)
    await page.getByRole('button', { name: 'Create organization' }).click()
    await page.getByLabel('Owner name').fill('E2E Owner')
    await page.getByLabel('Owner email').fill(ownerEmail)
    await page.getByRole('dialog').getByRole('button', { name: 'Create organization' }).click()
    await expect(page.getByTestId('members-table')).toContainText(ownerEmail)

    const owner = await newPage(browser)
    watchCsp(owner, cspViolations)
    await owner.goto(await linkFromMail(ownerEmail, RESET_LINK))
    await owner.getByLabel('New password').fill(password)
    await owner.getByLabel('Repeat the password').fill(password)
    await owner.getByRole('button', { name: 'Save password' }).click()
    await owner.getByLabel('Email').fill(ownerEmail)
    await owner.getByLabel('Password').fill(password)
    await owner.getByRole('button', { name: 'Sign in' }).click()
    await enrollEmailCodes(owner, password)

    // The backend's API key.
    await owner.goto(`${base}/api-keys`)
    await owner.getByRole('button', { name: 'Create API key' }).click()
    await owner.getByLabel('New key label').fill('core-banking')
    await owner.getByRole('dialog').getByRole('button', { name: 'Create API key' }).click()
    const apiKey = ((await owner.getByTestId('secret-value').textContent()) ?? '').trim()
    expect(apiKey).toMatch(/^12id_sk_/)
    const backend = (method: string, path: string, body?: object) =>
      fetch(`${PLATFORM_API_URL}${path}`, { method, headers: { authorization: `Bearer ${apiKey}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
    const offer = (externalId: string) => backend('POST', '/v1/credentials/offer', { connectionId: 'conn-e2e', credentialDefinitionId: 'E2E:3:CL:7:default', attributes: { name: 'Rahim Uddin', accountNumber: externalId, expiresOn: '20991231' }, externalId })

    // Off by default: an offer is sent at once, as before.
    const direct = await offer('acct-0')
    expect(direct.status).toBe(202)
    expect(((await direct.json()) as { status?: string }).status).not.toBe('awaiting-approval')
    expect(agent.offers).toHaveLength(1)

    // The owner switches approval on for the definition.
    await owner.goto(`${base}/catalogue?tab=definitions`)
    const definition = owner.getByTestId('definitions-table').getByRole('row').filter({ hasText: 'account-card' })
    await expect(definition).toContainText('sent at once')
    await definition.getByRole('button', { name: 'Approve each credential before it is sent' }).click()
    await confirm(owner, 'Approve each credential')
    await expect(definition.getByTestId('issuance-approval-on')).toBeVisible()

    // Three offers now wait; nothing more reaches agent-service.
    const held: string[] = []
    for (const externalId of ['acct-1', 'acct-2', 'acct-3']) {
      const res = await offer(externalId)
      expect(res.status).toBe(202)
      const answer = (await res.json()) as { status: string; issuanceRequest: { id: string; status: string } }
      expect(answer.status).toBe('awaiting-approval')
      held.push(answer.issuanceRequest.id)
    }
    expect(agent.offers).toHaveLength(1)

    // The overview counts them and links to the tab.
    await owner.goto(base)
    const waiting = owner.getByTestId('attention-pending-issuance')
    await expect(waiting).toContainText('Credentials waiting for approval')
    await expect(waiting).toContainText('3')
    await waiting.getByRole('link').click()
    await expect(owner).toHaveURL(/approvals\?tab=credentials/)
    const table = owner.getByTestId('issuance-requests')
    for (const externalId of ['acct-1', 'acct-2', 'acct-3']) await expect(table).toContainText(externalId)
    await expect(table).toContainText('API key "core-banking"')
    await expect(table).not.toContainText('Rahim Uddin')

    // Opening one shows the values and the holder; approving sends it.
    await table.getByRole('row').filter({ hasText: 'acct-1' }).getByRole('button', { name: 'Open' }).click()
    const dialog = owner.getByRole('dialog')
    await expect(dialog.getByTestId('issuance-attributes')).toContainText('acct-1')
    await expect(dialog).toContainText('Rahim Uddin')
    await dialog.getByRole('button', { name: 'Approve and send' }).click()
    await confirm(owner, 'Approve and send')
    await expect(owner.getByText('Approved and sent: 1 credential.')).toBeVisible()
    expect(agent.offers).toHaveLength(2)
    expect(agent.offers[1].values.accountNumber).toBe('acct-1')

    // The other two, rejected at once with a reason.
    await expect(table.getByRole('row').filter({ hasText: 'acct-1' })).toHaveCount(0)
    await table.getByRole('checkbox', { name: 'Select all on this page' }).click()
    await expect(owner.getByTestId('issuance-bulk')).toContainText('2 credentials selected')
    await owner.getByRole('button', { name: 'Reject selected' }).click()
    await owner.getByRole('alertdialog').getByLabel('Reason (required)').fill('account not yet opened')
    await confirm(owner, 'Reject')
    await expect(owner.getByText('Rejected: 2 credentials.')).toBeVisible()
    await expect(table).toContainText('No credential waits for approval.')
    expect(agent.offers).toHaveLength(2)

    // The history keeps the outcome, without the values.
    await owner.getByTestId('issuance-status').click()
    await owner.getByRole('menuitemradio', { name: 'Rejected' }).click()
    await expect(table).toContainText('account not yet opened')

    // The backend reads each outcome.
    const outcome = async (id: string) => ((await (await backend('GET', `/v1/issuance-requests/${id}`)).json()) as { status: string; credentialId: string | null; reason: string | null })
    expect(await outcome(held[0])).toMatchObject({ status: 'approved' })
    expect((await outcome(held[0])).credentialId).toMatch(/^cx-/)
    expect(await outcome(held[1])).toMatchObject({ status: 'rejected', reason: 'account not yet opened', credentialId: null })
  } finally {
    await agent.stop()
  }
})
