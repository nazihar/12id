# 12id Android SDK — integration guide

The SDK (`com.12id:holder-sdk-android`, package `com.onetwoid.sdk`) turns your Android app into the
holder of credentials issued through the 12id platform. Your backend talks to the platform API
(`services/platform-api/docs/api.md`); the SDK talks to it only for two things — the ledger
configuration and its mediator invitation — and everything else runs over DIDComm between the wallet
on the phone, the mediator and the issuing organisation. No credential or key ever leaves the device.

## Requirements

| | |
|---|---|
| Android | `minSdk 24`. Native libraries for `arm64-v8a`, `armeabi-v7a` and `x86_64` (emulators), 16 KB page aligned. Verified on Android 14 (arm64-v8a) and on x86_64 emulators at API 24, 26, 28 and 36 |
| Android 7.0 (API 24) | Its trust store predates Let's Encrypt's root (ISRG Root X1). The SDK carries the Let's Encrypt roots for its own connections, so it works there unchanged. If **your app** also calls your own server with a Let's Encrypt certificate, add the same roots to your app's network security config (the sample does: `sample/src/main/res/xml/network_security_config.xml` and `res/raw/isrg_root_*.pem`) |
| Language | Kotlin with coroutines (every SDK call is a `suspend` function) |
| Size | most of an app's added size is the three native libraries (Askar, AnonCreds, Indy VDR, in `com.12id:holder-sdk-native`, which comes with the SDK). Ship an App Bundle or ABI splits so each device downloads one ABI |
| Push | strongly recommended: your backend receives `wallet.sync_requested` and pushes the app, which calls `OneTwoId.sync()`. Without push, messages an organisation sends on its own arrive the next time the app comes to the foreground (see [Delivery](#delivery-when-the-wallet-collects-messages)) |

## Gradle

The SDK is published to the 12id Maven repository, `https://maven.12id.com`. Declare it once, next to
Google and Maven Central, and add one dependency; the native libraries (`com.12id:holder-sdk-native`) come
with it:

```kotlin
// settings.gradle.kts
dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
        maven("https://maven.12id.com") { content { includeGroup("com.12id") } }
    }
}

// app/build.gradle.kts
dependencies {
    implementation("com.12id:holder-sdk-android:0.7.0")
}
android {
    splits { abi { isEnable = true; reset(); include("arm64-v8a", "armeabi-v7a", "x86_64"); isUniversalApk = false } }  // or an App Bundle
}
```

R8/ProGuard rules ship with the SDK (consumer rules); nothing to add.

## Initialise once

```kotlin
class MyApp : Application() {
    override fun onCreate() {
        super.onCreate()
        CoroutineScope(Dispatchers.Default).launch {
            OneTwoId.initialize(this@MyApp, OneTwoIdConfig(
                apiBaseUrl = "https://api.12id.example",
                walletTokenProvider = { myBackend.walletToken(installationId) },
                label = "Acme Wallet",                       // what organisations see; fixed at first launch
                idlePollInterval = null,                     // the default (see Delivery); name it with genesisPublicKeys
                genesisPublicKeys = listOf("RWQ…"),          // your 12id environment's genesis key; see below
                logSink = { level, message, error -> Log.println(level.priority(), "12id", message) },
                // minLogLevel = LogLevel.Debug,                // diagnosing only; see below
            ))
        }
    }
}
```

- **`apiBaseUrl` must be https.** A release build refuses anything else with `InvalidConfiguration`:
  the wallet token travels on it, and Android blocks cleartext by default only from API 28. A debuggable
  build may use `http://` for a local platform API.
- **`logSink` receives Info and above by default.** Set `minLogLevel = LogLevel.Debug` only while
  diagnosing, and never in a release build: framework debug lines carry proof-request contents,
  connection records and DID documents, and a sink usually ends up in a crash reporter.
- `initialize` is idempotent and safe to call from anywhere; it opens the wallet, and on the first
  launch creates it, fetches the ledger genesis (accepted only with a valid signature, below) and
  connects to the mediator.
- **Wallet token.** Your backend creates one wallet per app installation with `POST /v1/wallets`,
  sending the app's installation id (a UUID you generate once and keep) as `Idempotency-Key`, and
  returns `walletToken` to the app. **Keep the wallet id and the token on your backend** and return the
  same token each time the provider is called; do not create a wallet again on each app start. The
  SDK keeps the token for the life of the process and calls the provider again only when the platform
  rejects it, so a second call in the same process means "rejected": pass that to your backend, which
  then issues a new token with `POST /v1/wallets/{id}/token` (earlier tokens stop working). The app
  never holds a platform API key.
- **Revoked wallets.** If your backend's `POST /v1/wallets` answers `409 wallet_revoked`, the wallet for
  that installation was revoked. You did it, or 12id did because it never connected to the mediator
  within 7 days. Create a new wallet with a new `Idempotency-Key` and return its token; the SDK then
  onboards again. A wallet *you* revoke loses its mediator connection 30 days later. After that the
  app can no longer receive messages, so call `reset()` and have its credentials issued again.
- Observe `OneTwoId.state` (`Uninitialized`, `Initializing`, `Ready`, `Failed(error)`).

## Genesis trust

The genesis file tells the wallet which ledger nodes to trust. A wallet given a forged one would read a
forged ledger, so the SDK accepts the file only when it is signed with a key your app names:

- **`genesisPublicKeys` is required.** It takes one or more minisign public keys (the `RW…` line of a
  `.pub` file); a genesis signed by any one of them is accepted. `initialize` refuses an empty or
  malformed list with `InvalidConfiguration`.
- In 0.3.0, name `idlePollInterval` (usually `null`) whenever you name `genesisPublicKeys`, as in the
  example above. Without it Kotlin picks another constructor and reports a misleading error about
  suspend functions on the token provider.
- Pass the keys of the 12id environment your app uses. 12iD gives you its environment's primary and
  backup keys; a self-hosted platform's operator gives you theirs (`GENESIS_SIGNING_PUBLIC_KEY`, and a
  backup key if they keep one). Name the backup key too: the platform can then sign with it at once if
  the primary key is ever lost, without an app update.
- The signature is checked on every start, also for a file cached earlier. The key and URL the platform
  announces (`/v1/ledger`) are never trusted on their own.
- A wrong or missing key shows as `Failed(LedgerUnavailable)`: "the genesis signature is not from a
  trusted key".
- **When the platform's phones read the ledger over HTTPS,** the app does not talk to the nodes itself. It then trusts
  the platform's HTTPS certificate for what it reads. Whoever verifies a proof still reads the ledger directly.

**A self-hosted platform with its own certificate authority.** If the platform's hostnames use
certificates from the organisation's own CA (not a public one), the app must trust that CA, or no
connection succeeds. Add it to your app's network security config, scoped to those hostnames:

```xml
<!-- res/xml/network_security_config.xml -->
<network-security-config>
    <domain-config>
        <domain includeSubdomains="true">bank.example</domain>
        <trust-anchors>
            <certificates src="@raw/bank_root_ca" />
            <certificates src="system" />
        </trust-anchors>
    </domain-config>
</network-security-config>
```

The SDK's connections (platform API, genesis, mediator, organisations' agents) use the app's
configuration.

