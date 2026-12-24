/** The pretend shop's checkout: an amount, the code the customer scans, and "Paid". */
import { $, approveByCode, call, NOT_APPROVED, onSubmit, show, showResult, stopCode, waitForPhone } from './common.js'

const taka = (digits) => Number(digits).toLocaleString('en-IN')
let amount

function start() {
  stopCode()
  $('member-id').value = ''
  document.querySelector('#scan .error').hidden = true
  show('checkout')
}

const waiting = () => ({ title: 'Approve on your phone', text: `BDT ${taka(amount)} to Demo Store`, note: 'Approve only if your phone shows this same amount and shop.' })

function finish({ state, faceChecked }) {
  const facts = [['Amount', `BDT ${taka(amount)}`], ['Shop', 'Demo Store']]
  if (state !== 'approved') return showResult({ good: false, title: 'Not paid', text: `${NOT_APPROVED[state]} No money was taken.`, facts, again: 'Try again', onAgain: start })
  showResult({ good: true, title: 'Paid', text: faceChecked ? 'The customer approved it with a face check.' : 'The customer approved it on their phone.', facts, again: 'Next customer', onAgain: start })
}

onSubmit(document.querySelector('#checkout form'), async () => {
  amount = $('amount').value.replace(/[\s,]/g, '')
  // The backend checks the amount before the code is on the screen, so that a wrong one is said beside the field.
  let first = await call('POST', '/shop/payments', { scan: true, amount })
  $('scan-title').textContent = `BDT ${taka(amount)}`
  $('qr').replaceChildren()
  show('scan')
  const next = async () => {
    const code = first ?? (await call('POST', '/shop/payments', { scan: true, amount }))
    first = null
    return code
  }
  approveByCode(next, waiting()).then((answer) => answer && finish(answer)).catch(start)
})

onSubmit(document.querySelector('#scan form'), async () => {
  const request = await call('POST', '/shop/payments', { memberId: $('member-id').value, amount })
  stopCode()
  finish(await waitForPhone(request, waiting()))
})
$('back').addEventListener('click', start)
start()
