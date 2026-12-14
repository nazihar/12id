/**
 * Deleting a user's account: what the app's "Delete my account" calls (DELETE /me), and what
 * delete-user.ts does for a request that comes by email. App stores require both ways.
 *
 * At 12id: the wallet is revoked (its token stops working) and the connection is erased with every
 * exchange on it. Here: the user's record, their actions and their photo. The app deletes the wallet on
 * the phone itself (the SDK's reset()).
 */
import { type Platform, PlatformError } from './platform.ts'
import type { Store, User } from './store.ts'

export interface AccountDeps {
  platform: Platform
  store: Store
  log: (message: string) => void
}

/**
 * Our own copy always goes. A refusal at 12id does not stop it: the user asked, and whatever 12id still
 * holds is erased by the organisation's retention period (90 days by default). An exchange that is still
 * running refuses the erasure with 409; the log says so, and retention takes it later.
 */
export async function deleteAccount({ platform, store, log }: AccountDeps, user: User): Promise<void> {
  const attempt = async (what: string, call: () => Promise<void>) => {
    try {
      await call()
    } catch (error) {
      // 404: already gone, as wanted.
      if (error instanceof PlatformError && error.status === 404) return
      log(`user ${user.id}: ${what} failed, left to the retention period: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  if (user.walletId) await attempt('wallet revocation', () => platform.revokeWallet(user.walletId!))
  if (user.connectionId) await attempt('connection erasure', () => platform.eraseConnection(user.connectionId!))
  store.deleteUser(user.id)
  log(`user ${user.id}: account deleted`)
}
