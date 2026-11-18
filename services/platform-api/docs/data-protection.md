# Data protection at 12iD

**For:** the organisations that issue and verify credentials with 12iD, and their privacy and legal teams.
**Describes:** what personal data 12iD holds, where, for how long, how it is erased, and how it is protected. Every statement here describes how the platform behaves today (revised 2026-10-05).
**Related:** how credentials expire, how they are revoked and suspended, and what happens when a user loses their phone: [`credential-model.md`](credential-model.md).

## Roles

- **You (the organisation) are the controller** of your users' personal data: the attribute values you issue, the values your users disclose to you, and the reference images you send for biometric checks.
- **12iD processes that data for you** to run the exchanges. It does not use it for anything else.
- **Your users hold their credentials themselves**, in the wallet inside your app. 12iD has no copy of a credential and cannot read the wallet.

## What is stored where

| Where | What | Personal data? |
|---|---|---|
| The Indy ledger (public, append-only) | Your organisation's DID, schemas (attribute *names*), credential definitions | **None.** No attribute value, connection or presentation is ever written to the ledger. That is why the "blockchain versus right to erasure" conflict does not arise. |
| The user's phone | The wallet: keys, credentials, connections | Yes, and it is under the user's control. Removing the app, or the SDK's `reset()`, deletes it. |
| 12iD platform database | For each connection, credential exchange and proof exchange: ids, state, dates, your external id; the attribute values offered; the values disclosed; the numbers you send for a conditional biometric rule (for example a transfer amount); the holder's label; copies of the webhooks sent to you | Yes: attribute values, disclosed values, the numbers sent for a conditional rule, holder label, webhook bodies |
| 12iD agent (per-organisation encrypted storage) | The protocol records of each exchange, with the same attribute and disclosed values | Yes |
| 12iD mediator | Encrypted messages waiting for a phone to collect them; which wallet connects when | Message contents are encrypted end to end and unreadable to 12iD. The mediator sees traffic metadata: which wallet, when, and message sizes. The app contacts the mediator when it opens, after a push, and while it waits for a reply it expects; it does not poll while idle. |
| Biometric gate (optional) | The reference image you send, for the duration of the check only; then scores, decisions and the vendor's session id | Face images: **deleted when the check is decided or expires**, never logged, never sent in a webhook. Scores and vendor session ids: yes, until erased. |

**Your external id** (the `externalId` you send with commands) and your wallet ids stay with the records so you can find them. **Do not put personal data in `externalId`**; use your own opaque reference.

## Retention

Personal data of a finished exchange (state `done`, `abandoned` or `declined`) is kept for the **retention period**, and then erased automatically:

- credential attribute values;
- disclosed proof values;
- the numbers sent for a conditional biometric rule (the rule and whether a check was required stay);
- the bodies of the webhooks sent to you, older than the period;
- biometric scores, vendor session ids, and 12iD's copy of the check;
- the agent's protocol records and the messages stored with them.

**The default is 90 days.** Owners and admins can change it in the console (Data protection). Set **0** to keep the data until you erase it yourself. Exchanges that are still running are never touched.

After erasure **the record stays**, with its id, state, dates, your external id and whether it was verified. Your lists, dashboards and audit history keep adding up; the record shows *Personal data erased* with the date. The validity date of an issued credential (its `expiresOn`) is kept too: it is not personal data, and it drives the "credentials expiring" figures.

## Erasing on request

When a user asks you to erase their data, erase it at 12iD from your backend or from the console:

| What | API | Console |
|---|---|---|
| One credential exchange | `POST /v1/credentials/{id}/erase` | Exchanges → Credential exchanges → Erase |
| One proof exchange | `POST /v1/proofs/{id}/erase` | Exchanges → Proof exchanges → Erase |
| **Everything about one person** (their connection with you, and every exchange on it) | `POST /v1/connections/{id}/erase` | Exchanges → Connections → Erase |

- The data goes from every place in the table above, as with retention. It happens immediately.
- An exchange that is still running answers **409**: wait until it finishes or let it be abandoned, then erase.
- Erasing a connection also closes it, so the user can no longer reach you through it.
- A **`record.erased`** webhook tells your backend, for every erased record. It says who started it: your API key, a member of your organisation, or a 12iD operator.
- Every erasure made on request is listed in the console's **erasure log**: who, when, which record, and why. The data itself is never logged.
- Repeating an erasure is harmless.

To complete the user's request, also delete your own copies (the data you received in webhooks and in API responses) and tell the user how to remove the app or reset the wallet.

## What erasure does not do

- **It does not revoke an issued credential.** Erasing your records of a person and ending their credential are separate requests. If the credential should stop working too, revoke it (`POST /v1/credentials/{id}/revoke`, before or after the erasure): the platform keeps the credential's registry slot, which is not personal data, so it stays revocable after its data is erased. A revocation's reason is erased with the personal data. A credential of a definition published before revocation existed cannot be revoked and stays usable until its `expiresOn` date ([`credential-model.md`](credential-model.md), "Revoking and suspending").
- It does not change the ledger. The ledger never held personal data.
- It does not reach into the user's phone. The wallet is the user's.

## Where the data is hosted

The platform runs on a dedicated server operated by 12iD itself, with no cloud platform in between. The
backup machine is at a second site.

**The hosting country depends on your agreement with 12iD.** The country of the production server and of
the backup machine is agreed with each customer and stated in your data-processing agreement. If you
host the platform yourself, the data stays on your own servers, wherever you run them.

