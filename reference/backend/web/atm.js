/** The pretend cash machine: a customer ID and an amount here, the approval on the phone, then the cash. */
import { $, call, NOT_APPROVED, onSubmit, show, showResult, waitForPhone } from './common.js'

const AMOUNTS = ['1000', '2000', '5000', '10000', '15000', '20000']
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'Clear', '0', 'Delete']
/** A machine is left for the next customer; so is this page, some time after a result. */
const RESTART_SECONDS = 45

const taka = (digits) => Number(digits).toLocaleString('en-IN')
let restart

function start() {
  clearTimeout(restart)
  $('cash').classList.remove('paying')
  $('member-id').value = ''
  $('amount-error').hidden = true
  document.querySelector('#customer .error').hidden = true
  show('customer')
  $('member-id').focus()
}

function finish(result) {
  showResult({ ...result, onAgain: start })
  restart = setTimeout(start, RESTART_SECONDS * 1000)
}

/** The backend knows only now whether the customer ID is right: what is wrong with it is said beside it. */
function refused(problem) {
  const aboutCustomer = ['unknown_customer', 'no_card', 'photo_required'].includes(problem.code)
  const error = aboutCustomer ? document.querySelector('#customer .error') : $('amount-error')
  error.textContent = problem.message
  error.hidden = false
  show(aboutCustomer ? 'customer' : 'amounts')
}

async function withdraw(amount) {
  $('amount-error').hidden = true
  const tiles = [...$('tiles').children]
  for (const tile of tiles) tile.disabled = true
  try {
    const request = await call('POST', '/atm/withdrawals', { memberId: $('member-id').value, amount })
    const { state, faceChecked } = await waitForPhone(request, {
      title: 'Approve on your phone',
      text: `Withdraw BDT ${taka(amount)}. Open the bank's app to approve.`,
      note: 'Approve only if your phone shows this same amount.',
    })
    if (state !== 'approved') return finish({ good: false, title: 'No cash paid out', text: NOT_APPROVED[state], again: 'Start again' })
    $('cash').classList.add('paying')
    finish({
      good: true,
      title: 'Take your cash',
      text: faceChecked ? 'Approved on your phone, with a face check.' : 'Approved on your phone.',
      facts: [['Amount', `BDT ${taka(amount)}`]],
      again: 'Finish',
    })
  } catch (problem) {
    refused(problem)
  } finally {
    for (const tile of tiles) tile.disabled = false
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
$('tiles').append(...AMOUNTS.map((amount) => button(taka(amount), () => withdraw(amount))))
$('back').addEventListener('click', start)
onSubmit(document.querySelector('#customer form'), async () => {
  $('amount-error').hidden = true
  show('amounts')
})
start()
