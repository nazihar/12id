# 12iD Demo on Google Play: listing and forms

What to enter in Play Console for `com.onetwoid.demo`. Each answer follows what the app and the demo backend do today (`reference/backend/src/pages.ts` is the privacy policy). When the app changes, check this file and the privacy policy together.

## Store listing (Grow → Store presence → Main store listing)

**App name** (30 max): `12iD Demo`

**Short description** (80 max):

> See how a bank's app verifies you with a card kept on your phone.

**Full description** (4000 max):

> 12iD Demo shows what a bank's app can do with 12iD, a digital identity wallet that lives inside the app.
>
> The bank in this app, Jubilee Islami Digital Bank, is made up. There are no real accounts and no real money: balances, transactions and transfers are demo figures.
>
> WHAT YOU CAN TRY
> • Become a verified customer: sign in, take a photo, pass a short face check, and the bank adds your customer card to your phone.
> • Send money: your card approves the transfer. Your phone proves that you are the bank's verified customer and shows only your customer ID; the rest is proven without being shown.
> • Large transfers: from 5,000 the bank asks for a face check before it approves.
> • Delete your account at any time, from Profile.
>
> HOW IT WORKS
> Your card is a verifiable credential kept in the 12iD wallet inside the app, and its key never leaves your phone. When the bank asks for a proof, the wallet answers on the phone and reveals only what the bank asked for. No codes by SMS, nothing to type.
>
> The face check runs on Amazon Web Services (AWS Rekognition) for the bank: it checks that a live person is in front of the camera and that the face matches the photo the bank holds.
>
> WHO IT IS FOR
> Banks and other organisations that want to see 12iD in a real app, and anyone curious about digital identity. Signing in needs the demo access code, which the sign-in screen shows.

**App category:** Business. (Finance would also fit, but this is a product demo, not a finance app, and Finance invites the scrutiny meant for real money apps.)

**Tags:** pick up to five that Play offers close to: Identity, Security, Business, Banking.

**Developer account:** a new **organisation** account owned by `licence.nazihargroup@gmail.com`, on the payments profile **Nazihar Sourcing Limited** (London, verified with Google). The old "12iD AB" account is not used.

**Contact details:** email `licence@nazihargroup.com`. Website and phone optional.

**Graphics:**

