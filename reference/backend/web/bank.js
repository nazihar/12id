/** The bank's website: sign in with the phone, see the account, start a payment that the phone approves. */
import { $, approveByCode, call, NOT_APPROVED, onSubmit, show, showResult, stopCode, waitForPhone } from './common.js'

/** The demo's fixed figures, the same as in the app (Jubilee.kt). */
const PAYEES = [['Karim Ahmed', '2050110044172'], ['Nasrin Sultana', '2050110088236'], ['Tanvir Islam', '2050110031509'], ['Ayesha Rahman', '2050110067024']]
const TRANSACTIONS = [['Karim Ahmed', 'Transfer', '− 5,000'], ['Salary', 'Received', '+ 85,000'], ['Electricity bill', 'Bill payment', '− 2,340']]

const taka = (digits) => Number(digits).toLocaleString('en-IN')
const nameOf = (account) => PAYEES.find(([, number]) => number === account)?.[0] ?? account

function transaction([title, sub, amount]) {
  const row = document.createElement('div')
  row.className = 'row'
  const what = document.createElement('div')
  const [name, detail, sum] = [document.createElement('span'), document.createElement('span'), document.createElement('b')]
  name.textContent = title
  detail.textContent = sub
  detail.className = 'muted'
  sum.textContent = amount
  what.append(name, detail)
  row.append(what, sum)
  return row
}

async function openAccount() {
  let account
  try {
    account = await call('GET', '/web/account')
  } catch (problem) {
    if (problem.status !== 401) throw problem
    $('sign-out').hidden = true
    return signIn()
  }
  $('hello').textContent = `Assalamu Alaikum, ${account.name}`
  $('account-number').textContent = `Savings account •••• ${account.memberId.slice(-4)}`
  $('transactions').replaceChildren(...[...account.payments.map((p) => [p.payeeName ?? (p.payee ? nameOf(p.payee) : 'Cash machine'), `${p.payeeName ? 'Shop' : p.payee ? 'Transfer' : 'Withdrawal'} · approved on your phone`, `− ${taka(p.amount)}`]), ...TRANSACTIONS].map(transaction))
  $('sign-out').hidden = false
  show('account')
}

const WAITING = { title: 'Approve on your phone', text: "Open the bank's app. It asks whether you are signing in." }

function signedIn({ state }) {
  if (state === 'approved') return openAccount()
  showResult({ good: false, title: 'Not signed in', text: NOT_APPROVED[state], again: 'Try again', onAgain: signIn })
}

/** The code is there at once; the customer ID beside it takes over when it is sent. */
async function signIn() {
  show('sign-in')
  const error = document.querySelector('#sign-in .error')
  try {
    const answer = await approveByCode(() => call('POST', '/web/sign-in', { scan: true }), WAITING)
    if (answer) await signedIn(answer)
  } catch (problem) {
    error.textContent = problem.message
    error.hidden = false
  }
}

onSubmit(document.querySelector('#sign-in form'), async () => {
  const request = await call('POST', '/web/sign-in', { memberId: $('member-id').value })
  stopCode()
  await signedIn(await waitForPhone(request, WAITING))
})

onSubmit($('payment'), async () => {
  const [payee, amount] = [$('payee').value, $('amount').value.replace(/[\s,]/g, '')]
  let request
  try {
    request = await call('POST', '/web/payments', { payee, amount })
  } catch (problem) {
    if (problem.status === 401) return openAccount()
    throw problem
  }
  const facts = [['Amount', `BDT ${taka(amount)}`], ['To', nameOf(payee)], ['Account', payee.replace(/(\d{4})(?=\d)/g, '$1 ')]]
  const { state, faceChecked } = await waitForPhone(request, {
    title: 'Approve the payment on your phone',
    text: `BDT ${taka(amount)} to ${nameOf(payee)}`,
    note: 'Approve only if your phone shows this same amount and name.',
  })
  if (state === 'approved') {
    return showResult({ good: true, title: 'Payment approved', text: faceChecked ? 'Approved on your phone, with a face check.' : 'Approved on your phone.', facts, again: 'Back to my account', onAgain: openAccount })
  }
  showResult({ good: false, title: 'Payment not approved', text: `${NOT_APPROVED[state]} No money was sent.`, facts, again: 'Back to my account', onAgain: openAccount })
})

$('amount').addEventListener('input', () => {
  const digits = $('amount').value.replace(/\D/g, '').slice(0, 9)
  $('amount').value = digits && taka(digits)
})
$('sign-out').addEventListener('click', async () => {
  await call('POST', '/web/sign-out').catch(() => {})
  location.reload()
})
$('payee').replaceChildren(...PAYEES.map(([name, account]) => new Option(name, account)))
openAccount().catch(() => show('sign-in'))
