/** The staff page: a call centre or a branch asks a customer to confirm who they are. */
import { $, call, NOT_APPROVED, onSubmit, show, showResult, waitForPhone } from './common.js'

function ready(signedIn) {
  $('sign-out').hidden = !signedIn
  show(signedIn ? 'check' : 'staff-sign-in')
}

function next() {
  $('member-id').value = ''
  $('face-check').checked = false
  show('check')
}

onSubmit(document.querySelector('#staff-sign-in form'), async () => {
  await call('POST', '/staff/session', { code: $('staff-code').value })
  $('staff-code').value = ''
  ready(true)
})

onSubmit(document.querySelector('#check form'), async () => {
  const faceCheck = $('face-check').checked
  let answer
  try {
    const request = await call('POST', '/staff/checks', { memberId: $('member-id').value, faceCheck })
    answer = await waitForPhone(request, {
      title: 'Waiting for the customer',
      text: "Ask them to open the bank's app.",
      note: 'Read this number to the customer. Their phone shows the same one.',
    })
  } catch (problem) {
    if (problem.status === 401) ready(false)
    throw problem
  }
  if (answer.state !== 'approved') {
    return showResult({ good: false, title: 'Not confirmed', text: `${NOT_APPROVED[answer.state]} Do not share account details.`, again: 'Check again', onAgain: () => show('check') })
  }
  // Asked for a face check but got none: the rule is missing in the console. Say so instead of looking complete.
  const face = answer.faceChecked ? 'Passed' : faceCheck ? 'Not done' : 'Not asked for'
  showResult({
    good: !faceCheck || answer.faceChecked,
    title: faceCheck && !answer.faceChecked ? 'Confirmed without a face check' : 'Customer confirmed',
    text: 'They answered with the card on their own phone.',
    facts: [['Name', answer.customer.name], ['Customer ID', answer.customer.memberId], ['Face check', face]],
    again: 'Next customer',
    onAgain: next,
  })
})

$('sign-out').addEventListener('click', async () => {
  await call('POST', '/staff/sign-out').catch(() => {})
  ready(false)
})
call('GET', '/staff/session').then(({ signedIn }) => ready(signedIn), () => ready(false))