| Asset | Requirement | File |
|---|---|---|
| App icon | 512 × 512 PNG, 32-bit, ≤ 1 MB | `store/icon-512.png`, the launcher icon ("iD" on #004B87) from `store/icon.svg` |
| Feature graphic | 1024 × 500 PNG or JPG, no transparency | `store/feature-1024x500.png` from `store/feature.html`: the full 12iD logo (`store/logo-12id.webp`), "Demo app", short description, the Jubilee card, "Transfer approved". The short "iD" mark is for the icon only; the full logo goes everywhere else |
| Phone screenshots | 2 to 8 PNG or JPG; each side 320–3840 px, long side at most twice the short side | `store/screenshots/`, in order: sign-in, the card offer, home, Send money, Approve transfer (face check), transfer approved, Profile. Taken as "Nadia Karim" (made-up name), no face shown |

`store/render.sh` renders the icon and the feature graphic again with headless Chrome (set `CHROME` if it is not
in the usual place). Both come out as RGB PNGs with no transparency.

Screenshots: on the phone, with USB debugging on, go to each screen and run
`adb exec-out screencap -p > store/screen-1-sign-in.png` (and so on). Before taking them, turn on Do Not Disturb and
set the clock to something tidy so the status bar is clean. Use a made-up name such as "Nadia Karim" so no real
person's name or face is shown, and leave out the camera screen. Most phones today are 20:9 (1080 × 2400), which is too tall for Play: `store/frame.html` crops the status bar and gesture bar off a 1080 × 2400 shot, covers MIUI's edge-swipe marker, and widens it to 1126 × 2252 by stretching the edge columns (open it in headless Chrome as `frame.html#shot.png` at that window size). The results are in `store/screenshots/`. Demo mode for a clean status bar does not work on MIUI, which is why the status bar is cut off.

## App content (Policy → App content)

| Form | Answer |
|---|---|
| Privacy policy | `https://demo.12id.naziharitsolution.com/privacy` |
| Ads | No, the app contains no ads |
| App access | **All or some functionality is restricted.** Instructions below |
| Content rating | Questionnaire below; expected result Everyone / PEGI 3 / IARC 3+ |
| Target audience | **18 and over** only. "Could the app unintentionally appeal to children?" No |
| News app | No |
| COVID-19 app | No |
| Data safety | Below |
| Government app | No |
| Financial features | **"My app doesn't provide any financial features."** The app moves no money and holds no accounts; the description says so. (Judgement call: if a reviewer disagrees, answer their question by pointing at the description's second paragraph, not by declaring banking features the app does not have.) |
| Health | No health features |
| Advertising ID | No, the app does not use the advertising ID (no `AD_ID` permission) |
| Account deletion | Users can create an account: **Yes**. Deletion URL: `https://demo.12id.naziharitsolution.com/delete-account`. In-app: Profile → Delete my account |

**App access instructions** (name: "Demo access"):

> Sign in with any name. The access code is shown under the code field on the sign-in screen; tap it to fill it in. At the first sign-in the app asks for a photo of your face (it uses the phone's camera app), then a short face check with the front camera; the card arrives after it. "Send money" with an amount under 5000 is approved without the camera; 5000 or more asks for the face check again. "Scan" reads the QR code of the demo's own web pages with the back camera (for example https://demo.12id.naziharitsolution.com/shop); no picture is kept or sent. Profile → Delete my account removes everything. No real money is involved.

**Content rating questionnaire:** email `licence@nazihargroup.com`; category **All other app types**. Answer **No** to: violence, sexuality, language, controlled substances, gambling, user-generated content or user-to-user interaction, sharing the user's location, purchases of digital goods, unrestricted web access. (The app shows the user's own name and a photo they take of themselves; nothing is shared with other users.)

## Data safety (Policy → App content → Data safety)

**Overview questions**

| Question | Answer |
|---|---|
| Does your app collect or share any of the required user data types? | Yes |
| Is all of the user data collected by your app encrypted in transit? | Yes (HTTPS only) |
| Do you provide a way for users to request that their data is deleted? | Yes: in the app, and at the deletion URL |

**Data types.** "Shared" is **No** throughout: Play does not count data sent to a service provider that processes it for you (AWS Rekognition), and the 12iD platform is ours. That holds only while the Play developer (Nazihar Sourcing Limited) is the organisation that runs the 12iD platform and the demo server; if it is not, the platform is a third party and every row below becomes "shared".

| Play category → type | What it is in this app | Collected | Shared | Processed ephemerally | Required or optional | Purposes |
|---|---|---|---|---|---|---|
| Personal info → Name | the name typed at sign-in, printed on the card | Yes | No | No | Required | App functionality; Account management |
| Personal info → User IDs | the customer ID the demo assigns | Yes | No | No | Required | App functionality; Account management |
| Photos and videos → Photos | the face photo taken at the first sign-in, the "photo on file" | Yes | No | No | Required | App functionality; Fraud prevention, security, and compliance |
| Photos and videos → Videos | the camera stream during a face check, checked by AWS Rekognition and not stored | Yes | No | **Yes** | Required | App functionality; Fraud prevention, security, and compliance |
| Financial info → Other financial info | the transfers the user starts: beneficiary account and amount (demo figures) | Yes | No | No | Optional | App functionality |
| Device or other IDs | the installation ID, a random number the app creates once | Yes | No | No | Required | App functionality; Account management |

**Not collected:** location, contacts, messages, emails, phone number, address, web history, installed apps, audio, files, calendar, health, crash logs or diagnostics (the app has no analytics or crash reporting), advertising ID. The card itself stays on the phone; only the backend's copy of the name, customer ID and KYC level counts as collected (rows above).

## The release

1. **Setup → App signing:** keep "Google-generated key" (Play App Signing). The first upload makes the AAB's certificate (`CN=12iD reference app`, the reference keystore in `offline-keys/`) the **upload key**. Keep that keystore safe: without it, no update can be uploaded until Google resets the upload key.
2. **Test and release → Internal testing:** create a release, upload `12id-demo.aab` from the latest `reference-app-vN` release in `nazihar/12id-maven`, release name `13`, notes "First release: Jubilee Islami Digital Bank demo with AWS face checks." Add testers by email list.
3. Play warns that the bundle has no native debug symbols (CI has no NDK). It is only a warning: crash reports for the native libraries will be less readable.
4. **Production:** a personal developer account created after November 2023 must first run a closed test with at least 12 testers for 14 days; an organisation account (needs a D-U-N-S number) does not. Keep `demo.12id.naziharitsolution.com` and staging up while Google reviews: the review signs in and runs the flows.