## Upgrading from 0.6.6

0.7.0 can read the ledger over HTTPS. Your code does not change.

- **Before,** each phone read the ledger through the ledger's own four ports, so a self-hosted platform had to open them
  to the internet.
- **Now** the platform says how its phones read the ledger. When it says HTTPS (`LEDGER_READS=https`), the SDK uses port 443
  of the platform's own hostnames and nothing else. A platform that does not say so works as before.
- **Self-hosted with closed ledger ports:** every app must be on 0.7.0 or later. Older versions cannot read the ledger there.
- With the AWS face-check add-on, the framework's own log lines now reach your `logSink` too. They were missing before.

## Upgrading from 0.6.5

0.6.6 answers a proof request faster. Your code does not change.

- **Before,** the SDK read what a proof needs from the ledger after the user approved.
- **Now** it does that while the user reads the request. After the tap it only builds the proof and sends it. On our
  test phone that went from 1.9 s to 0.8 s with one credential, and from 5.6 s to 1.0 s with 20.
- When that preparation fails, for example without a network, the SDK reads the ledger after the tap, as before.

## Upgrading from 0.6.4

Update soon: 0.6.5 no longer loses a credential, an offer or a proof request after it reached the phone. Your code
does not change.

- **Before,** a message was lost when the app was stopped while handling it, when the ledger could not be reached
  while a credential was being stored, or when collecting messages took longer than `sync()` waits.
