/**
 * Requests that start outside the app: the bank's website (/bank), the staff page (/staff), a pretend cash
 * machine (/atm) and a pretend shop (/shop). The page asks, the customer's phone answers with the card, and the
 * page follows the result. The home page (/) lists every scenario, so that one link is enough to give a demo:
 *
 *   page POST /web/sign-in           "approve on your phone"; once approved, a browser session
 *   page POST /web/payments          a payment from the signed-in website
 *   page POST /staff/checks          staff ask a customer to confirm who they are
 *   page POST /atm/withdrawals       an amount, chosen at the machine: no bank card, no PIN
 *   page POST /shop/payments         an amount, typed at the shop's checkout
 *   page GET  /web/requests/:id      the result, for the page that asked (its token) and nobody else
 *   page POST /web/requests/:id/cancel
 *   app  GET  /actions/pending       what the phone should ask its user now (server.ts)
 *   app  POST /actions/scan          the QR code its user scanned
 *
 * Sign-in, the cash machine and the shop find the customer in one of two ways. With `scan: true` the page gets a
 * code to show as a QR code, and whoever scans it with the signed-in app is the customer: only then is 12id asked
 * for the proof. With a `memberId`, typed on the page, the request goes to that customer's phone at once.
 *
 * The proof request itself is the same as for an action the app starts. What is added here is what a request
 * from somewhere else needs: a time limit, one open request per customer, and a result that only the page that
 * asked can read. Anyone can type another customer's ID, and anyone can send a picture of a QR code, so the
 * phone says where the request comes from and for how much, and its user declines what they did not start.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'

import type { Config } from './config.ts'
import { HttpError, sameSecret, sha256 } from './http.ts'
import type { Action, OutsideRequest, Store, User } from './store.ts'
import { escape } from './pages.ts'
import { isLate } from './webhooks.ts'

/**
 * Opens the staff page. Not a secret: the page shows it (web/staff.html), so that anyone can present the demo.
 * A bank's staff sign in as themselves instead.
 */
export const DEMO_STAFF_ID = 'STAFF-1001'

/** Actions that only a web page can start; the app is refused (server.ts). */
export const WEB_ONLY = ['webSignIn', 'staffCheck', 'cashWithdrawal']

/** What the machine pays out: whole 500-taka notes, up to its limit for one withdrawal. */
const ATM_NOTE = 500
const ATM_LIMIT = 20_000

/** The pretend shop's account. The amount decides the face check, as for any transfer. */
const SHOP = { payee: '2050770021349', payeeName: 'Demo Store' }

const REQUEST_SECONDS = 180
/** Codes that wait for a phone, at most: a page that asks for more without end cannot fill the memory. */
const MAX_CODES = 1_000
const BANK_SESSION_SECONDS = 15 * 60
const STAFF_SESSION_SECONDS = 8 * 60 * 60

const file = (name: string, type: string) => ({ type, body: readFileSync(new URL(`../web/${name}`, import.meta.url)) })
const FILES: Record<string, { type: string; body: Buffer }> = {
  '/': file('home.html', 'text/html; charset=utf-8'),
  '/bank': file('bank.html', 'text/html; charset=utf-8'),
  '/staff': file('staff.html', 'text/html; charset=utf-8'),
  '/atm': file('atm.html', 'text/html; charset=utf-8'),
  '/shop': file('shop.html', 'text/html; charset=utf-8'),
  '/q': file('q.html', 'text/html; charset=utf-8'),
  '/web/style.css': file('style.css', 'text/css; charset=utf-8'),
  '/web/common.js': file('common.js', 'text/javascript; charset=utf-8'),
  '/web/home.css': file('home.css', 'text/css; charset=utf-8'),
  '/web/home.js': file('home.js', 'text/javascript; charset=utf-8'),
  '/web/logo-12id.webp': file('logo-12id.webp', 'image/webp'),
  '/web/bank.js': file('bank.js', 'text/javascript; charset=utf-8'),
  '/web/staff.js': file('staff.js', 'text/javascript; charset=utf-8'),
  '/web/atm.css': file('atm.css', 'text/css; charset=utf-8'),
  '/web/atm.js': file('atm.js', 'text/javascript; charset=utf-8'),
  '/web/shop.js': file('shop.js', 'text/javascript; charset=utf-8'),
  '/web/qr.js': file('qr.js', 'text/javascript; charset=utf-8'),
  '/web/jakarta-regular.woff2': file('jakarta-regular.woff2', 'font/woff2'),
  '/web/jakarta-semibold.woff2': file('jakarta-semibold.woff2', 'font/woff2'),
  '/web/jakarta-bold.woff2': file('jakarta-bold.woff2', 'font/woff2'),
}

