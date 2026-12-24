/** The pretend cash machine: an amount, then the code to scan (or a customer ID), the approval on the phone, the cash. */
import { $, approveByCode, call, NOT_APPROVED, onSubmit, show, showResult, stopCode, waitForPhone } from './common.js'

const AMOUNTS = ['1000', '2000', '5000', '10000', '15000', '20000']
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'Clear', '0', 'Delete']
/** A machine is left for the next customer; so is this page, some time after a result. */
const RESTART_SECONDS = 45

const taka = (digits) => Number(digits).toLocaleString('en-IN')
let restart
let amount

function start() {
  clearTimeout(restart)
  stopCode()
  $('cash').classList.remove('paying')
  $('member-id').value = ''
  $('amount-error').hidden = true
  document.querySelector('#customer .error').hidden = true
  show('amounts')
}

const waiting = () => ({
  title: 'Approve on your phone',
  text: `Withdraw BDT ${taka(amount)} in the bank's app.`,
  note: 'Approve only if your phone shows this same amount.',
})

function finish({ state, faceChecked }) {
  restart = setTimeout(start, RESTART_SECONDS * 1000)
  if (state !== 'approved') return showResult({ good: false, title: 'No cash paid out', text: NOT_APPROVED[state], again: 'Start again', onAgain: start })
  $('cash').classList.add('paying')
  showResult({
    good: true,
    title: 'Take your cash',
    text: faceChecked ? 'Approved on your phone, with a face check.' : 'Approved on your phone.',
    facts: [['Amount', `BDT ${taka(amount)}`]],
    again: 'Finish',
    onAgain: start,
  })
}

async function choose(chosen) {
  amount = chosen
  $('amount-error').hidden = true
  $('scan-title').textContent = `Scan to withdraw BDT ${taka(amount)}`
  $('qr').replaceChildren()
  show('scan')
  try {
    const answer = await approveByCode(() => call('POST', '/atm/withdrawals', { scan: true, amount: chosen }), waiting())
    if (answer) finish(answer)
  } catch (problem) {
    $('amount-error').textContent = problem.message
    $('amount-error').hidden = false
    show('amounts')
  }
}

function press(key) {
  const field = $('member-id')
  if (key === 'Clear') field.value = ''
  else if (key === 'Delete') field.value = field.value.slice(0, -1)
  else if (field.value.length < field.maxLength) field.value += key
}

function button(label, onClick, className = '') {
  const element = document.createElement('button')
  element.type = 'button'
  element.textContent = label
  element.className = className
  element.addEventListener('click', onClick)
  return element
}

$('keys').append(...KEYS.map((key) => button(key, () => press(key), key.length > 1 ? 'word' : '')))
$('tiles').append(...AMOUNTS.map((each) => button(taka(each), () => choose(each))))
$('back').addEventListener('click', start)
$('type-id').addEventListener('click', () => {
  stopCode()
  show('customer')
  $('member-id').focus()
})
onSubmit(document.querySelector('#customer form'), async () => {
  const request = await call('POST', '/atm/withdrawals', { memberId: $('member-id').value, amount })
  finish(await waitForPhone(request, waiting()))
})
start()