- **Now** it is kept in the wallet, encrypted, and tried again after a later collection and at the next start.
  So a credential can be stored later than usual: refresh your list on `CredentialStored` and when the app opens.
- `sync()` still returns at its timeout with `drained = false`. The collection it started goes on, and what it
  finds arrives as events.

Credentials that an earlier version already lost do not come back.

## Upgrading from 0.6.3

Update soon: 0.6.4 fixes three faults of earlier versions on a phone without a network. Your code does not change.

- **Crash:** an app opened without a network closed after about 20 seconds.
- **Wrong error:** answering an offer or a proof request without a network threw `Internal`. It is now
  `NetworkUnavailable`, and the item stays pending, as after a failed send. The call can take up to a minute to fail.
- **Stuck until a restart:** after a time offline, accepting or sharing could fail until the app was restarted. The
  SDK now repairs its ledger connection by itself.

## Upgrading from 0.6.2

0.6.3 no longer loses an offer or proof request when the connection breaks while the user answers it.

- **It stays pending until its answer is sent.** When `acceptOffer`, `respondToProofRequest`, `declineOffer` or
  `declineProofRequest` cannot send, it is still in `pendingOffers()` or `pendingProofRequests()`. Let the user
  try again with the same call. Before, it disappeared.
- **A failed send is now `OneTwoIdException.NetworkUnavailable`.** It was `Internal`. Change your code if it
  checks for `Internal` after these calls or after `connect`.
- **The organisation may have the answer although the call failed.** The SDK looks for its reply for up to
  30 seconds. The credential is then stored (`CredentialStored`), or the proof request leaves the list
  (`ProofSent`), without another call. Refresh your list on these events.
- **An item is still listed while its answer is being sent.** Show progress until the call returns. A second call
  for the same item waits for the first, then throws `NotFound`.
- `ProofSent` now comes after the proof was sent, not before.
- Your backend may get one more `wallet.sync_requested` per credential and per proof, because the organisation's
  reply now always goes through the mediator (still at most one per wallet every 30 seconds).

Offers and requests that an earlier version already lost do not come back.

## Upgrading from 0.6.1

0.6.2 moves the Prism add-on to Prism's SDK 0.8.6 (`com.12id:prism-sdk-android:0.8.6-e44b0a5`). The add-on's
code and Prism's API are unchanged; only Prism's screens and upload behave differently:

- The prompts stay on screen long enough to read. The lead-in asks for the head moves and two blinks before the
  moves start, and a blink request has its own marker under the instruction.
- The side to turn to shows three bars that fill as the head turns; a light meter warns in a dark room or with
  light behind the customer. The camera meters its exposure on the face.
- An upload that stalls for 5 seconds is given up and sent again on a fresh connection, for up to about 90
  seconds. The processing screen shows how much has been sent, and says when the connection is slow.
- Prism's strings `bv_cue_get_ready`, `bv_framing_dot`, `bv_hint_next_dot`, `bv_move_keep_going`,
  `bv_move_good`, `bv_check_centred` and `bv_check_distance` are gone. If your app overrode them, drop the
  overrides.

Nothing to change in an app that does not use Prism.

## Upgrading from 0.6.0

0.6.1 moves the Prism add-on to Prism's SDK 0.8.2 (`com.12id:prism-sdk-android:0.8.2-34ccec0`). The add-on's
code and Prism's API are unchanged; only the scan behaves differently:

- The customer must make each head move the arrows ask for; a scan that does not follow them is asked again,
  never passed.
- Sunglasses or a hat hold the scan before it starts. After 10 seconds the customer may continue anyway, and
  that scan is held for review (it fails the attempt, as any held scan does).