export interface WebDeps {
  config: Config
  store: Store
  /** Sends the proof request to the customer's phone (server.ts). */
  begin: (user: User, type: string, details: Record<string, string>, outside: OutsideRequest, id?: string) => Promise<Action>
  readJson: (request: IncomingMessage) => Promise<Record<string, unknown>>
}

/** The action as it stands now: a request from a page that ran out of time is over, whoever looks first. */
export function settled(store: Store, action: Action): Action {
  return action.state === 'pending' && isLate(action) ? store.saveAction({ ...action, state: 'expired' }) : action
}

/** The request from a page that this customer's phone should show now. */
export function openRequest(store: Store, user: User): Action | undefined {
  return store.findActions((a) => a.userId === user.id && a.outside !== undefined && a.state === 'pending').find((a) => settled(store, a).state === 'pending')
}

/** What a page's QR code asks for, until a phone scans it. In memory: a restart ends the codes on screen. */
interface Code {
  id: string
  type: string
  details: Record<string, string>
  codeHash: string
  tokenHash: string
  until: number
}

/** Browser sessions, in memory: a restart signs browsers out, which is fine for a session of minutes. */
class Sessions {
  private readonly open = new Map<string, { subject: string; until: number }>()
  private readonly cookie: string
  private readonly seconds: number
  constructor(cookie: string, seconds: number) {
    this.cookie = cookie
    this.seconds = seconds
  }

  private set(response: ServerResponse, value: string, seconds: number) {
    // SameSite=Strict: another site cannot make this browser act here with its session.
    response.setHeader('set-cookie', `${this.cookie}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Strict`)
  }

  private key(request: IncomingMessage) {
    const value = (request.headers.cookie ?? '').split(/;\s*/).find((c) => c.startsWith(`${this.cookie}=`))
    return sha256(value?.slice(this.cookie.length + 1) ?? '')
  }

  start(response: ServerResponse, subject: string) {
    for (const [key, session] of this.open) if (session.until <= Date.now()) this.open.delete(key)
    const token = randomBytes(32).toString('base64url')
    this.open.set(sha256(token), { subject, until: Date.now() + this.seconds * 1_000 })
    this.set(response, token, this.seconds)
  }

  subject(request: IncomingMessage): string | null {
    const session = this.open.get(this.key(request))
    return session && session.until > Date.now() ? session.subject : null
  }

  end(request: IncomingMessage, response: ServerResponse) {
    this.open.delete(this.key(request))
    this.set(response, '', 0)
  }
}

