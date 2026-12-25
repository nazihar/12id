import UIKit
import XCTest
@testable import AriesFramework
@testable import OneTwoIdSDK

/// The whole SDK against an in-memory mediator, issuer and platform: what an app sees, from the first start to a reset.
final class WalletCoreTest: XCTestCase {
    /// Keeps the key as it is; can stop knowing it, or give back another one.
    private final class FakeKeyWrapper: KeyWrapper, @unchecked Sendable {
        enum Mode { case works, lost, wrongKey }

        let mode = Locked(Mode.works)

        func wrap(_ plain: Data) throws -> Data { plain }

        func unwrap(_ wrapped: Data) throws -> Data {
            switch mode.withValue({ $0 }) {
            case .works: return wrapped
            case .lost: throw CocoaError(.coderInvalidValue)
            case .wrongKey: return Data(try Agent.generateWalletKey().utf8)
            }
        }
    }

    /// An app in the background, until a test brings it to the front.
    private final class FakeLifecycle: AppLifecycle, @unchecked Sendable {
        private struct Observation: LifecycleObservation {
            func stop() {}
        }

        let onForeground = Locked<(@Sendable () -> Void)?>(nil)

        @MainActor
        func observe(onForeground: @escaping @Sendable () -> Void, onBackground: @escaping @Sendable () -> Void) -> LifecycleObservation {
            self.onForeground.withValue { $0 = onForeground }
            return Observation()
        }
    }

    private final class Recorder: WalletListener {
        let events = Locked([WalletEvent]())

        func onEvent(_ event: WalletEvent) {
            events.withValue { $0.append(event) }
        }
    }

    private final class FakeCapture: BiometricCapture {
        let provider = "mock"
        let version = 1

        func capture(from viewController: UIViewController, session: CaptureSession) async throws -> CaptureOutput {
            return CaptureOutput(clientOutputJson: session.clientConfigJson)
        }
    }