- The blink is read against the customer's own eye, and a shallow blink is coached ("Close your eyes fully").
- Prism's string `bv_move_blink` is gone. If your app overrode it, drop the override.

Nothing to change in an app that does not use Prism.

## Upgrading from 0.5.x

0.6.0 moves the Prism add-on to Prism's SDK 0.8.0 (`com.12id:prism-sdk-android:0.8.0-c400cc3`; Prism
restarted its numbering after 1.7.0, so 0.8.0 is the newer one). Prism's screens no longer show a product
name, guide the customer with live hints, and send the face frames while the scan runs, so the answer comes
sooner. They can take your app's colours: `PrismFaceCapture(PrismFaceTheme(...))` (see [Prism](#prism)). Nothing
else changes, and nothing to change in an app that does not use Prism.

- **Keep Prism's library at the add-on's version.** Do not declare `com.12id:prism-sdk-android` yourself. The
  add-on 0.6.0 does not run on Prism 1.6.0, and Gradle ranks `1.6.0-…` above `0.8.0-…`: a direct
  dependency on 1.6.0 would win and the scan would crash.

## Upgrading from 0.5.0

0.5.1 fixes the Prism add-on in minified (R8) release builds: they crashed when Prism's camera started,
because R8 renamed the logging library MediaPipe uses. The add-on now ships the keep rules. Use 0.5.1 with
Prism; nothing else changes.

## Upgrading from 0.4.x

