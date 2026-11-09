/**
 * Organization rename and one owner per organization (implement/34): the portal offers no way to
 * make, change, disable or remove the owner, and Better Auth refuses a direct call too; an operator
 * renames the organization and changes its owner, both people get an email, and the audit has it.
 * Runs after auth.spec (which enrolls the run's operator) against the local platform-api, whose
 * AGENT_API_URL must point at AGENT_STUB_PORT (e2e/env.ts).
 */
import { readFileSync } from 'node:fs'
import { type Server, createServer } from 'node:http'

import { type Browser, type Page, expect, test } from '@playwright/test'
import pg from 'pg'

import { AGENT_STUB_PORT, MAIL_OUTBOX_FILE, PLATFORM_DATABASE_URL, consoleEnv } from './env'
import { linkFromMail, signInWithTotp } from './operator'
import { strongPassword } from './passwords'

test.describe.configure({ mode: 'serial' })

const RESET_LINK = /http:\/\/localhost:3600\/api\/auth\/reset-password\/\S+/g
const INVITE_LINK = /http:\/\/localhost:3600\/invite\/\S+/g
const slugFor = (name: string, tenantId: string) => `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${tenantId.slice(0, 8)}`

/** Stands in for agent-service's tenant rename; records the labels it was sent. */
function agentStub() {
  const renames: Array<{ path: string; label: string }> = []
  const server: Server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk: Buffer) => (body += chunk.toString()))
    request.on('end', () => {
      const match = request.method === 'PATCH' ? /^\/tenants\/([^/]+)$/.exec(request.url ?? '') : null
      if (!match) {
        response.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'not_found', reason: 'stub' }))
        return
      }
      const { label } = JSON.parse(body) as { label: string }
      renames.push({ path: request.url ?? '', label })
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ tenantId: match[1], label }))
    })
  })
  return { renames, start: () => new Promise<void>((resolve) => server.listen(AGENT_STUB_PORT, '127.0.0.1', resolve)), stop: () => new Promise<void>((resolve) => server.close(() => resolve())) }
}

async function query<T extends pg.QueryResultRow>(connectionString: string, sql: string, values: unknown[]) {
  const client = new pg.Client({ connectionString })
  await client.connect()
  try {
    return (await client.query<T>(sql, values)).rows
  } finally {
    await client.end()
  }
}

async function seedReadyTenant(name: string) {
  const [row] = await query<{ id: string; agent_tenant_id: string }>(PLATFORM_DATABASE_URL, "insert into tenants (name, agent_tenant_id, status) values ($1, $2, 'ready') returning id, agent_tenant_id", [name, `e2e-${crypto.randomUUID()}`])
  return row
}