    private let genesis = Data(#"{"txn":{}}"#.utf8)
    private let signer = TestMinisign()
    private let keyWrapper = FakeKeyWrapper()
    private let lifecycle = FakeLifecycle()
    private let recorder = Recorder()
    private var directory: URL!
    private var network: TestNetwork!
    private var core: WalletCore!

    override func setUp() async throws {
        try await super.setUp()
        FakePlatform.reset()
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("wallet-\(UUID().uuidString)")
        network = try await TestNetwork(directory: directory)
        FakePlatform.route("/v1/ledger", .init(200, """
            {"indyNamespace":"12id","genesis":{"url":"\(FakePlatform.url)/genesis","sha256":"\(GenesisCache.sha256(genesis))",
             "signatureUrl":"\(FakePlatform.url)/genesis.minisig"}}
            """))
        FakePlatform.route("/genesis", .init(data: genesis))
        FakePlatform.route("/genesis.minisig", .init(200, try signer.sign(genesis)))
        FakePlatform.route("/v1/wallet/biometric-requirements", .init(200, #"{"requirements":[]}"#))
        try await offerMediatorInvitation()
        core = makeCore()
    }

    override func tearDown() async throws {
        try? await core?.reset()
        await network?.close()
        try? FileManager.default.removeItem(at: directory)
        try await super.tearDown()
    }

    private func offerMediatorInvitation() async throws {
        FakePlatform.route("/v1/wallet/mediator-invitation", .init(200, #"{"invitationUrl":"\#(try await network.mediatorInvitation())"}"#))
    }

    /// The wallet as a new process sees it: only its folder is kept.
    private func makeCore() -> WalletCore {
        let core = WalletCore(
            store: SdkStore(directory: directory.appendingPathComponent("sdk")),
            keyWrapper: keyWrapper,
            lifecycle: lifecycle,
            http: FakePlatform.http,
            makeAgent: { [network] in network!.makeWalletAgent($0) })
        core.addListener(recorder)
        return core
    }

    private var config: OneTwoIdConfig {
        return OneTwoIdConfig(
            apiBaseUrl: FakePlatform.url,
            label: "Ada's phone",
            logSink: { level, message, error in print("[\(level)] \(message) \(error.map { "\($0)" } ?? "")") },
            genesisPublicKeys: [signer.publicKey]) { "t1" }
    }

    private func waitForEvent(_ name: String, line: UInt = #line, _ matches: @escaping (WalletEvent) -> Bool) async throws -> WalletEvent {
        _ = try await AsyncWaiter.wait(timeout: 15) { [recorder] in recorder.events.withValue { $0.contains(where: matches) } }
        return try XCTUnwrap(recorder.events.withValue { $0.last(where: matches) }, "no \(name)", line: line)
    }

    private func connect() async throws {
        try await core.initialize(config)
        let connection = try await core.connect(try await network.issuerInvitation())
        XCTAssertEqual(connection.label, "Acme")
        _ = try await waitForEvent("connectionCompleted") { $0 == .connectionCompleted(connectionId: connection.id) }
    }

    private func receiveOffer(_ credDefId: String) async throws -> String {
        try core.expectMessages(timeout: 30)
        try await network.offer(credDefId, ["name": "Ada", "expiresOn": "20991231"])
        guard case .offerReceived(let id) = try await waitForEvent("offerReceived", { if case .offerReceived = $0 { return true } else { return false } }) else {
            return ""
        }
        return id
    }

    private func waitForCredential(_ offerId: String) async throws -> String {
        let event = try await waitForEvent("credentialStored") { if case .credentialStored(offerId, _) = $0 { return true } else { return false } }
        guard case .credentialStored(_, let credentialId) = event else {
            return ""
        }
        return credentialId
    }

    private func isNetworkUnavailable(_ error: OneTwoIdError) -> Bool {
        if case .networkUnavailable = error { return true }
        return false
    }

    private func isWalletKeyLost(_ error: OneTwoIdError) -> Bool {
        if case .walletKeyLost = error { return true }
        return false
    }

    // MARK: Tests

    func testACardIsReceivedShownAndSharedAndSurvivesARestart() async throws {
        try await connect()
        let connections = try await core.connections()
        XCTAssertEqual(connections.map { $0.status }, [.connected])

        let credDefId = try await network.publishCredentialDefinition(["name", "expiresOn"])
        let offerId = try await receiveOffer(credDefId)
        let offers = try await core.pendingOffers()
        XCTAssertEqual(offers.map { $0.id }, [offerId])
        XCTAssertEqual(offers.first?.connectionLabel, "Acme")
        XCTAssertEqual(offers.first?.credentialDefinitionId, credDefId)
        XCTAssertEqual(offers.first?.attributes, ["name": "Ada", "expiresOn": "20991231"])

        try await core.acceptOffer(offerId)
        let credentialId = try await waitForCredential(offerId)
        let stored = try await core.credential(credentialId)
        XCTAssertEqual(stored?.attributes["name"], "Ada")
        XCTAssertEqual(stored?.expiresAt?.timeIntervalSince1970, 4_102_444_799)
        XCTAssertEqual(stored?.isExpired(), false)
        let status = try await core.credentialStatus(credentialId)
        XCTAssertEqual(status, .notRevocable)
        let left = try await core.pendingOffers()
        XCTAssertTrue(left.isEmpty)

        // The app was closed; the push for the proof request opens the wallet, without the platform.
        await core.close()
        try await FakePlatform.whileUnreachable {
            core = makeCore()
            try await core.initialize(config)
        }
        let kept = try await core.credentials()
        XCTAssertEqual(kept.map { $0.id }, [credentialId])

        let proofId = try await network.requestProof(credDefId, attribute: "name")
        let result = try await core.sync(timeout: 20)
        XCTAssertEqual(result, SyncResult(offersReceived: 0, proofRequestsReceived: 1, credentialsStored: 0, drained: true))
        let requests = try await core.pendingProofRequests()
        let request = try XCTUnwrap(requests.first)
        XCTAssertEqual(request.attributeGroups, [RequestedAttributeGroup(key: "who", attributeNames: ["name"])])
        let options = try await core.proofRequestOptions(request.id)
        XCTAssertEqual(options.attributeGroups["who"]?.map { $0.credentialId }, [credentialId])

        try await core.respondToProofRequest(request.id, selection: try XCTUnwrap(options.defaultSelection()))
        _ = try await waitForEvent("proofSent") { $0 == .proofSent(requestId: request.id) }
        let verified = try await AsyncWaiter.wait(timeout: 10) { [network] in try await network!.proof(proofId).state == .Done }
        XCTAssertTrue(verified)
        let proof = try await network.proof(proofId)
        XCTAssertEqual(proof.isVerified, true)
        let open = try await core.pendingProofRequests()
        XCTAssertTrue(open.isEmpty)
    }

    func testAnAnswerThatCannotBeSentKeepsTheItemPending() async throws {
        try await connect()
        let offerId = try await receiveOffer(try await network.publishCredentialDefinition(["name", "expiresOn"]))

        network.setDown(TestNetwork.issuerEndpoint, true)
        await assertThrows("networkUnavailable", { try await core.acceptOffer(offerId) }, isNetworkUnavailable)
        await assertThrows("networkUnavailable", { try await core.declineOffer(offerId) }, isNetworkUnavailable)
        let pending = try await core.pendingOffers()
        XCTAssertEqual(pending.map { $0.id }, [offerId])

        network.setDown(TestNetwork.issuerEndpoint, false)
        // Two taps: the second waits, and finds the offer answered.
        async let first: Void = core.acceptOffer(offerId)
        async let second: Void = core.acceptOffer(offerId)
        var refused = 0
        do { try await first } catch OneTwoIdError.notFound { refused += 1 }
        do { try await second } catch OneTwoIdError.notFound { refused += 1 }
        XCTAssertEqual(refused, 1)
        _ = try await waitForCredential(offerId)
        let credentials = try await core.credentials()
        XCTAssertEqual(credentials.count, 1)
    }

    func testADeclinedOfferIsGone() async throws {
        try await connect()
        let offerId = try await receiveOffer(try await network.publishCredentialDefinition(["name", "expiresOn"]))
        try await core.declineOffer(offerId)
        let pending = try await core.pendingOffers()
        XCTAssertTrue(pending.isEmpty)
        await assertThrows("notFound", { try await core.acceptOffer(offerId) }) {
            if case .notFound(offerId) = $0 { return true }
            return false
        }
    }

    func testComingToTheForegroundCollectsWhatIsQueued() async throws {
        try await connect()
        let credDefId = try await network.publishCredentialDefinition(["name", "expiresOn"])
        await core.awaitDelivery(timeout: 40)
        try await network.offer(credDefId, ["name": "Ada", "expiresOn": "20991231"])
        lifecycle.onForeground.withValue { $0 }?()
        _ = try await waitForEvent("offerReceived") { if case .offerReceived = $0 { return true } else { return false } }
        XCTAssertEqual(network.queued, 0)
    }

    func testARequiredFaceCheckComesFirst() async throws {
        try await connect()
        let offerId = try await receiveOffer(try await network.publishCredentialDefinition(["name", "expiresOn"]))
        let exchange = try await network.issuer.credentialExchangeRepository.query().first
        let threadId = try XCTUnwrap(exchange?.threadId)
        func requirement(_ status: String) -> FakePlatform.Answer {
            return .init(200, """
                {"requirements":[{"threadId":"\(threadId)","recordType":"credential","status":"\(status)","attemptsRemaining":3,
                 "captureProvider":"mock","expiresAt":"2099-01-01T00:00:00.000Z"}]}
                """)
        }
        FakePlatform.route("/v1/wallet/biometric-requirements", requirement("pending"))
        let offers = try await core.pendingOffers()
        XCTAssertEqual(offers.first?.biometric?.status, .pending)
        await assertThrows("biometricRequired", { try await core.acceptOffer(offerId) }) {
            if case .biometricRequired(offerId) = $0 { return true }
            return false
        }
        let screen = await UIViewController()
        await assertThrows("biometricCaptureUnavailable", { try await core.verifyFace(from: screen, exchangeId: offerId) }) {
            if case .biometricCaptureUnavailable("mock") = $0 { return true }
            return false
        }

        core.registerCapture(FakeCapture())
        FakePlatform.route("/v1/wallet/biometric-sessions", .init(201, #"{"sessionId":"s1","provider":"mock","clientConfig":{"a":1},"attempt":1,"attemptsRemaining":2}"#))
        FakePlatform.route("/v1/wallet/biometric-sessions/s1/complete", .init(200, #"{"outcome":"passed","attemptsRemaining":2}"#))
        let outcome = try await core.verifyFace(from: screen, exchangeId: offerId)
        XCTAssertEqual(outcome, .passed)
        XCTAssertEqual(FakePlatform.requests.last?.body, #"{"clientOutput":{"a":1}}"#)

        FakePlatform.route("/v1/wallet/biometric-requirements", requirement("passed"))
        try await core.acceptOffer(offerId)
        _ = try await waitForCredential(offerId)
    }

    /// The proof is built before the platform has answered; it must not leave.
    func testAProofThatNeedsAFaceCheckIsNotSent() async throws {
        try await connect()
        let credDefId = try await network.publishCredentialDefinition(["name", "expiresOn"])
        let offerId = try await receiveOffer(credDefId)
        try await core.acceptOffer(offerId)
        _ = try await waitForCredential(offerId)
        let proofId = try await network.requestProof(credDefId, attribute: "name")
        let threadId = try await network.proof(proofId).threadId
        _ = try await core.sync(timeout: 20)

        func requirement(_ status: String) -> FakePlatform.Answer {
            return .init(200, """
                {"requirements":[{"threadId":"\(threadId)","recordType":"proof","status":"\(status)","attemptsRemaining":3,
                 "captureProvider":"mock","expiresAt":"2099-01-01T00:00:00.000Z"}]}
                """)
        }
        FakePlatform.route("/v1/wallet/biometric-requirements", requirement("pending"))
        let requests = try await core.pendingProofRequests()
        let request = try XCTUnwrap(requests.first)
        let selection = try await core.proofRequestOptions(request.id).defaultSelection()
        await assertThrows("biometricRequired", { try await core.respondToProofRequest(request.id, selection: try XCTUnwrap(selection)) }) {
            if case .biometricRequired(request.id) = $0 { return true }
            return false
        }
        let held = try await network.proof(proofId)
        XCTAssertEqual(held.state, .RequestSent)

        FakePlatform.route("/v1/wallet/biometric-requirements", requirement("passed"))
        try await core.respondToProofRequest(request.id, selection: try XCTUnwrap(selection))
        let verified = try await AsyncWaiter.wait(timeout: 10) { [network] in try await network!.proof(proofId).state == .Done }
        XCTAssertTrue(verified)
    }

    func testAWalletWhoseKeyIsLostSaysSoAndStartsAgainAfterAReset() async throws {
        for mode in [FakeKeyWrapper.Mode.lost, .wrongKey] {
            keyWrapper.mode.withValue { $0 = .works }
            try await offerMediatorInvitation()
            try await core.initialize(config)
            await core.close()

            keyWrapper.mode.withValue { $0 = mode }
            core = makeCore()
            await assertThrows("walletKeyLost (\(mode))", { try await core.initialize(config) }, isWalletKeyLost)
            guard case .failed(let error) = core.walletState, isWalletKeyLost(error) else {
                return XCTFail("state is \(core.walletState)")
            }

            keyWrapper.mode.withValue { $0 = .works }
            try await core.reset()
            try await offerMediatorInvitation()
            try await core.initialize(config)
            guard case .ready = core.walletState else {
                return XCTFail("state is \(core.walletState)")
            }
            try await core.reset()
        }
    }

    func testOnboardingTriesOnceMoreWithANewInvitation() async throws {
        network.setDown(TestNetwork.mediatorEndpoint, true)
        await assertThrows("mediatorUnavailable", { try await core.initialize(config) }) {
            if case .mediatorUnavailable = $0 { return true }
            return false
        }
        let invitations = FakePlatform.requests.filter { $0.pathAndQuery == "/v1/wallet/mediator-invitation" }
        XCTAssertEqual(invitations.count, 2)

        network.setDown(TestNetwork.mediatorEndpoint, false)
        try await core.initialize(config)
    }

    func testNothingWorksBeforeInitialize() async throws {
        func isNotInitialized(_ error: OneTwoIdError) -> Bool {
            if case .notInitialized = error { return true }
            return false
        }
        await assertThrows("notInitialized", { try await core.credentials() }, isNotInitialized)
        await assertThrows("notInitialized", { try await core.sync(timeout: 1) }, isNotInitialized)
        await assertThrows("notInitialized", { try core.expectMessages(timeout: 1) }, isNotInitialized)
        await core.awaitDelivery(timeout: 1)
        try await core.reset()
    }

    func testTheStateIsReportedAndInitializeIsIdempotent() async throws {
        let core = core!
        let seen = Task { () -> [String] in
            var seen = [String]()
            for await state in core.states {
                seen.append("\(state)")
                if case .ready = state { break }
            }
            return seen
        }
        async let first: Void = core.initialize(config)
        async let second: Void = core.initialize(config)
        _ = try await (first, second)
        let states = await seen.value
        XCTAssertEqual(states.last, "ready")
        XCTAssertEqual(FakePlatform.requests.filter { $0.pathAndQuery == "/v1/wallet/mediator-invitation" }.count, 1)
    }

    /// Uninstalling removes the folder; what iOS keeps elsewhere must not matter.
    func testEverythingIsInOneFolder() async throws {
        try await core.initialize(config)
        let folder = directory.appendingPathComponent("sdk")
        XCTAssertTrue(FileManager.default.fileExists(atPath: folder.appendingPathComponent("state.json").path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: folder.appendingPathComponent("wallet/onetwoid/sqlite.db").path))
        try await core.reset()
        XCTAssertFalse(FileManager.default.fileExists(atPath: folder.path))
        guard case .uninitialized = core.walletState else {
            return XCTFail("state is \(core.walletState)")
        }
    }
}