0.5.0 adds a capture add-on for Prism face verification,
`com.12id:holder-sdk-android-biometrics-prism` (see [Prism](#prism)). The core SDK and the other add-ons are
unchanged: nothing to change in an app that does not use Prism.

## Upgrading from 0.3.x

0.4.0 adds credential revocation; there is nothing to change in an app that does not build `Credential`
objects itself:

- **`Credential.revocable`** and **`OneTwoId.credentialStatus(id)`** (see [No recovery; expiry and
  revocation](#no-recovery-expiry-and-revocation)). `Credential` gained a field, so code that constructs one
  (test fakes, usually) must be recompiled.
- **Revoked or suspended credentials are not offered** for a proof request, and the tails file a revocable
  credential needs is checked against the ledger's hash before it is used.

## Upgrading from 0.2.x

0.3.0 changes one thing you must act on, and one behaviour:

- **Pass `genesisPublicKeys`** (above). Without it `initialize` fails. Wallets already on the phone keep
  their data; the cached genesis file is downloaded again and checked with the new keys on the first
  start.
- **A refused request is sent again.** When the platform's edge answers `429 Too Many Requests`, the SDK
  waits the time it names (`Retry-After`, up to 10 s) and sends the request again, twice at most; before,
  the accepted offer or proof answer could be lost. A refused DIDComm message is now reported as a failed
  send instead of passing silently.
- **Proof requests that accept several credential versions work.** When an organisation's proof
  template accepts every version of a schema, 0.2.x offered only credentials of the newest version, so a
  user holding an older one could not answer ("no selection"). 0.3.0 offers a credential of any accepted
  version.

## Everyday calls

| Call | What it does |
|---|---|
| `connect(invitationUrl)` | Accepts an organisation's invitation (the URL behind its QR code). Completion arrives as `WalletEvent.ConnectionCompleted` |
| `connections()` | Pairwise connections with organisations |
| `pendingOffers()` / `acceptOffer(id)` / `declineOffer(id)` | Credential offers wait for the user. After `acceptOffer` the credential is stored automatically when it arrives (`WalletEvent.CredentialStored`) |
| `credentials()` / `credential(id)` | Stored credentials with their attributes and `expiresAtEpochSeconds` |
| `pendingProofRequests()` / `proofRequestOptions(id)` / `respondToProofRequest(id, selection)` / `declineProofRequest(id)` | Proof requests wait for the user. `proofRequestOptions` lists, per requested group, the stored credentials that can answer it; `ProofRequestOptions.defaultSelection()` picks the first of each. `WalletEvent.ProofSent` follows |
| `expectMessages(timeout = 30.seconds)` | Tells the wallet an offer or proof request is on its way, so it collects it within a second or two. Call it when your app asks your backend to start an exchange (below). Returns at once |
| `sync()` / `awaitDelivery()` | `sync()` collects messages queued at the mediator now; call it from your push handler (below), or for pull-to-refresh. `awaitDelivery()` waits for the wallet's follow-up checks, at the end of a push worker |
| `reset()` | Deletes the wallet, its key and the SDK state. Credentials are gone for good; organisations re-issue them |
| `events` / `addListener` | `WalletEvent`s: `OfferReceived`, `CredentialStored`, `ProofRequested`, `ProofSent`, `ConnectionCompleted`, `ExchangeFailed` |

Every call throws an `OneTwoIdException` subtype: `NotInitialized`, `WalletTokenRejected`,
`NetworkUnavailable`, `PlatformError`, `InvalidInvitation`, `MediatorUnavailable`,
`LedgerUnavailable`, `NotFound`, `InvalidSelection`, `WalletKeyLost`, `Internal`.

## Delivery: when the wallet collects messages

Messages for the wallet wait at 12id's mediator until the wallet asks for them. The wallet does **not**
poll on a timer: every message comes from something your backend or the organisation started, so the
wallet asks exactly when something can be there.

| When | What the wallet does |
|---|---|
| After `connect`, `acceptOffer` and `expectMessages` | Asks every second, then every two seconds, until the expected reply arrives (at most 30 s; `expectMessages` up to 120 s) |
| When the app comes to the foreground | Collects whatever is queued, once |
| On `sync()` (your push handler) | Collects whatever is queued, then checks three more times over the next 32 s |
| Otherwise | Nothing. An open, idle app sends no requests |

So:

- **Your app starts the exchange** (sign-in → your backend offers a credential; a payment → your
  backend requests a proof): call `expectMessages()` when the app asks your backend. The offer or
  request appears within a second or two. See [the recipe](#recipe-issue-at-sign-in-prove-before-an-action).
- **The organisation starts it on its own** (an offer after a back-office approval, a request from a
  kiosk or website): it arrives with your push, whether the app is open or not, or else the next time
  the app comes to the foreground.

**Push.** To deliver messages the organisation starts on its own:

1. The platform sends your backend a signed `wallet.sync_requested` webhook (`data.walletId`,
   `data.externalId`; at most one per wallet per 30 s). It can arrive while the app is open: treat it
   as "sync now", not "a credential arrived".
2. Your backend sends a silent (data-only) push to that installation with your own FCM setup. A
   data-only message needs no notification permission.
3. Your push handler calls `sync()`, then `awaitDelivery()`, from WorkManager expedited work so it
   survives the handler. `sync()` returns once the queue is empty; the wallet then checks again over
   the next 32 s, because a message queued right after this push gets no push of its own (the 30 s
   limit above), and `awaitDelivery()` keeps the work alive for that:

```kotlin
class SyncWorker(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {
    override suspend fun doWork(): Result {
        OneTwoId.initialize(applicationContext, MyApp.config)   // no-op when already open
        val result = OneTwoId.sync()                            // returns counts; drained=false on timeout
        OneTwoId.awaitDelivery()                                // the follow-up checks, at most ~32 s
        return Result.success()
    }
}

// FirebaseMessagingService
override fun onMessageReceived(message: RemoteMessage) {
    if (message.data["type"] == "wallet.sync_requested") {
        WorkManager.getInstance(this).enqueueUniqueWork("12id-sync", ExistingWorkPolicy.KEEP,
            OneTimeWorkRequestBuilder<SyncWorker>().setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST).build())
    }
}
```

`sync()` works from a process the push just started, using the configuration of the last `initialize`.
Two Android facts to know:

- An app the user **force-stopped** (Settings → Force stop, or some OEM "clean-up" tools) is in the
  stopped state and receives no push until the user opens it again. That is Android's rule, not the
  SDK's; the messages stay queued and are collected on the next launch.
- **Xiaomi/MIUI** additionally needs the app's "Autostart" permission to start a killed app for a push.
  Without it, delivery waits for the next launch as well.

**No push at all?** Messages the organisation starts on its own then arrive when the app next comes to
the foreground. If they must also appear while the app sits open, set
`OneTwoIdConfig(idlePollInterval = 30.seconds, …)` (at least 10 s): the wallet then also asks at that
interval while the app is in the foreground. It costs a request per interval for every open app, so
prefer push.

## Recipe: issue at sign-in, prove before an action

Everything runs without the user scanning a QR code or tapping "accept" in a 12id screen; your app
decides what to show.

**At sign-in** (once per installation):

1. Your backend creates the wallet (`POST /v1/wallets`, installation id as `Idempotency-Key`) and a
   connection invitation for this user (`POST /v1/connections/invitations` with `externalId` = your
   user id), and returns both the wallet token and the `invitationUrl` to the app.
2. The app connects and says an offer is coming:

   ```kotlin
   OneTwoId.connect(invitationUrl)
   OneTwoId.expectMessages(60.seconds)   // covers the connection, then your backend's offer
   ```

3. Your backend receives `connection.state_changed: completed` (with your `externalId`), stores the
   connection id for this user and installation, and calls `POST /v1/credentials/offer`.
4. The app receives `WalletEvent.OfferReceived`; show it, or accept it directly, with
   `acceptOffer(id)`. `WalletEvent.CredentialStored` follows, and your backend gets
   `credential.state_changed: done`.

On later sign-ins, skip the connect step: the wallet already holds the connection and the credential
(`credentials()`). A reinstall or a new phone is a new wallet: connect and issue again.

**Before an action** (e.g. a payment):

1. The app calls your backend's action endpoint and, at the same moment, `OneTwoId.expectMessages()`.
2. Your backend calls `POST /v1/proofs/request` with the user's stored connection id and a template.
3. The app receives `WalletEvent.ProofRequested`; answer with
   `respondToProofRequest(id, proofRequestOptions(id).defaultSelection())`, after a confirmation if
   you want the user to see what is shared.
4. Your backend receives `proof.state_changed: done` with `verified` and `disclosed` (or polls
   `GET /v1/proofs/{id}`) and allows the action.

```kotlin
OneTwoId.events.collect { event ->
    when (event) {
        is WalletEvent.OfferReceived -> OneTwoId.acceptOffer(event.offerId)
        is WalletEvent.ProofRequested -> {
            val selection = OneTwoId.proofRequestOptions(event.requestId).defaultSelection() ?: return@collect
            OneTwoId.respondToProofRequest(event.requestId, selection)
        }
        else -> Unit
    }
}
```

The proof request goes over the connection made at sign-in, so it can only be answered by that user's
wallet on that installation. If the organisation requires a face check, `verifyFace` comes first
(below) and shows a camera screen.

## Backups: exclude the wallet

The wallet's key lives in the Android Keystore and never leaves the device, so wallet files restored
onto another device (Auto Backup, device-to-device transfer) cannot be opened: the SDK reports
`WalletKeyLost` and the app must call `reset()`. Avoid the situation by excluding the wallet from
backups. The SDK's own state is already in `noBackupFilesDir`; add for the framework's files:

```xml
<!-- res/xml/data_extraction_rules.xml (Android 12+) -->
<data-extraction-rules>
    <cloud-backup>
        <exclude domain="file" path="wallet" />
        <exclude domain="sharedpref" path="aries-framework-kotlin.xml" />
    </cloud-backup>
    <device-transfer>
        <exclude domain="file" path="wallet" />
        <exclude domain="sharedpref" path="aries-framework-kotlin.xml" />
    </device-transfer>
</data-extraction-rules>
<!-- res/xml/backup_rules.xml (Android 11 and older): the same two excludes in <full-backup-content> -->
```

and reference both from `<application android:dataExtractionRules=… android:fullBackupContent=…>`.

## No recovery; expiry and revocation

- **A lost phone means a lost wallet.** There is no backup or export in this version: after a reinstall
  or a new device the app onboards a new wallet and organisations issue credentials again. Design your
  onboarding so re-issuance is one step for the user.
- **Every credential expires.** It carries an `expiresOn` date (`YYYYMMDD`, UTC) that every verifier
  checks, so it stops being accepted after that day. `Credential.expiresAtEpochSeconds` is the last second
  of it, and `Credential.isExpired()` tells you when to prompt for renewal. Attribute values are strings;
  see the platform guide for the encoding rules.
- **The organisation can revoke or suspend a credential** (SDK 0.4.0 and platform 0.12; `Credential.revocable`
  is true for those it can). Nothing arrives on the phone when it does: the credential stays in the wallet,
  and the wallet stops offering it for proof requests (`ProofRequestOptions` leaves it out). To show its
  state, call `OneTwoId.credentialStatus(id)`. It reads the ledger once and answers `Active`, `Revoked`
  (also for a suspended credential; a suspension can be lifted), `NotRevocable`, or `Unknown` when offline.
  ```kotlin
  when (OneTwoId.credentialStatus(credential.id)) {
      CredentialStatus.Revoked -> showBanner("Your bank has stopped this card")
      CredentialStatus.Unknown -> Unit // offline: try again later
      else -> Unit
  }
  ```
- **Tails files.** The first proof with a revocable credential downloads its registry's file (about
  2.4 MB per 10,000 credentials, once per registry) from the organisation's agent host, over the same
  certificate trust as the rest of the SDK. The SDK checks it against the hash on the ledger before using it.
  Earlier SDKs (0.3.0 and before) download it without that check, and cannot reach a Let's Encrypt host on
  Android 7.0: use 0.4.0 for revocable credentials.

## Biometric checks (face liveness + match)

Some organisations require a face check before they issue a credential or accept a proof: the user
proves they are live and match a reference photo the organisation holds. The SDK knows which offers and
requests need it; the camera screen comes from a **capture add-on** for the organisation's vendor.

**1. Add the add-on for your organisations' vendor** (one artifact per vendor, same version as the SDK):

```groovy
dependencies {
    implementation "com.12id:holder-sdk-android:0.7.0"
    implementation "com.12id:holder-sdk-android-biometrics-aws:0.7.0"   // AWS Rekognition Face Liveness
}

android {
    compileOptions {
        // Required by the AWS add-on (its Amplify dependencies use Java 8+ APIs).
        coreLibraryDesugaringEnabled true
    }
}
dependencies { coreLibraryDesugaring 'com.android.tools:desugar_jdk_libs:2.1.5' }
```

The AWS add-on adds about 8 MB to an arm64 release APK. It declares the `CAMERA` permission and asks
for it when the check starts. If your app also uses CameraX directly and fails to compile with
"Cannot access class 'ListenableFuture'", add `implementation 'com.google.guava:guava:33.3.1-android'`
(the add-on already brings it at runtime).

**2. Register it once**, next to `initialize`:

```kotlin
OneTwoId.registerCapture(AwsFaceLivenessCapture())
```

The organisation picks the AWS Face Liveness options in its console; the app passes no options.
- **Challenge with or without light flashes:** the platform sets this when it creates the session, so it works with every add-on version.
- **Skipping the start screen, using the back camera:** need the add-on 0.2.2 or later (it reports itself as `aws-rekognition@2`). Older add-ons ignore them and show the start screen with the front camera.

### Prism

For organisations on Prism face verification (often run on the organisation's own premises):

```groovy
dependencies {
    implementation "com.12id:holder-sdk-android-biometrics-prism:0.7.0"   // brings com.12id:prism-sdk-android
}
```

```kotlin
OneTwoId.registerCapture(PrismFaceCapture())
```

- **Your app's look (0.6.0 and later).** Prism's screens carry no product name. Pass your colours, and a font if
  you have one; any value left out keeps Prism's own. `theme` can also be set later, for example when the user
  picks a look; each scan uses the theme set when it starts.

  ```kotlin
  val prism = PrismFaceCapture(PrismFaceTheme(primary = 0xFF0A8A78.toInt(), onPrimary = Color.WHITE, font = R.font.brand))
  OneTwoId.registerCapture(prism)
  ```

- **The platform opens each Prism session** with the organisation's reference photo and gives the add-on
  only a session token for that one scan and Prism's address. Your app holds no Prism credential and never
  sees the photo. What Prism's screens report on the phone is not used: the platform reads the result from
  Prism itself.
- **Requirements:** minSdk 24 and AGP 8 (Prism's SDK is Java 17 bytecode). The scan runs on arm64 and
  armeabi-v7a phones; MediaPipe has no x86_64 library, so it does not run on x86_64 emulators.
- **Size:** about 17 MB on an arm64 release APK (MediaPipe's native library, 14 MB, and Prism's 3.3 MB face
  model).
- **Network:** the frames go to Prism during the scan, about 1 MB a second for the 10 seconds or so it lasts.
  If the connection drops, they are sent at the end and the customer does not scan again.
- **Blue-light filters** (Night Light, Eye comfort shield, Reading mode) weaken the colour flash Prism uses,
  and no app can turn them off. If scans fail on one phone only, ask about them first.
- **Minified builds:** the add-on brings its own R8 rules, including what MediaPipe needs (0.5.1 and later; 0.5.0
  crashed in minified apps when the camera started).
- **Three lines for your app's manifest.** Prism's SDK declares the back camera as required, a debugging
  screen, and a `FileProvider` that shares collected face frames. None belongs in a released app, and only
  the app's own manifest can remove them cleanly (a library cannot: it leaves a bare provider behind that
  crashes the app at start):

  ```xml
  <manifest xmlns:android="http://schemas.android.com/apk/res/android"
      xmlns:tools="http://schemas.android.com/tools">
      <!-- The face scan uses the front camera; without this, Play hides the app from phones with no back camera. -->
      <uses-feature android:name="android.hardware.camera" android:required="false" tools:replace="android:required" />
      <application>
          <activity android:name="com.prismid.sdk.diag.LayerBenchActivity" tools:node="remove" />
          <provider
              android:name="androidx.core.content.FileProvider"
              android:authorities="${applicationId}.prismid.datasets"
              tools:node="remove" />
      </application>
  </manifest>
  ```

  **If your app declares `androidx.core.content.FileProvider` itself,** the manifest merger joins Prism's
  provider with yours (they share a class name) and the build fails on `android:authorities`. Declare your
  own provider as a subclass instead (`class AppFileProvider : FileProvider()`, the usual practice), then
  remove Prism's as above.

**3. Check before accepting.** `CredentialOffer.biometric` and `ProofRequest.biometric` are set when a
check is required:

```kotlin
val offer = OneTwoId.pendingOffers().first()
if (offer.biometric?.status == BiometricStatus.Pending) {
    when (val outcome = OneTwoId.verifyFace(activity, offer.id)) {   // shows the vendor's screen
        BiometricOutcome.Passed -> OneTwoId.acceptOffer(offer.id)
        is BiometricOutcome.Failed -> showRetry(outcome.attemptsRemaining)
        BiometricOutcome.Locked -> showCancelled()                   // the organisation cancels the exchange
    }
} else {
    OneTwoId.acceptOffer(offer.id)
}
```

Proof requests work the same way with `respondToProofRequest`. Each `verifyFace` call uses one attempt.
`acceptOffer` / `respondToProofRequest` throw `BiometricRequired` while the check has not passed. That
is a convenience: the platform itself holds the credential (or withholds the proof result from the
organisation) until the check passes, whatever the app does.

| Exception | Meaning |
|---|---|
| `BiometricRequired` | Call `verifyFace` first |
| `BiometricCaptureUnavailable(provider)` | Your app does not include the add-on for this organisation's vendor |
| `BiometricCancelled` | The user left the capture screen |
| `BiometricFailed` | No attempts left, or the check expired |

**Switching vendor** is the organisation's decision, but your app must ship the new add-on first. The
organisation's console shows how many of your installations report each add-on.

The SDK never sees the result or any image: the vendor streams to the organisation's own vendor
account, and the platform reads the result from there.

## Sample app

`sdk-android/sample/` is a complete example: `SampleApp` (initialise + token provider),
`CustomerBackend` (stand-in for your backend), `SyncWorker` (push path), Compose screens for
connecting (paste or scan a QR), offers, credentials and proof requests. Its debug build also has
adb-driven test hooks, which 12iD uses for its end-to-end tests; they are not part of the SDK.
