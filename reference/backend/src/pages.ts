/**
 * The two public pages an app store asks for: the privacy policy (GET /privacy) and how to delete an
 * account (GET /delete-account). They describe what this backend and the app actually do; change them
 * together with the code. CONTACT_EMAIL (.env) is where deletion requests and questions go.
 */

const UPDATED = '23 December 2026'
const COMPANY = 'Nazihar Sourcing Limited'
const ADDRESS = 'Suite 2, 10 Abbey Parade, London SW19 1DG, United Kingdom'

export const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

function page(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · 12iD Demo</title>
<style>
  body { font: 16px/1.6 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #0e1b33; background: #f2f5fa; margin: 0; }
  main { max-width: 44rem; margin: 0 auto; padding: 2rem 1.25rem 4rem; background: #fff; min-height: 100vh; box-sizing: border-box; }
  h1 { font-size: 1.6rem; margin: 0 0 .25rem; }
  h2 { font-size: 1.15rem; margin: 2rem 0 .5rem; }
  .muted { color: #5b6780; font-size: .9rem; }
  li { margin: .3rem 0; }
  a { color: #2160e0; }
</style>
</head>
<body><main>
${body}
</main></body>
</html>
`
}

const contact = (email: string | null) =>
  email ? `<a href="mailto:${escape(email)}">${escape(email)}</a>` : 'the address given in the app\'s store listing'

export function privacyPage(contactEmail: string | null, bankName: string): string {
  return page('Privacy policy', `
<h1>12iD Demo: privacy policy</h1>
<p class="muted">Last updated ${UPDATED}</p>

<p>12iD Demo shows how a bank's app can use 12iD, a digital identity wallet: the app keeps a verified customer card on your phone and uses it to approve transfers, with a face check where the bank asks for one. <strong>${escape(bankName)} is a made-up bank.</strong> There are no real accounts and no real money: balances, transactions and transfers in the app are demo figures.</p>

<h2>Who we are</h2>
<p>The app, the demo's server and the 12iD platform are run by <strong>${COMPANY}</strong>, ${ADDRESS}. We decide how your data is used (the "controller" under UK data protection law). Contact: ${contact(contactEmail)}.</p>

<h2>What is collected</h2>
<ul>
  <li><strong>The name you type</strong> when you sign in. Any name works; it is printed on your demo card.</li>
  <li><strong>A customer ID</strong>, a random number the demo gives you.</li>
  <li><strong>An installation ID</strong>, a random number the app creates, so that the demo knows which phone holds your card.</li>
  <li><strong>A photo of your face</strong>, taken at your first sign-in. A real bank already holds one from when you opened your account; the demo asks for one instead.</li>
  <li><strong>Your face during a face check</strong>: the camera checks that a live person is there and compares the face with your photo.</li>
  <li><strong>QR codes you scan:</strong> the camera reads the code on your phone. No picture is kept or sent, only the code's text.</li>
  <li><strong>The transfers you start</strong>, in the app, on the demo bank's website or at its pretend shop: the account number and amount, and whether you approved them.</li>
  <li><strong>Cash withdrawals</strong> at the demo bank's pretend ATM: the amount, the time and whether you approved it. No real cash is paid out.</li>
  <li><strong>Sign-ins and identity checks</strong>: when someone signs in to the demo bank's website with your customer ID, or its staff page asks you to confirm who you are, the time and your answer. The staff page shows your name and customer ID only after you approve.</li>
</ul>
<p>The access code you type is checked and not kept. The app has no advertising, no analytics and no tracking, and nothing is sold or shared for marketing.</p>

<h2>Where it goes</h2>
<ul>
  <li><strong>On your phone:</strong> the card (your name, customer ID, a KYC level and an expiry date) is kept in the 12iD wallet inside the app. It is left out of phone backups and is deleted with the app.</li>
  <li><strong>The demo's server</strong> keeps your name, customer ID, installation ID, photo, transfers, sign-ins and identity checks until you delete your account.</li>
  <li><strong>The 12iD platform</strong> issues the card and checks each approval. It keeps a record of these exchanges, including the card's details and what your phone showed, and erases the personal data in them after at most 90 days. It receives your photo with your card offer and each transfer request, uses it only for a face check, and deletes it as soon as that check is decided (it ignores the photo when no check is needed). It also receives a transfer's amount, to decide whether that transfer needs a face check, and erases it with the record.</li>
  <li><strong>Amazon Web Services (AWS Rekognition)</strong> runs the face check for 12iD, as a service provider.</li>
</ul>
<p>The demo bank's website and staff page set one cookie each, which keeps you signed in and is removed when you sign out or after a few hours at most.</p>
<p>Everything travels over encrypted connections (HTTPS).</p>

<h2>Deleting your data</h2>
<p>In the app: <strong>Profile → Delete my account</strong>. Your card is removed from the phone, and the demo's server deletes your name, photo, transfers and other requests at once and asks the 12iD platform to erase its records about you. Without the app: see <a href="/delete-account">Delete your account</a>.</p>

<h2>Why we may use it</h2>
<p>We use your data only to run the demo you asked for: to make your card, show your demo account and check your transfers. For your photo and face checks, which are biometric data, we rely on your explicit consent, given when you take the photo. You can withdraw it at any time by deleting your account.</p>

<h2>Your rights</h2>
<p>You can ask us for a copy of your data, to correct it, to delete it, or to stop using it, by writing to ${contact(contactEmail)}. We reply within one month. If you are unhappy with how we handle your data, you can complain to the UK Information Commissioner's Office (<a href="https://ico.org.uk/make-a-complaint/">ico.org.uk</a>).</p>

<h2>Children</h2>
<p>The app is not meant for children under 13.</p>

<h2>Changes and contact</h2>
<p>When this policy changes, the date at the top changes with it. Questions: ${contact(contactEmail)}.</p>
`)
}

export function deletionPage(contactEmail: string | null): string {
  return page('Delete your account', `
<h1>12iD Demo: delete your account</h1>
<p class="muted">Last updated ${UPDATED}</p>

<h2>In the app</h2>
<ol>
  <li>Open 12iD Demo and sign in.</li>
  <li>Tap <strong>Profile</strong>, then <strong>Delete my account</strong>, and confirm.</li>
</ol>

<h2>Without the app</h2>
<p>Email ${contact(contactEmail)} with the subject "Delete my 12iD Demo account" and the name you signed in with. Add your customer ID if you have it (Profile shows it). We delete the account within 7 days and reply when it is done.</p>

<h2>What is deleted</h2>
<ul>
  <li>At once: your name, customer ID, installation ID, face photo, transfers and other requests on the demo's server, and your card on the phone (in the app).</li>
  <li>At once, where possible: the 12iD platform's records of your card and approvals. Records of an exchange that was still in progress are erased by the platform's retention period, at most 90 days later.</li>
</ul>
<p>Nothing is kept after that. See the <a href="/privacy">privacy policy</a> for what the app collects.</p>
`)
}
