/** What the website, the staff page and the cash machine share: calls to the backend, and waiting for the phone. */

export const $ = (id) => document.getElementById(id)

/** Shows one section of the page. */
export function show(id) {
  for (const section of document.querySelectorAll('main > section')) section.hidden = section.id !== id
}

const MESSAGES = {
  unknown_customer: 'We do not know this customer ID. Check the number in the app, under Profile.',
  no_card: 'This customer has no card on their phone yet. Open the app and finish the verification first.',
  photo_required: 'This customer has no photo on file yet. Open the app and finish the verification first.',
  request_open: 'Another request is waiting on this phone. Answer it there first, or try again in a few minutes.',
  invalid_details: 'Check the amount: whole numbers only.',
  wrong_staff_id: 'That staff ID is not right.',
  not_signed_in: 'Your session has ended. Sign in again.',
}

export class Refused extends Error {
  constructor(status, code) {
    super(MESSAGES[code] ?? 'Something went wrong. Try again.')
    this.status = status
    this.code = code
  }
}

export async function call(method, path, body, token) {
  let response
  try {
    response = await fetch(path, {
      method,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body && JSON.stringify(body),
      keepalive: path.endsWith('/cancel'),
    })
  } catch {
    throw new Refused(0, 'offline')
  }
  const json = await response.json().catch(() => ({}))
  if (!response.ok) throw new Refused(response.status, json.error)
  return json
}

/** Runs `send` when the form is submitted; what goes wrong is shown above its button. */
export function onSubmit(form, send) {
  const button = form.querySelector('button')
  const error = form.querySelector('.error')
  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    error.hidden = true
    button.disabled = true
    try {
      await send()
    } catch (problem) {
      error.textContent = problem.message
      error.hidden = false
    } finally {
      button.disabled = false
    }
  })
}

/**
 * Asks for the phone and waits until the phone has answered, the time is over or Cancel is pressed. Returns the
 * backend's answer: `state` is approved, declined, failed, expired or cancelled.
 */
export async function waitForPhone(request, { title, text, note = '' }) {
  $('waiting-title').textContent = title
  $('waiting-text').textContent = text
  $('waiting-note').textContent = note
  $('waiting-note').hidden = !note
  const before = [...document.querySelectorAll('main > section')].find((section) => !section.hidden)?.id
  show('waiting')

  const path = `/web/requests/${request.id}`
  const ends = Date.now() + request.seconds * 1000
  const cancel = () => call('POST', `${path}/cancel`, undefined, request.token).catch(() => {})
  $('cancel').onclick = cancel
  // Leaving the page gives the phone free at once, instead of after the time limit.
  window.addEventListener('pagehide', cancel)
  try {
    for (;;) {
      $('bar').style.transform = `scaleX(${Math.max(0, (ends - Date.now()) / (request.seconds * 1000))})`
      try {
        const answer = await call('GET', path, undefined, request.token)
        if (answer.state !== 'pending') return answer
      } catch (problem) {
        // A lost connection may come back; an answer from the backend will not change.
        if (problem.status > 0 && problem.status < 500) {
          show(before)
          throw problem
        }
        if (Date.now() > ends + 10_000) return { state: 'expired' }
      }
      await new Promise((resolve) => setTimeout(resolve, 2000))
    }
  } finally {
    window.removeEventListener('pagehide', cancel)
  }
}

export const NOT_APPROVED = {
  declined: 'It was declined on the phone, or the card could not answer.',
  failed: 'The answer from the phone was not valid.',
  expired: 'Nobody answered on the phone in time.',
  cancelled: 'The request was cancelled.',
}

export function showResult({ good, title, text, facts = [], again, onAgain }) {
  $('mark').classList.toggle('bad', !good)
  $('mark-path').setAttribute('d', good ? 'M5 13l5 5L20 7' : 'M6 6l12 12M18 6L6 18')
  $('result').classList.toggle('confirmed', good)
  $('result-title').textContent = title
  $('result-text').textContent = text
  $('facts').hidden = facts.length === 0
  $('facts').replaceChildren(...facts.map(([label, value]) => {
    const row = document.createElement('div')
    const [dt, dd] = [document.createElement('dt'), document.createElement('dd')]
    dt.textContent = label
    dd.textContent = value
    row.append(dt, dd)
    return row
  }))
  $('again').textContent = again
  $('again').onclick = onAgain
  show('result')
}
