import UIKit

/**
 The 1·2 iD holder wallet. Call ``initialize(_:)`` when your app starts (it is idempotent), then use the other functions.
 All of them can be called from any thread and do their work in the background.

 Errors are ``OneTwoIdError``; a function whose task was cancelled throws `CancellationError`.
*/
public enum OneTwoId {
    private static let core = WalletCore()

    /// Current wallet state.
    public static var state: WalletState { core.walletState }

    /// The wallet state now and each time it changes. Every read of this property is a new stream.
    public static var states: AsyncStream<WalletState> { core.states }

    /// Wallet events from now on. Every read of this property is a new stream.
    public static var events: AsyncStream<WalletEvent> { core.events }

    /// Registers a listener, called on a background thread. The wallet does not keep it alive.
    public static func addListener(_ listener: WalletListener) {
        core.addListener(listener)
    }

    public static func removeListener(_ listener: WalletListener) {
        core.removeListener(listener)
    }

    /// Registers a face-capture add-on. Call it next to ``initialize(_:)``; one add-on per provider.
    public static func registerCapture(_ capture: BiometricCapture) {
        core.registerCapture(capture)
    }

    /// Opens the wallet: on first launch creates it, fetches the ledger genesis and connects to the mediator through this
    /// installation's single-use invitation. Later launches reuse all of that.
    public static func initialize(_ config: OneTwoIdConfig) async throws {
        try await core.initialize(config)
    }

    /// Accepts an organisation's connection invitation (the `?oob=` / `?c_i=` URL or its QR payload). The wallet then polls
    /// briefly for the organisation's answer (``WalletEvent/connectionCompleted(connectionId:)``).
    @discardableResult
    public static func connect(_ invitationUrl: String) async throws -> Connection {
        return try await core.connect(invitationUrl)
    }

    /// Connections with organisations (the mediator connection is not listed).
    public static func connections() async throws -> [Connection] {
        return try await core.connections()
    }

    public static func credentials() async throws -> [Credential] {
        return try await core.credentials()
    }

    public static func credential(_ id: String) async throws -> Credential? {
        return try await core.credential(id)
    }

    /// Whether the organisation has revoked or suspended the credential, read from the ledger now (one request). A revoked
    /// credential stays in the wallet; proof requests simply stop offering it. Offline: ``CredentialStatus/unknown``.
    public static func credentialStatus(_ id: String) async throws -> CredentialStatus {
        return try await core.credentialStatus(id)
    }

    /// Offers waiting for an answer, oldest first.
    public static func pendingOffers() async throws -> [CredentialOffer] {
        return try await core.pendingOffers()
    }

    /**
     Requests the credential; it is stored when the organisation issues it
     (``WalletEvent/credentialStored(offerId:credentialId:)``).

     When the request cannot be sent (``OneTwoIdError/networkUnavailable(underlying:)``) the offer stays pending: call this
     again. The organisation may have received it all the same; the credential then arrives without another call.
    */
    public static func acceptOffer(_ id: String) async throws {
        try await core.acceptOffer(id)
    }

    /// Declines the offer. It stays pending when the organisation could not be told
    /// (``OneTwoIdError/networkUnavailable(underlying:)``).
    public static func declineOffer(_ id: String) async throws {
        try await core.declineOffer(id)
    }

    /// Proof requests waiting for an answer, oldest first.
    public static func pendingProofRequests() async throws -> [ProofRequest] {
        return try await core.pendingProofRequests()
    }

    /// The stored credentials that can answer each group of the request.
    public static func proofRequestOptions(_ id: String) async throws -> ProofRequestOptions {
        return try await core.proofRequestOptions(id)
    }

    /**
     Sends a proof built from the chosen credentials (``WalletEvent/proofSent(requestId:)``).

     When it cannot be sent (``OneTwoIdError/networkUnavailable(underlying:)``) the request stays pending: call this again. The
     organisation may have received it all the same; the request then leaves the list without another call.
    */
    public static func respondToProofRequest(_ id: String, selection: ProofSelection) async throws {
        try await core.respondToProofRequest(id, selection: selection)
    }

    /// Declines the request. It stays pending when the organisation could not be told
    /// (``OneTwoIdError/networkUnavailable(underlying:)``).
    public static func declineProofRequest(_ id: String) async throws {
        try await core.declineProofRequest(id)
    }

    /// The face check the organisation requires for this offer or proof request, or `nil` when none is required. Asks the
    /// platform, so it needs the network.
    public static func biometricRequirement(_ exchangeId: String) async throws -> BiometricRequirement? {
        return try await core.biometricRequirement(exchangeId)
    }

    /**
     Runs the face check for an offer or proof request: starts a session on the platform, shows the registered capture add-on's
     screen, and returns the platform's decision. Each call uses one attempt. On ``BiometricOutcome/passed``, call
     ``acceptOffer(_:)`` or ``respondToProofRequest(_:selection:)``.

     The add-on presents its camera screen on `viewController` and asks for the camera permission.
    */
    public static func verifyFace(from viewController: UIViewController, exchangeId: String) async throws -> BiometricOutcome {
        return try await core.verifyFace(from: viewController, exchangeId: exchangeId)
    }

    /**
     Tells the wallet a message is on its way, so it polls the mediator until the first offer or proof request arrives, or for
     at most `timeout` seconds (capped at 120). Call it when your app asks your backend to start an exchange, e.g. right after
     sign-in (your backend then offers a credential) or before an action your backend guards with a proof request. Returns at
     once.

     Without it, a message the organisation sends while the app is open arrives with your push (``sync(timeout:)``) or the next
     time the app comes to the foreground: the wallet does not poll while idle unless ``OneTwoIdConfig/idlePollInterval`` is set.
    */
    public static func expectMessages(timeout: TimeInterval = 30) throws {
        try core.expectMessages(timeout: timeout)
    }

    /**
     Collects messages queued at the mediator now. Call it from your push handler when your backend receives
     `wallet.sync_requested`. Opens the wallet first if it is not open, using the configuration of the last
     ``initialize(_:)`` call in this process.

     Returns when the queue is empty. The wallet then checks the mediator three more times in the next 32 seconds, because the
     platform sends at most one `wallet.sync_requested` per wallet every 30 seconds. Call ``awaitDelivery(timeout:)`` before
     you tell iOS that the push is handled, so the app keeps running for them.
    */
    @discardableResult
    public static func sync(timeout: TimeInterval = 20) async throws -> SyncResult {
        return try await core.sync(timeout: timeout)
    }

    /**
     Waits until the wallet's follow-up polls have finished (the checks after ``sync(timeout:)`` and any open window of
     ``connect(_:)``, ``acceptOffer(_:)``, ``respondToProofRequest(_:selection:)`` or ``expectMessages(timeout:)``), or for at
     most `timeout` seconds. Call it at the end of your push handler. iOS gives a push about 30 seconds in all; what is left
     then arrives the next time the app opens. Returns at once when nothing is running or the wallet is not open.
    */
    public static func awaitDelivery(timeout: TimeInterval = 22) async {
        await core.awaitDelivery(timeout: timeout)
    }

    /// Deletes the wallet, its key and all SDK state. A lost wallet is not recovered; organisations re-issue. The next
    /// ``initialize(_:)`` onboards a new wallet.
    public static func reset() async throws {
        try await core.reset()
    }
}
