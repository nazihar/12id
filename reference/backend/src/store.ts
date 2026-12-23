/**
 * What this backend remembers, in one JSON file. A real backend keeps the same few columns in its own
 * database: per user and installation, the 12id wallet and connection; per action, the proof request.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export interface User {
  id: string
  name: string
  memberId: string
  /** A UUID the app creates once and keeps. A reinstall is a new installation, so a new wallet. */
  installationId: string
  sessionTokenHash: string
  walletId: string | null
  /** Kept because the platform hands a wallet token out once (see wallet() in server.ts). */
  walletToken: string | null
  /** Raised when the platform says the wallet was revoked, to create the next one under a new key. */
  walletGeneration: number
  /** Set by the connection.state_changed webhook; every later offer and proof request goes here. */
  connectionId: string | null
  /**
   * The latest credential.state_changed state: offer-sent … done, or abandoned. Null: no offer was accepted by the platform yet.
   * `awaiting-approval` while the organisation approves the offer in the console; `rejected` when it did not.
   */
  credentialState: string | null
  /** How many offers ended without a card (declined, timed out); part of the next offer's Idempotency-Key. */
  offerAttempt?: number
}

export interface Action {
  id: string
  userId: string
  type: string
  /** Whatever the app or the web page sent (amount, payee); shown back to the app, never sent to 12id. */
  details: Record<string, string>
  /** `cancelled`: the page or the app gave up on it. `expired`: nobody answered in time (requests from a web page only). */
  state: 'pending' | 'approved' | 'declined' | 'failed' | 'cancelled' | 'expired'
  proofId: string | null
  /** What the user's wallet revealed, by template group. */
  disclosed: Record<string, Record<string, string>> | null
  createdAt: string
  /** Set when the request came from a web page and not from the app (web.ts). */
  outside?: OutsideRequest
}

export interface OutsideRequest {
  /** Two digits, shown on the page and on the phone, so that the user can tell their own request from a stranger's. */
  code: string
  /** An approval after this moment counts for nothing. */
  expiresAt: string
  /** Only the page that started the request holds the token that reads its result. */
  tokenHash: string
  /** True once 12id reported a passed face check for this request. */
  faceChecked?: boolean
  /** A website sign-in opens one browser session, once. */
  used?: boolean
}

interface Data {
  users: Record<string, User>
  actions: Record<string, Action>
}

export class Store {
  private readonly file: string
  private data: Data

  constructor(file: string) {
    this.file = file
    try {
      this.data = JSON.parse(readFileSync(file, 'utf8')) as Data
    } catch {
      this.data = { users: {}, actions: {} }
    }
  }

  user(id: string): User | undefined {
    return this.data.users[id]
  }

  findUser(match: (user: User) => boolean): User | undefined {
    return Object.values(this.data.users).find(match)
  }

  findUsers(match: (user: User) => boolean): User[] {
    return Object.values(this.data.users).filter(match)
  }

  saveUser(user: User): User {
    this.data.users[user.id] = user
    this.write()
    return user
  }

  action(id: string): Action | undefined {
    return this.data.actions[id]
  }

  findActions(match: (action: Action) => boolean): Action[] {
    return Object.values(this.data.actions).filter(match)
  }

  saveAction(action: Action): Action {
    this.data.actions[action.id] = action
    this.write()
    return action
  }

  /**
   * The user's photo on file, as base64, or null. An organisation that uses face checks already holds
   * one per customer (from its own onboarding); it is the reference a live face is compared with.
   */
  photo(userId: string): string | null {
    try {
      return readFileSync(this.photoFile(userId)).toString('base64')
    } catch {
      return null
    }
  }

  savePhoto(userId: string, image: Buffer) {
    mkdirSync(dirname(this.photoFile(userId)), { recursive: true })
    writeFileSync(this.photoFile(userId), image, { mode: 0o600 })
  }

  /** Everything kept about a user: the record, their actions and their photo. */
  deleteUser(userId: string) {
    delete this.data.users[userId]
    for (const action of Object.values(this.data.actions)) if (action.userId === userId) delete this.data.actions[action.id]
    this.write()
    rmSync(this.photoFile(userId), { force: true })
  }

  private photoFile(userId: string) {
    return join(dirname(this.file), 'photos', `${userId}.jpg`)
  }

  /** Written to a temporary file and renamed, so a crash never leaves half a file. */
  private write() {
    mkdirSync(dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 })
    renameSync(tmp, this.file)
  }
}