/** The newest mail to `to` whose subject matches. */
async function mailTo(to: string, subject: RegExp) {
  let found: { subject: string; text: string } | undefined
  await expect
    .poll(() => {
      const mails = readFileSync(MAIL_OUTBOX_FILE, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { to: string; subject: string; text: string })
      found = mails.filter((mail) => mail.to === to && subject.test(mail.subject)).at(-1)
      return found
    })
    .toBeTruthy()
  return found as { subject: string; text: string }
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

const nav = (page: Page, name: string) => page.getByRole('navigation', { name: 'Organization sections' }).getByRole('link', { name, exact: true })

test('one owner, changed only by an operator; an operator renames the organization', async ({ browser, page }) => {
  test.setTimeout(300_000)
  const stamp = Date.now()
  const name = `Owner ${stamp}`
  const newName = `Owner renamed ${stamp}`
  const tenant = await seedReadyTenant(name)
  const ownerEmail = `owner-a+${stamp}@12id.test`
  const peopleEmail = `owner-b+${stamp}@12id.test`
  const password = strongPassword()
  const base = `/t/${slugFor(name, tenant.id)}`
  const stub = agentStub()
  await stub.start()

  try {
    await signInWithTotp(page)
    await page.goto(`/ops/tenants/${tenant.id}`)
    await page.getByRole('button', { name: 'Create organization' }).click()
    await page.getByLabel('Owner name').fill('E2E Owner A')
    await page.getByLabel('Owner email').fill(ownerEmail)
    await page.getByRole('dialog').getByRole('button', { name: 'Create organization' }).click()
    await expect(page.getByTestId('organization-owner')).toContainText(ownerEmail)

    const owner = await newPage(browser)
    await owner.goto(await linkFromMail(ownerEmail, RESET_LINK))
    await owner.getByLabel('New password').fill(password)
    await owner.getByLabel('Repeat the password').fill(password)
    await owner.getByRole('button', { name: 'Save password' }).click()
    await owner.getByLabel('Email').fill(ownerEmail)
    await owner.getByLabel('Password').fill(password)
    await owner.getByRole('button', { name: 'Sign in' }).click()
    await enrollEmailCodes(owner, password)
    await owner.getByTestId('organizations').getByText(name).click()

    // A custom role with Manage people: it runs the team, but never the owner.
    await nav(owner, 'Roles').click()
    await owner.getByRole('button', { name: 'New role' }).click()
    const roleDialog = owner.getByRole('dialog')
    await roleDialog.getByLabel('Name').fill('People')
    await roleDialog.getByRole('checkbox', { name: 'Manage people' }).click()
    await roleDialog.getByRole('button', { name: 'Create role' }).click()
    await expect(owner.getByText('Role created.')).toBeVisible()

    // Owner is not offered when inviting.
    await nav(owner, 'Members').click()
    await owner.getByRole('button', { name: 'Invite member' }).click()
    await owner.getByLabel('Email', { exact: true }).fill(peopleEmail)
    const roleField = owner.getByRole('dialog').getByLabel('Role')
    await roleField.fill('Own')
    await expect(owner.getByRole('option', { name: /^Owner/ })).toHaveCount(0)
    await roleField.fill('Peo')
    await owner.getByRole('option', { name: /^People/ }).click()
    await owner.getByRole('button', { name: 'Send invitation' }).click()
    await owner.getByRole('tab', { name: 'Pending invitations' }).click()
    await expect(owner.getByTestId('invitations-table')).toContainText(peopleEmail)

    const people = await newPage(browser)
    await people.goto(await linkFromMail(peopleEmail, INVITE_LINK))
    await people.getByLabel('Your name').fill('E2E People B')
    await people.getByLabel('Password', { exact: true }).fill(password)
    await people.getByLabel('Repeat the password').fill(password)
    await people.getByRole('button', { name: 'Create account and join' }).click()
    await enrollEmailCodes(people, password)
    await people.getByTestId('organizations').getByText(name).click()

    // The people manager sees the owner's row without role change, disable or removal.
    await people.goto(`${base}/members`)
    const ownerRow = people.getByTestId('members-table').getByRole('row').filter({ hasText: ownerEmail })
    await expect(ownerRow.getByRole('button', { name: 'Send password link' })).toBeVisible()
    for (const action of [`Change role of ${ownerEmail}`, 'Disable', 'Remove']) await expect(ownerRow.getByRole('button', { name: action })).toHaveCount(0)

    // A direct Better Auth call cannot make a second owner, even from the owner.
    const [org] = await query<{ id: string }>(consoleEnv.DATABASE_URL, 'select id from organization where platform_tenant_id = $1', [tenant.id])
    const [peopleMember] = await query<{ id: string }>(consoleEnv.DATABASE_URL, 'select m.id from member m join "user" u on u.id = m.user_id where m.organization_id = $1 and u.email = $2', [org.id, peopleEmail])
    const direct = { origin: consoleEnv.BETTER_AUTH_URL }
    const promote = await owner.request.post('/api/auth/organization/update-member-role', { headers: direct, data: { memberId: peopleMember.id, role: 'owner', organizationId: org.id } })
    expect(promote.status()).toBe(403)
    expect(await promote.text()).toContain('Only a 12iD operator')
    const invite = await owner.request.post('/api/auth/organization/invite-member', { headers: direct, data: { email: `owner-c+${stamp}@12id.test`, role: 'owner', organizationId: org.id } })
    expect(invite.status()).toBe(403)

    // The operator renames the organization: platform-api, the agent label and the console organization.
    await page.getByRole('button', { name: 'Rename' }).click()
    await page.getByRole('dialog').getByLabel('Organization name').fill(newName)
    await page.getByRole('dialog').getByRole('button', { name: 'Rename' }).click()
    await expect(page.getByRole('heading', { name: newName })).toBeVisible()
    expect(stub.renames).toContainEqual({ path: `/tenants/${tenant.agent_tenant_id}`, label: newName })
    await owner.goto('/account')
    await expect(owner.getByTestId('organizations')).toContainText(newName)
    await owner.goto(`${base}/members`)
    await expect(owner.getByTestId('members-table')).toBeVisible()

    // The operator makes the people manager owner; the previous owner stays as admin.
    await page.getByRole('button', { name: 'Change owner' }).click()
    const change = page.getByRole('dialog')
    await change.getByLabel("New owner's email").fill(peopleEmail)
    await change.getByRole('button', { name: 'Change owner' }).click()
    await expect(page.getByTestId('organization-owner')).toContainText(peopleEmail)
    await expect(page.getByTestId('organization-owner')).not.toContainText(ownerEmail)
    const members = page.getByTestId('members-table')
    await expect(members.getByRole('row').filter({ hasText: ownerEmail })).toContainText('admin')
    await expect(members.getByRole('row').filter({ hasText: peopleEmail })).toContainText('owner')

    expect((await mailTo(peopleEmail, /You are now the owner/)).text).toContain(newName)
    expect((await mailTo(ownerEmail, /has a new owner/)).text).toContain('as an admin')

    // The previous owner, now admin, no longer manages people; the new owner does.
    await owner.goto(`${base}/members`)
    await expect(owner.getByRole('button', { name: 'Invite member' })).toHaveCount(0)
    await people.goto(`${base}/members`)
    await expect(people.getByTestId('members-table').getByRole('row').filter({ hasText: ownerEmail }).getByRole('button', { name: 'Remove' })).toBeVisible()

    // The audit has the change with both people.
    await expect
      .poll(async () => {
        const rows = await query<{ changes: Record<string, unknown> }>(PLATFORM_DATABASE_URL, "select changes from console_audit where method = 'EVENT' and route = 'account.owner_changed' and tenant_id = $1", [tenant.id])
        return rows[0]?.changes
      })
      .toMatchObject({ owner: peopleEmail, previousOwners: [ownerEmail], previousOwnerNow: 'admin', newAccount: false })
  } finally {
    await stub.stop()
  }
})
