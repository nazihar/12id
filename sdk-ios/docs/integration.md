# 12id iOS SDK: integration guide

The SDK (module `OneTwoIdSDK`, main type `OneTwoId`) turns your iOS app into the holder of credentials issued through the
12id platform. Your backend talks to the platform API (`services/platform-api/docs/api.md`). The SDK talks to it only for
the ledger configuration and its mediator invitation; everything else runs over DIDComm between the wallet on the phone,
the mediator and the organisations. No credential or key ever leaves the device.

It has the same functions, events and errors as the [Android SDK](../../sdk-android/docs/integration.md).

## Requirements

| | |
|---|---|
| iOS | 15.0 or later, iPhone and Simulator |
| Xcode | 27 or later, Swift 5 or 6 language mode. Every SDK call that does work is `async` |
| Size | about 11 MB added to the download |
| Push | strongly recommended: your backend receives `wallet.sync_requested` and pushes the app, which calls `OneTwoId.sync()`. Without push, messages an organisation sends on its own arrive the next time the app opens (see [Delivery](#delivery-when-the-wallet-collects-messages)) |

The SDK is one prebuilt framework, added as a Swift package in Xcode (File → Add Package Dependencies). It brings no other
packages and includes its own privacy manifest.

## Initialise once

```swift
import OneTwoIdSDK

final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        application.registerForRemoteNotifications()   // for silent pushes; asks the user nothing
        Task { try? await Wallet.open() }
        return true
    }
}

enum Wallet {
    static func open() async throws {
        try await OneTwoId.initialize(OneTwoIdConfig(
            apiBaseUrl: "https://api.12id.example",
            label: "Acme Wallet",                       // what organisations see; fixed at first launch
            logSink: { level, message, error in MyLog.write(level, message, error) },
            genesisPublicKeys: ["RWQ…"],                // your 12id environment's genesis keys; see below
            walletTokenProvider: { try await MyBackend.walletToken(installationId) }))
    }
}
```

- **`initialize` is idempotent** and safe to call from anywhere. It opens the wallet. On the first launch it creates it, fetches
  the ledger genesis and connects to the mediator.
- **`apiBaseUrl` must be https.** The Simulator also accepts `http://`, for a platform on your own machine.
- **`logSink` receives info and above by default.** Set `minLogLevel: .debug` only while diagnosing, never in a release build:
  debug lines carry the contents of messages, and a sink usually ends up in a crash reporter.
- **Wallet token.** Your backend creates one wallet per app installation with `POST /v1/wallets`, sending the app's
  installation id (a UUID you generate once and keep in `UserDefaults`, not in the keychain, which survives an uninstall) as
  `Idempotency-Key`, and returns `walletToken` to the app. Keep the wallet id and the token on your backend and return the
  same token each time. The SDK asks again only when the platform rejects the token; your backend then issues a new one
  with `POST /v1/wallets/{id}/token`. The app never holds a platform API key.
- **Observe the state** with `for await state in OneTwoId.states`: `.uninitialized`, `.initializing`, `.ready`, `.failed(error)`.

## Genesis trust

The genesis file tells the wallet which ledger nodes to trust. The SDK accepts it only when it is signed with a key your app
names in `genesisPublicKeys`: minisign public keys, the `RW…` line of a `.pub` file. One valid signature is enough. Pass the
keys of the 12id environment your app uses, the backup key too. A wrong key shows as `.failed(.ledgerUnavailable)`.

**A self-hosted platform with its own certificate authority.** iOS trusts a private CA only when its certificate is installed on
the phone, usually by the organisation's device management. An app cannot add one for the SDK's connections, so for customers'
own phones use publicly trusted certificates.

## Everyday calls

| Call | What it does |
|---|---|
| `connect(_ invitationUrl)` | Accepts an organisation's invitation (the URL behind its QR code). Completion arrives as `.connectionCompleted` |
| `connections()` | Connections with organisations |
| `pendingOffers()`, `acceptOffer(_:)`, `declineOffer(_:)` | Offers wait for the user. After `acceptOffer` the credential is stored when it arrives (`.credentialStored`) |
| `credentials()`, `credential(_:)` | Stored credentials with their attributes and `expiresAt` |
| `credentialStatus(_:)` | Whether the organisation has revoked or suspended it, read from the ledger now |
| `pendingProofRequests()`, `proofRequestOptions(_:)`, `respondToProofRequest(_:selection:)`, `declineProofRequest(_:)` | Proof requests wait for the user. The options list the stored credentials that can answer each group; `defaultSelection()` picks the first of each. `.proofSent` follows |
| `expectMessages(timeout:)` | Tells the wallet that an offer or proof request is on its way, so it arrives within a second or two |
| `sync(timeout:)`, `awaitDelivery(timeout:)` | Collects queued messages now; waits for the follow-up checks. For your push handler |
| `reset()` | Deletes the wallet, its key and the SDK's state. Organisations issue credentials again |
| `events`, `addListener(_:)` | `WalletEvent`s. The SDK does not keep a listener alive: hold on to it |

Every error is a `OneTwoIdError`; a cancelled task throws `CancellationError`.

A later version may add errors, events and statuses. End a `switch` over `OneTwoIdError`, `WalletEvent`, `CredentialStatus` or
`BiometricStatus` with `default` or `@unknown default`. `WalletState`, `ConnectionStatus` and `BiometricOutcome` will not grow.

**A failed send loses nothing.** When `acceptOffer`, `declineOffer`, `respondToProofRequest` or `declineProofRequest` throws
`.networkUnavailable`, the offer or request is still pending: let the user try again. The organisation may have received the
answer all the same. The credential then arrives, or the request leaves the list, without a second try.

## Delivery: when the wallet collects messages

Messages wait at 12id's mediator until the wallet asks for them. The wallet does not poll on a timer.

| When | What the wallet does |
|---|---|
| After `connect`, `acceptOffer`, `respondToProofRequest` and `expectMessages` | Asks every second or two until the expected reply arrives (at most 30 s; `expectMessages` up to 120 s) |
| When the app comes to the foreground | Collects whatever is queued, once |
| On `sync()` (your push handler) | Collects whatever is queued, then checks again for a while |
| Otherwise | Nothing |

- **Your app starts the exchange** (sign-in, then your backend offers a credential; a payment, then it requests a proof): call
  `expectMessages()` when the app asks your backend.
- **The organisation starts it:** it arrives with your push, or else the next time the app opens.

### Push

1. The platform sends your backend a signed `wallet.sync_requested` webhook, at most one per wallet per 30 s.
2. Your backend sends a push to that installation with your own Apple push key.
3. Your push handler calls `sync()`, then `awaitDelivery()`:

```swift
func application(
    _ application: UIApplication,
    didReceiveRemoteNotification userInfo: [AnyHashable: Any],
    fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void) {

    guard userInfo["type"] as? String == "wallet.sync_requested" else {
        return completionHandler(.noData)
    }
    Task {
        do {
            try await Wallet.open()               // does nothing when it is already open
            try await OneTwoId.sync()
            await OneTwoId.awaitDelivery()        // iOS suspends the app once the push is reported as handled
            completionHandler(.newData)
        } catch {
            completionHandler(.failed)
        }
    }
}
```

In Xcode, add the capabilities **Push Notifications** and **Background Modes → Remote notifications**.

**Send a visible push for anything the user must act on.** iOS treats silent pushes as low priority: it delays them, limits how
many it delivers, and delivers none after the user has swiped the app away in the app switcher. A push with a text and
`content-available` does both: the user sees it at once, and the app collects the message when iOS allows it, or when it opens.

```json
{
  "aps": { "alert": { "title": "Acme Bank", "body": "You have a new message in your wallet" }, "content-available": 1 },
  "type": "wallet.sync_requested"
}
```

A visible push needs the user's permission (`UNUserNotificationCenter.requestAuthorization`). `wallet.sync_requested` means
"sync now", not "a credential arrived": keep the text general.

**No push at all?** Set `idlePollInterval` (at least 10 s) if messages must also appear while the app sits open. It costs a
request per interval for every open app, so prefer push.

## Recipe: issue at sign-in, prove before an action

**At sign-in**, once per installation:

1. Your backend creates the wallet and a connection invitation for this user (`POST /v1/connections/invitations`, with
   `externalId` set to your user id), and returns the wallet token and the `invitationUrl`.
2. The app connects and says an offer is coming:

   ```swift
   try await OneTwoId.connect(invitationUrl)
   try OneTwoId.expectMessages(timeout: 60)   // covers the connection, then your backend's offer
   ```

3. Your backend receives `connection.state_changed: completed`, stores the connection id for this user and installation, and
   calls `POST /v1/credentials/offer`.
4. The app receives `.offerReceived`; show the offer or accept it directly. Your backend gets
   `credential.state_changed: done`.

**Before an action**, such as a payment: the app calls your backend and, at the same moment, `expectMessages()`. Your backend
calls `POST /v1/proofs/request` with the stored connection id. The app answers `.proofRequested`, and your backend receives
`proof.state_changed: done` with `verified` and `disclosed`.

```swift
for await event in OneTwoId.events {
    switch event {
    case .offerReceived(let id):
        try? await OneTwoId.acceptOffer(id)
    case .proofRequested(let id):
        if let selection = try? await OneTwoId.proofRequestOptions(id).defaultSelection() {
            try? await OneTwoId.respondToProofRequest(id, selection: selection)
        }
    default:
        break
    }
}
```

## Storage, backups and loss

- **Everything is in `Application Support/OneTwoId`**, outside iCloud and computer backups. There is nothing to configure.
- **The wallet's key is protected by the phone's Secure Enclave** and works on that phone only. The wallet can be opened after
  the first unlock since a restart, so a push also works while the phone is locked.
- **A lost phone, or an uninstalled app, means a lost wallet.** There is no backup or export. Design your onboarding so that
  issuing again is one step. `.walletKeyLost` means the key cannot be read any more: call `reset()` and onboard again. Never call
  `reset()` for another error.

## Expiry and revocation

- **Every credential expires.** `expiresAt` is the last second, in UTC, of its last valid day; `isExpired()` tells you when to ask
  for a renewal. Show the date in UTC: in a time zone east of it, that moment already falls on the next day.
- **The organisation can revoke or suspend a credential.** Nothing arrives on the phone. The credential stays in the wallet and is
  no longer offered for proof requests. `credentialStatus(_:)` answers `.active`, `.revoked` (also while suspended),
  `.notRevocable`, or `.unknown` when offline.

## Face checks

Some organisations require a face check before they issue a credential or accept a proof. `CredentialOffer.biometric` and
`ProofRequest.biometric` are then set, and accepting throws `.biometricRequired`. The camera screen comes from a capture add-on.
**There is no add-on for iOS yet**, so an app cannot pass such a check: tell the user to use another channel.

## Sample app

`sdk-ios/sample/` is a complete example: `SampleApp` (start, token provider, push), `CustomerBackend` (stand-in for your
backend), and screens for connecting, offers, credentials and proof requests. Its debug build also has the hooks 12iD uses for
its end-to-end tests; they are not part of the SDK.
