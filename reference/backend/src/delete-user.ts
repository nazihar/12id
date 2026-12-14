/**
 * Deletes one user's account, for a request that came by email (the /delete-account page): the same as
 * the app's "Delete my account" (account.ts). Give the customer ID, or the exact name signed in with.
 *
 * The running backend holds the store in memory and would write the user back, so stop it first:
 *   docker compose stop backend
 *   docker compose run --rm backend node src/delete-user.ts <customer ID or name>
 *   docker compose start backend
 */
import { loadConfig } from './config.ts'
import { deleteAccount } from './account.ts'
import { platformClient } from './platform.ts'
import { Store } from './store.ts'

const who = process.argv.slice(2).join(' ').trim()
if (!who) {
  console.error('usage: node src/delete-user.ts <customer ID or name>')
  process.exit(2)
}

const config = loadConfig()
const store = new Store(config.dataFile)
const matches = store.findUsers((u) => u.memberId === who || u.name === who)

if (matches.length === 0) {
  console.error(`No user with customer ID or name "${who}".`)
  process.exit(1)
}
if (matches.length > 1) {
  // Names are not unique: ask the person for the customer ID (Profile in the app shows it).
  console.error(`${matches.length} users are called "${who}" (customer IDs ${matches.map((u) => u.memberId).join(', ')}): run again with the customer ID.`)
  process.exit(1)
}
const user = matches[0]
await deleteAccount({ platform: platformClient(config.platformApiUrl, config.platformApiKey), store, log: (m) => console.log(m) }, user)
console.log(`Deleted ${user.name} (customer ID ${user.memberId}).`)
