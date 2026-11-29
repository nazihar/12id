/**
 * Prism face verification in the console, against staging (implement/30 P2). Runs only with
 * STAGING_PRISM_TENANT set: the name of a tenant whose provider is already Prism and tested
 * (infra/smoke/biometric-setup.sh <tenant> prism @config.json), plus the accounts of staging-portal.spec.ts.
 *
 * The operator gives the tenant an organization with the owner account when it has none. The owner then
 * sees the provider with the secret masked and no AWS setup, the recommended thresholds on the policy
 * form, and edits an option without retyping the secret: the connection stays tested. The option is put
 * back. Nothing is saved on the policy form.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'

import type { Page } from '@playwright/test'
import { generateSync } from 'otplib'

import { expect, test, watchCsp } from './csp'
import { submitSignIn } from './staging-signin'

const url = process.env.STAGING_URL ?? 'https://12id.naziharitsolution.com'
const operatorEmail = process.env.STAGING_EMAIL ?? ''
const operatorPassword = process.env.STAGING_PASSWORD ?? ''
const ownerEmail = (process.env.STAGING_OWNER_EMAIL ?? '').toLowerCase()
const ownerPassword = process.env.STAGING_OWNER_PASSWORD ?? ''
const tenantName = process.env.STAGING_PRISM_TENANT ?? ''
const OPERATOR_SECRET_FILE = '.staging/totp-secret.txt'
const OWNER_SECRET_FILE = '.staging/owner-totp-secret.txt'

test.use({ baseURL: url })
test.skip(!tenantName || !operatorEmail || !operatorPassword || !ownerEmail || !ownerPassword, 'STAGING_PRISM_TENANT and the staging-portal accounts are required')

async function signIn(page: Page, email: string, password: string, secretFile: string) {
  await page.goto('/login')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await submitSignIn(page)
  await expect(page).toHaveURL(/\/(setup-2fa|verify-2fa)/)
  if (page.url().includes('/setup-2fa')) {
    await page.getByLabel('Confirm your password').fill(password)
    await page.getByRole('button', { name: 'Use an authenticator app' }).click()
    const secret = ((await page.getByTestId('totp-secret').textContent()) ?? '').trim()
    writeFileSync(secretFile, secret)
    await page.getByTestId('otp-code').fill(generateSync({ secret }))
    await page.getByRole('button', { name: 'Turn on two-factor authentication' }).click()
  } else {
    expect(existsSync(secretFile), `${secretFile} is needed for an enrolled account`).toBe(true)
    await page.getByTestId('otp-code').fill(generateSync({ secret: readFileSync(secretFile, 'utf8').trim() }))
    await page.getByRole('button', { name: 'Verify' }).click()
  }
}

test('staging: Prism provider, masked secret, recommended thresholds, edit without the secret', async ({ browser, page, cspViolations }) => {
  test.setTimeout(300_000)
  mkdirSync('.staging', { recursive: true })

  // Operator: the tenant's organization, and its read-only biometrics page.
  await signIn(page, operatorEmail, operatorPassword, OPERATOR_SECRET_FILE)
  await expect(page).toHaveURL(/\/ops/)
  await page.goto('/ops/tenants')
  await page.getByTestId('tenants-table').getByRole('link', { name: tenantName, exact: true }).click()
  const tenantUrl = page.url()
  const createOrganization = page.getByRole('button', { name: 'Create organization' })
  const members = page.getByTestId('members-table')
  await expect(createOrganization.or(members)).toBeVisible()
  if (await createOrganization.isVisible()) {
    await createOrganization.click()
    await page.getByLabel('Owner name').fill('Staging Owner')
    await page.getByLabel('Owner email').fill(ownerEmail)
    await page.getByRole('dialog').getByRole('button', { name: 'Create organization' }).click()
  }
  await expect(members).toContainText(ownerEmail)
  await page.goto(`${tenantUrl.replace(/\/$/, '')}/biometrics`)
  const providerLine = page.locator('p', { hasText: 'clientSecret=' })
  await expect(providerLine).toContainText('Provider prism')
  await expect(providerLine).toContainText(/clientSecret=••••[0-9a-f]{4}/)
  await expect(page.getByText('Minimum match 70, minimum liveness 75', { exact: false })).toBeVisible()

  // Owner: the portal's Biometrics page.
  const ownerContext = await browser.newContext({ baseURL: url })
  watchCsp(ownerContext, cspViolations)
  const owner = await ownerContext.newPage()
  await signIn(owner, ownerEmail, ownerPassword, OWNER_SECRET_FILE)
  await expect(owner).toHaveURL(/\/account/)
  await owner.getByTestId('organizations').getByText(tenantName, { exact: true }).click()
  await expect(owner).toHaveURL(/\/t\/[^/]+$/)
  await owner.getByRole('navigation', { name: 'Organization sections' }).getByRole('link', { name: 'Biometrics', exact: true }).click()
  await expect(owner).toHaveURL(/\/biometrics/)

  // The provider card: Prism, tested, the secret's last four only, no AWS setup.
  // The name is also in the recommended-thresholds line; the card's is the first.
  await expect(owner.getByText('Prism face verification').first()).toBeVisible({ timeout: 20_000 })
  await expect(owner.getByText(/^••••[0-9a-f]{4}$/)).toBeVisible()
  await expect(owner.getByText('English', { exact: true })).toBeVisible()
  await expect(owner.getByTestId('aws-setup')).toHaveCount(0)

  // The policy form: Prism's recommended values, offered again once a value differs.
  const recommended = owner.getByTestId('recommended-thresholds')
  await expect(recommended).toContainText('face match 70, liveness 75')
  const useRecommended = recommended.getByRole('button', { name: 'Use the recommended values' })
  await expect(useRecommended).toHaveCount(0)
  const minMatch = owner.getByLabel('Minimum face match (0–100)')
  await minMatch.fill('80')
  await expect(useRecommended).toBeVisible()
  await useRecommended.click()
  await expect(minMatch).toHaveValue('70')
  await expect(useRecommended).toHaveCount(0)

  // Edit an option without the secret: the secret is a password input, empty; the test status stays.
  const editLanguage = async (to: string) => {
    await owner.getByRole('button', { name: 'Change', exact: true }).click()
    const dialog = owner.getByRole('dialog')
    const secret = dialog.getByLabel('Client secret')
    await expect(secret).toHaveAttribute('type', 'password')
    await expect(secret).toHaveValue('')
    await expect(dialog).toContainText('Leave empty to keep the current secret.')
    await expect(dialog.getByLabel('Prism server URL')).toHaveValue('https://ekyc-rust.feedquix.com')
    const language = dialog.getByLabel('Language on the phone')
    await language.click()
    await owner.getByRole('option', { name: to }).click()
    await dialog.getByRole('button', { name: 'Save provider' }).click()
    await expect(owner.getByText('Provider saved. Face checks use the new options.')).toBeVisible()
    await expect(owner.getByText(to, { exact: true })).toBeVisible()
  }
  await editLanguage('Bangla')
  await editLanguage('English')
  // Still tested: the stored secret was kept.
  await owner.getByRole('button', { name: 'Test connection' }).click()
  await expect(owner.getByText('Connection test passed.')).toBeVisible()
})