/** Answers the pages' routes; undefined when the path is not one of them, null when it has already answered. */
export function createWeb({ config, store, begin, readJson }: WebDeps) {
  const { tenant } = config
  const bank = new Sessions('bank_session', BANK_SESSION_SECONDS)
  const staff = new Sessions('staff_session', STAFF_SESSION_SECONDS)
  const bankOn = Object.hasOwn(tenant.actions, 'webSignIn')
  const staffOn = Object.hasOwn(tenant.actions, 'staffCheck')
  const atmOn = Object.hasOwn(tenant.actions, 'cashWithdrawal')
  const shopOn = Object.hasOwn(tenant.actions, 'transfer')
  const codes = new Map<string, Code>()
  // The pages name the bank as `{{bank}}`.
  const pages = new Map(Object.entries(FILES).filter(([, f]) => f.type.startsWith('text/html')).map(([path, f]) => [path, f.body.toString('utf8').replaceAll('{{bank}}', () => escape(config.bankName))]))

  /**
   * A real bank answers the same for an unknown customer, so that nobody can try out numbers. Here a
   * mistyped number should not cost a demo three minutes of waiting.
   */
  function customer(body: Record<string, unknown>): User {
    const memberId = typeof body.memberId === 'string' ? body.memberId.replace(/\s/g, '') : ''
    const user = memberId ? store.findUser((u) => u.memberId === memberId) : undefined
    if (!user) throw new HttpError(404, 'unknown_customer')
    return withCard(user)
  }

  function withCard(user: User): User {
    if (user.credentialState !== 'done' && user.credentialState !== 'credential-issued') throw new HttpError(409, 'no_card')
    return user
  }

  /**
   * The user is approving something they started in the app. The wallet shows a request's template name, not
   * its amount, so two at once could be mistaken for each other. An app that was closed halfway never
   * answers, hence the limit.
   */
  const busyInApp = (user: User) => store.findActions((a) => a.userId === user.id && !a.outside && a.state === 'pending').some((a) => Date.now() - Date.parse(a.createdAt) < 600_000)

  async function ask(user: User, type: string, details: Record<string, string>) {
    // A second request would replace the first on the phone, and a stranger could flood it.
    if (openRequest(store, user) || busyInApp(user)) throw new HttpError(409, 'request_open')
    const token = randomBytes(32).toString('base64url')
    const action = await begin(user, type, details, { expiresAt: inTime(), tokenHash: sha256(token) })
    return { id: action.id, token, seconds: REQUEST_SECONDS }
  }

  const inTime = () => new Date(Date.now() + REQUEST_SECONDS * 1_000).toISOString()

  /** The page's way to the customer: a code to scan, or the customer ID typed on the page. */
  const start = (body: Record<string, unknown>, type: string, details: Record<string, string>) => (body.scan === true ? newCode(type, details) : ask(customer(body), type, details))

  function newCode(type: string, details: Record<string, string>) {
    for (const code of codes.values()) if (code.until <= Date.now()) codes.delete(code.id)
    if (codes.size >= MAX_CODES) throw new HttpError(503, 'busy')
    const [id, token, code] = [randomUUID(), randomBytes(32).toString('base64url'), randomBytes(16).toString('base64url')]
    codes.set(id, { id, type, details, codeHash: sha256(code), tokenHash: sha256(token), until: Date.now() + REQUEST_SECONDS * 1_000 })
    return { id, token, code, seconds: REQUEST_SECONDS }
  }

  /**
   * The app scanned a page's code: its user is the customer. The code works once, and the request keeps the
   * code's id, so that the page goes on following the same one.
   */
  async function scan(user: User, body: Record<string, unknown>): Promise<Action> {
    const hash = sha256(typeof body.code === 'string' ? body.code : '')
    const code = [...codes.values()].find((c) => c.codeHash === hash && c.until > Date.now())
    if (!code) throw new HttpError(404, 'unknown_code')
    withCard(user)
    codes.delete(code.id)
    // The phone answers one request at a time, and the user has just asked for this one.
    const open = openRequest(store, user)
    if (open) store.saveAction({ ...open, state: 'cancelled' })
    return begin(user, code.type, code.details, { expiresAt: inTime(), tokenHash: code.tokenHash, scanned: true }, code.id)
  }

  /** A code that no phone has scanned yet, for the page that shows it. */
  function ownCode(request: IncomingMessage, id: string): Code | undefined {
    const code = codes.get(id)
    return code && sameSecret(sha256(bearer(request)), code.tokenHash) ? code : undefined
  }

  const bearer = (request: IncomingMessage) => /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1] ?? ''

  /** The request, for the page that started it: anyone else learns nothing, not even that it exists. */
  function owned(request: IncomingMessage, id: string): Action & { outside: OutsideRequest } {
    const action = store.action(id)
    if (!action?.outside || !sameSecret(sha256(bearer(request)), action.outside.tokenHash)) throw new HttpError(404, 'not_found')
    return settled(store, action) as Action & { outside: OutsideRequest }
  }

  function result(request: IncomingMessage, response: ServerResponse, id: string) {
    const code = ownCode(request, id)
    if (code) return { state: code.until > Date.now() ? 'pending' : 'expired', scanned: false }
    const action = owned(request, id)
    const user = store.user(action.userId)
    if (action.state !== 'approved' || !user) return { state: action.state, ...(action.outside.scanned ? { scanned: true } : {}) }
    if (action.type === 'webSignIn') {
      if (action.outside.used) throw new HttpError(404, 'not_found')
      store.saveAction({ ...action, outside: { ...action.outside, used: true } })
      bank.start(response, user.id)
      return { state: action.state }
    }
    if (action.type === 'staffCheck') {
      // Only now does staff see who it is, and only while still signed in.
      if (!staff.subject(request)) throw new HttpError(401, 'not_signed_in')
      return { state: action.state, customer: { name: user.name, memberId: user.memberId }, faceChecked: action.outside.faceChecked === true }
    }
    return { state: action.state, faceChecked: action.outside.faceChecked === true }
  }

  function account(request: IncomingMessage): User {
    const user = store.user(bank.subject(request) ?? '')
    if (!user) throw new HttpError(401, 'not_signed_in')
    return user
  }

  function amountOf(body: Record<string, unknown>): string {
    const amount = typeof body.amount === 'string' ? body.amount : ''
    if (!/^[1-9]\d{0,8}$/.test(amount)) throw new HttpError(400, 'invalid_details')
    return amount
  }

  function payment(body: Record<string, unknown>): Record<string, string> {
    const payee = typeof body.payee === 'string' ? body.payee.replace(/\s/g, '') : ''
    if (!/^\d{6,20}$/.test(payee)) throw new HttpError(400, 'invalid_details')
    return { payee, amount: amountOf(body) }
  }

  const route = async (request: IncomingMessage, response: ServerResponse, pathname: string): Promise<unknown> => {
    const is = (method: string, path: string) => request.method === method && pathname === path

    if (request.method === 'GET' && Object.hasOwn(FILES, pathname)) {
      if ((pathname === '/bank' && !bankOn) || (pathname === '/staff' && !staffOn) || (pathname === '/atm' && !atmOn) || (pathname === '/shop' && !shopOn)) throw new HttpError(404, 'not_found')
      const { type, body } = FILES[pathname]!
      response
        .writeHead(200, {
          'content-type': type,
          'cache-control': type === 'font/woff2' ? 'public, max-age=86400' : 'no-cache',
          // Only this page's own files run, and no other site can show the page inside its own.
          'content-security-policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        })
        .end(pages.get(pathname) ?? body)
      return null
    }

    const [, id, cancel] = /^\/web\/requests\/([0-9a-f-]{36})(\/cancel)?$/.exec(pathname) ?? []
    if (id && !cancel && request.method === 'GET') return result(request, response, id)
    if (id && cancel && request.method === 'POST') {
      if (ownCode(request, id)) {
        codes.delete(id)
        return { state: 'cancelled' }
      }
      const action = owned(request, id)
      if (action.state === 'pending') store.saveAction({ ...action, state: 'cancelled' })
      return { state: store.action(id)!.state }
    }

    if (bankOn) {
      if (is('POST', '/web/sign-in')) return start(await readJson(request), 'webSignIn', {})
      if (is('GET', '/web/account')) {
        const user = account(request)
        const payments = store
          .findActions((a) => a.userId === user.id && (a.type === 'transfer' || a.type === 'cashWithdrawal') && a.state === 'approved')
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .slice(0, 3)
        return { name: user.name, memberId: user.memberId, payments: payments.map((a) => ({ ...a.details, at: a.createdAt })) }
      }
      if (is('POST', '/web/payments')) return ask(account(request), 'transfer', payment(await readJson(request)))
      if (is('POST', '/web/sign-out')) {
        bank.end(request, response)
        return { signedOut: true }
      }
    }

    if (staffOn) {
      if (is('POST', '/staff/session')) {
        const { staffId } = await readJson(request)
        if (typeof staffId !== 'string' || staffId.trim().toUpperCase() !== DEMO_STAFF_ID) throw new HttpError(401, 'wrong_staff_id')
        staff.start(response, 'staff')
        return { signedIn: true }
      }
      if (is('GET', '/staff/session')) return { signedIn: staff.subject(request) !== null }
      if (is('POST', '/staff/sign-out')) {
        staff.end(request, response)
        return { signedOut: true }
      }
      if (is('POST', '/staff/checks')) {
        if (!staff.subject(request)) throw new HttpError(401, 'not_signed_in')
        const body = await readJson(request)
        // 1 or 0 for the rule in the console ("require a face check when faceCheck ≥ 1"): 12id decides, not this page.
        return ask(customer(body), 'staffCheck', { faceCheck: body.faceCheck === true ? '1' : '0' })
      }
    }

    if (atmOn && is('POST', '/atm/withdrawals')) {
      const body = await readJson(request)
      const amount = amountOf(body)
      if (Number(amount) > ATM_LIMIT || Number(amount) % ATM_NOTE !== 0) throw new HttpError(400, 'invalid_details')
      return start(body, 'cashWithdrawal', { amount })
    }

    if (shopOn && is('POST', '/shop/payments')) {
      const body = await readJson(request)
      return start(body, 'transfer', { ...SHOP, amount: amountOf(body) })
    }
    return undefined
  }

  return { route, scan }
}