**Sub-processors:**
- For the optional biometric gate, face checks run in **your own** vendor account: your AWS account, under your agreement with AWS, or your own Prism face verification server. 12iD does not use its own vendor account for your users' faces.
- The SDK's files are downloaded from `maven.12id.com`, a static file host (GitHub Pages) that holds only software, never data.
- Mail from the console (invitations, sign-in codes) goes through 12iD's mail provider.

## Security measures

What protects the data described above, in short:
- **In transit:** TLS on every public address (HTTP Strict Transport Security). Messages between the wallet and your organisation are also encrypted end to end (DIDComm), so the mediator cannot read them.
- **At rest:** each organisation's agent storage is encrypted with a key the database never sees. Biometric reference images are encrypted with a key specific to your organisation. Backups are encrypted to two keys, one of them offline.
- **Separation:**
  - Each organisation's data is isolated in every query and in its own encrypted storage profile.
  - Each internal service uses its own database account, limited to its own data.
  - The key that endorses ledger writes lives in a separate internal service that the internet-facing services cannot reach.
- **Secrets:** stored as files readable only by the services that need them, never in configuration that operators or tools can list. Every key class has a rotation procedure, and each has been rehearsed.
- **Access:**
  - Console accounts are by invitation only, with two-factor authentication for everyone (operators: authenticator app only). Sessions end 24 hours after sign-in (operators: 12 hours).
  - API keys and wallet tokens are stored only as hashes.
  - Your webhooks are signed (HMAC-SHA256).
  - Every change made in the console, every operator reveal of masked data, every sign-in and failed sign-in, every change to a console account and every export is in an audit log that the platform can add to but not alter.
- **Abuse limits:** request rates per API key, per wallet and per network address; size limits on every message; a daily ceiling on ledger writes per organisation.
- **Resilience:** monitoring with alerts by mail. The services restart on their own after a failure. Restores from backup, and a rebuild of the whole platform from the off-site copy with the offline key alone, are rehearsed.

## Access by 12iD staff

- 12iD operators administer the platform across organisations. In the operator console, **attribute values, disclosed values, the numbers sent for a conditional biometric rule, holder labels and webhook bodies are masked.**
- An operator who needs to see them to answer a support request must give a reason. The reveal is recorded, with the reason, in the audit log.
- Operators erase data only on your request. They must enter a reason, and you receive the `record.erased` webhook.
- An API key created for you by an operator is marked *Created by operator* in your API keys list, and your owners are told by e-mail.
- Sessions and verification codes are kept only while they are live: expired ones are deleted hourly.
- **Sign-ins are in the audit log.** Each sign-in, failed sign-in and sign-out of a console account is recorded with the account's e-mail address, the network address and the browser it came from. This applies to your own staff's accounts as well as to operators. The audit log is append-only: the platform can add to it and cannot alter it.
- **The audit log has its own period.** Its entries are kept longer than your users' personal data, on purpose: the log has to outlast the data it describes, or the record that someone revealed or erased a person's data would disappear with that data. The default is two years. An owner or admin can set the period for your organisation on the Data protection page, from one year to ten, or keep everything. Older entries are deleted, and the log itself records how many and up to which date. Sign-ins belong to an account and not to one organisation, so they follow the platform's period. The erasure log is never deleted.
- **A second person, if you want one.** An owner or admin can require that sensitive changes made in the console wait for approval by someone other than the person who asked: a new API key, the webhook endpoint and its signing secret, the biometric provider and face-check policies, proof templates, publishing to the ledger, both retention periods, and inviting a member or changing a role. What only closes access (revoking a key, removing a member) never waits, and neither does an erasure request. Every request, decision and resulting change is in the audit log with both people's names.
- An **auditor** account can read what an operator reads and can change nothing. It sees the same masks and cannot reveal what is behind them.
- **Exports.** Owners and admins of your organisation, and operators and auditors, can export a list as an Excel or CSV file. A file holds the list's own columns and identifiers, never attribute values, disclosed values or webhook bodies; an operator's or auditor's file is masked like their screen. Every export is recorded in the audit log with who took it, which list, which filters and how many rows.

## Biometric checks

If you use the optional biometric gate, face images are **special-category data** (GDPR Art. 9; BIPA in Illinois).

- You must have the user's consent for the check.
- 12iD keeps the reference image only for the check window (30 minutes by default), encrypted with a key specific to your organisation. It is deleted at the decision.
- The images are processed in **your** vendor account (bring your own AWS account, or your own Prism server). Your agreement with that vendor covers them.
- **With Prism,** 12iD sends Prism the reference image when each attempt starts, and the phone sends the scan to Prism directly. Prism keeps both with its session for its own review and audit, for the period your Prism deployment sets; 12iD keeps none of them. 12iD sends Prism no name, contact or other personal detail: only an id made of the check's random id and the attempt number.
- Scores and vendor session ids are kept for the retention period, like the rest of the exchange's personal data. The pass or fail decision stays with the record.
- With a conditional rule on a proof template, the numbers your backend sends (such as an amount or a risk score) are kept with the exchange so the decision can be audited. They appear only in the biometric log, never in a webhook, and are erased with the exchange.

## Backups

- The platform's databases are backed up **every night**, encrypted before they are written, to two keys: the server's own key and an **offline key** that 12iD keeps away from any server.
- A backup machine at **another site** collects the copies. The production server can neither reach nor change that machine.
- It keeps **one copy per day for 30 days and one per month for 12 months.**
- **Erased data leaves the backups as the copies age out:** within 30 days from the daily copies, and within 12 months from the monthly copies. A backup copy is never read except to restore the platform.

If 12iD ever has to restore a database from a backup:
- records past their retention period are scrubbed again by the next retention pass;
- erasures made on request **after** that backup was taken are lost with it. 12iD will tell you, and you repeat them. Your `record.erased` webhooks list what you erased.
