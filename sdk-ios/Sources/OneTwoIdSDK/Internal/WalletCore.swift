import UIKit
internal import AriesFramework

/// The wallet behind ``OneTwoId``. An instance, so tests can run it on their own folder, agent and platform.
final class WalletCore: @unchecked Sendable {
    /// How long the wallet polls for an expected reply (on-demand delivery).
    static let window: TimeInterval = 30
    static let maxWindow: TimeInterval = 120

    private struct WeakListener {
        weak var listener: WalletListener?
    }

    private struct State {
        var session: Session?
        var config: OneTwoIdConfig?
        var wallet = WalletState.uninitialized
        var states = [UUID: AsyncStream<WalletState>.Continuation]()
        var events = [UUID: AsyncStream<WalletEvent>.Continuation]()
        var listeners = [WeakListener]()
        var captures = [String: BiometricCapture]()
    }

    private let store: SdkStore
    private let keyWrapper: KeyWrapper
    private let lifecycle: AppLifecycle
    private let http: AgentHttpClient
    private let makeAgent: (AgentConfig) -> Agent
    private let initLock = AsyncLock()
    private let state = Locked(State())

    init(
        store: SdkStore = SdkStore(directory: SdkStore.defaultDirectory),
        keyWrapper: KeyWrapper = SecureEnclaveKeyWrapper(),
        lifecycle: AppLifecycle = SystemLifecycle(),
        http: AgentHttpClient = AgentHttpClient(),
        makeAgent: @escaping (AgentConfig) -> Agent = { Agent(agentConfig: $0, agentDelegate: nil) }) {

        self.store = store
        self.keyWrapper = keyWrapper
        self.lifecycle = lifecycle
        self.http = http
        self.makeAgent = makeAgent
    }

    // MARK: State and events

    var walletState: WalletState {
        return state.withValue { $0.wallet }
    }

    var states: AsyncStream<WalletState> {
        return AsyncStream(bufferingPolicy: .bufferingNewest(1)) { continuation in
            let id = UUID()
            state.withValue { state in
                state.states[id] = continuation
                continuation.yield(state.wallet)
            }
            continuation.onTermination = { [state] _ in state.withValue { $0.states[id] = nil } }
        }
    }

    var events: AsyncStream<WalletEvent> {
        return AsyncStream(bufferingPolicy: .bufferingNewest(64)) { continuation in
            let id = UUID()
            state.withValue { $0.events[id] = continuation }
            continuation.onTermination = { [state] _ in state.withValue { $0.events[id] = nil } }
        }
    }

    func addListener(_ listener: WalletListener) {
        state.withValue { state in
            state.listeners.removeAll { $0.listener == nil || $0.listener === listener }
            state.listeners.append(WeakListener(listener: listener))
        }
    }

    func removeListener(_ listener: WalletListener) {
        state.withValue { state in state.listeners.removeAll { $0.listener == nil || $0.listener === listener } }
    }

    func registerCapture(_ capture: BiometricCapture) {
        state.withValue { $0.captures[capture.provider] = capture }
    }

    private func setState(_ new: WalletState) {
        state.withValue { state in
            state.wallet = new
            state.states.values.forEach { $0.yield(new) }
        }
    }

    private func emit(_ event: WalletEvent) {
        let (streams, listeners) = state.withValue { (Array($0.events.values), $0.listeners.compactMap { $0.listener }) }
        streams.forEach { $0.yield(event) }
        listeners.forEach { $0.onEvent(event) }
    }

    // MARK: Opening and closing

    func initialize(_ config: OneTwoIdConfig) async throws {
        SdkLog.install(config.logSink, minLevel: config.minLogLevel)
        try ConfigChecks.check(config)
        state.withValue { $0.config = config }
        try await initLock.withLock {
            if state.withValue({ $0.session != nil }) {
                return
            }
            setState(.initializing)
            do {
                let session = try await openSession(config)
                state.withValue { $0.session = session }
                setState(.ready)
                await session.follow(lifecycle)
                SdkLog.info("wallet ready")
            } catch is CancellationError {
                setState(.uninitialized)
                throw CancellationError()
            } catch {
                let failure = WalletCore.failure(error, "initialize failed")
                SdkLog.error("initialize failed", error)
                setState(.failed(failure))
                throw failure
            }
        }
    }

    /// Closes the wallet and keeps it.
    func close() async {
        await initLock.withLock {
            await closeSession()
            setState(.uninitialized)
        }
    }

    private func closeSession() async {
        let session: Session? = state.withValue { state in
            defer { state.session = nil }
            return state.session
        }
        await session?.close()
    }

    func reset() async throws {
        try await initLock.withLock {
            await closeSession()
            // The wallet, its key, the genesis file and the state are all in this folder.
            try store.clear()
            setState(.uninitialized)
        }
    }

    private func openSession(_ config: OneTwoIdConfig) async throws -> Session {
        let platform = PlatformClient(apiBaseUrl: config.apiBaseUrl, http: http, walletTokenProvider: config.walletTokenProvider)
        var stored = try store.read()
        let label = stored.label ?? config.label
        let walletKey: String
        if let wrapped = stored.wrappedWalletKey {
            do {
                walletKey = String(decoding: try keyWrapper.unwrap(wrapped), as: UTF8.self)
            } catch {
                throw OneTwoIdError.walletKeyLost(underlying: error)
            }
        } else {
            // A wallet without its key is of no use, and would refuse the new one.
            try store.clear()
            walletKey = try Agent.generateWalletKey()
            let wrapped = try keyWrapper.wrap(Data(walletKey.utf8))
            stored = SdkState(wrappedWalletKey: wrapped, label: label)
            try store.write(stored)
        }

        let genesisDirectory = store.directory.appendingPathComponent("genesis")
        let genesis = try await GenesisCache(directory: genesisDirectory, client: platform, trustedKeys: config.genesisPublicKeys)
            .resolve(knownSha256: stored.genesisSha256, knownReadUrl: stored.ledgerReadUrl)
        if genesis.sha256 != stored.genesisSha256 || genesis.readUrl != stored.ledgerReadUrl {
            try store.update {
                $0.genesisSha256 = genesis.sha256
                $0.ledgerReadUrl = genesis.readUrl
            }
        }

        var invitation: String
        switch MediatorInvitationPolicy.start(persistedInvitationUrl: stored.mediatorInvitationUrl) {
        case .usePersisted(let url): invitation = url
        case .fetchNew: invitation = try await fetchInvitation(platform)
        }
        var retried = false
        while true {
            let agent = makeAgent(agentConfig(walletKey, genesis, invitation, label))
            let session = Session(agent: agent, label: label, platform: platform, idlePollInterval: config.idlePollInterval) { [weak self] in
                self?.emit($0)
            }
            do {
                try await agent.initialize()
                return session
            } catch {
                // An unreadable wallet counts as one with connections: a new mediation would cut those off.
                let connected = (try? await hasOrganisationConnections(agent)) ?? true
                await session.close()
                if error is CancellationError || error is WalletOpenError || error is LedgerOpenError {
                    throw error
                }
                guard MediatorInvitationPolicy.afterMediationFailure(hasOrganisationConnections: connected, alreadyRetried: retried) == .fetchNewAndRetry else {
                    throw OneTwoIdError.mediatorUnavailable(underlying: error)
                }
                SdkLog.warn("mediation failed; retrying once with a new invitation", error)
                invitation = try await fetchInvitation(platform)
                retried = true
            }
        }
    }

    private func hasOrganisationConnections(_ agent: Agent) async throws -> Bool {
        return try await agent.connectionRepository.query().contains { $0.mediatorId != nil }
    }

    private func fetchInvitation(_ platform: PlatformClient) async throws -> String {
        let url = try await platform.mediatorInvitation()
        try store.update { $0.mediatorInvitationUrl = url }
        return url
    }

    private func agentConfig(_ walletKey: String, _ genesis: ResolvedGenesis, _ invitation: String, _ label: String) -> AgentConfig {
        return AgentConfig(
            walletId: "onetwoid",
            walletKey: walletKey,
            genesisPath: genesis.file.path,
            mediatorConnectionsInvite: invitation,
            // The only strategy that delivers both live and queued messages.
            mediatorPickupStrategy: .PickUpV1,
            label: label,
            // The SDK polls on demand, through DeliveryScheduler.
            mediatorPollingInterval: 0,
            mediatorEmptyReturnRetryInterval: 0,
            autoAcceptCredential: .never,
            autoAcceptProof: .never,
            useLegacyDidSovPrefix: true,
            preferredHandshakeProtocol: .Connections,
            storageDirectory: store.directory,
            ledgerReadUrl: genesis.readUrl)
    }

    // MARK: Connections and credentials

    func connect(_ invitationUrl: String) async throws -> Connection {
        return try await withSession { session in
            do {
                _ = try await session.agent.oob.parseInvitationShortUrl(invitationUrl)
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                throw OneTwoIdError.invalidInvitation(underlying: error)
            }
            let options = ReceiveOutOfBandInvitationConfig(label: session.label, autoAcceptConnection: true, waitForConnection: false)
            guard let record = try await session.agent.oob.receiveInvitationFromUrl(invitationUrl, config: options).1 else {
                throw OneTwoIdError.invalidInvitation(underlying: nil)
            }
            // The organisation's connection response can come back through the mediator.
            if record.state != .Complete {
                let id = record.id
                session.delivery.open(timeout: WalletCore.window) { $0 == .event(.connectionCompleted(connectionId: id)) }
            }
            return Mappers.connection(record)
        }
    }

    func connections() async throws -> [Connection] {
        return try await withSession { session in
            try await session.agent.connectionRepository.query().filter { $0.mediatorId != nil }.map(Mappers.connection)
        }
    }

    func credentials() async throws -> [Credential] {
        return try await withSession { session in
            try await session.agent.credentialRepository.query().map(Mappers.credential)
        }
    }

    func credential(_ id: String) async throws -> Credential? {
        return try await withSession { session in
            try await self.credentialRecord(session, id).map(Mappers.credential)
        }
    }

    func credentialStatus(_ id: String) async throws -> CredentialStatus {
        return try await withSession { session in
            guard let record = try await self.credentialRecord(session, id) else {
                throw OneTwoIdError.notFound(id: id)
            }
            guard let registryId = record.revocationRegistryId, let index = record.credentialRevocationId else {
                return .notRevocable
            }
            let now = Int(Date().timeIntervalSince1970)
            do {
                let (revoked, _) = try await session.agent.revocationService.getRevocationStatus(
                    credentialRevocationId: index,
                    revocationRegistryId: registryId,
                    revocationInterval: RevocationInterval(from: now, to: now),
                    fresh: true)
                return revoked ? .revoked : .active
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                SdkLog.warn("credential status of \(id) could not be read from the ledger", error)
                return .unknown
            }
        }
    }

    private func credentialRecord(_ session: Session, _ id: String) async throws -> CredentialRecord? {
        return try await session.agent.credentialRepository.query(tagQuery("credentialId", id)).first
    }

    // MARK: Offers

    func pendingOffers() async throws -> [CredentialOffer] {
        return try await withSession { session in
            let records = try await session.agent.credentialExchangeRepository
                .query(tagQuery("state", CredentialState.OfferReceived.rawValue))
                .sorted { $0.createdAt < $1.createdAt }
            let requirements = await self.requirements(session, records.map { $0.threadId })
            var offers = [CredentialOffer]()
            for record in records {
                offers.append(try await self.offer(session, record, requirements[record.threadId]))
            }
            return offers
        }
    }

    func acceptOffer(_ id: String) async throws {
        try await withSession { session in
            try await session.answers.withLock(id) {
                let record = try await self.requireOffer(session, id)
                try BiometricMapping.check(id, await self.requirements(session, [record.threadId])[record.threadId])
                // The issued credential comes back through the mediator.
                try await self.sendAnswer(session, settled: { signal in
                    switch signal {
                    case .event(.credentialStored(let offerId, _)): return offerId == id
                    case .event(.exchangeFailed(let exchangeId, _)): return exchangeId == id
                    default: return false
                    }
                }, send: {
                    // The per-record "always" makes the framework store and acknowledge the credential when it arrives.
                    let options = AcceptOfferOptions(credentialRecordId: id, autoAcceptCredential: .always)
                    _ = try await session.agent.credentials.acceptOffer(options: options)
                })
            }
        }
    }

    func declineOffer(_ id: String) async throws {
        try await withSession { session in
            try await session.answers.withLock(id) {
                _ = try await self.requireOffer(session, id)
                let background = BackgroundTime("1·2 iD answer")
                defer { background.end() }
                _ = try await session.agent.credentials.declineOffer(credentialRecordId: id)
            }
        }
    }

    private func requireOffer(_ session: Session, _ id: String) async throws -> CredentialExchangeRecord {
        guard let record = try await session.agent.credentialExchangeRepository.findById(id), record.state == .OfferReceived else {
            throw OneTwoIdError.notFound(id: id)
        }
        return record
    }

    private func offer(_ session: Session, _ record: CredentialExchangeRecord, _ biometric: BiometricRequirement?) async throws -> CredentialOffer {
        // The record holds no content of the offer; the stored message does.
        let message = try await session.agent.credentials.findOfferMessage(credentialRecordId: record.id)
        var attributes = [String: String]()
        for attribute in message?.credentialPreview.attributes ?? [] {
            attributes[attribute.name] = attribute.value
        }
        return CredentialOffer(
            id: record.id,
            connectionId: record.connectionId,
            connectionLabel: await connectionLabel(session, record.connectionId),
            credentialDefinitionId: (try? message?.getCredentialOffer()).flatMap(Mappers.credentialDefinitionId(fromOffer:)),
            attributes: attributes,
            receivedAt: record.createdAt,
            biometric: biometric)
    }

    // MARK: Proof requests

    func pendingProofRequests() async throws -> [ProofRequest] {
        return try await withSession { session in
            let records = try await session.agent.proofRepository.query(tagQuery("state", ProofState.RequestReceived.rawValue))
                .sorted { $0.createdAt < $1.createdAt }
            records.forEach { session.preparer.start($0.id) }
            let requirements = await self.requirements(session, records.map { $0.threadId })
            var requests = [ProofRequest]()
            for record in records {
                requests.append(Mappers.proofRequest(
                    id: record.id,
                    connectionId: record.connectionId,
                    connectionLabel: await self.connectionLabel(session, record.connectionId),
                    receivedAt: record.createdAt,
                    request: try await self.indyProofRequest(session, record.id),
                    biometric: requirements[record.threadId]))
            }
            return requests
        }
    }

    func proofRequestOptions(_ id: String) async throws -> ProofRequestOptions {
        return try await withSession { session in
            _ = try await self.requireProofRequest(session, id)
            session.preparer.start(id)
            return Mappers.proofRequestOptions(id, try await session.agent.proofs.getRequestedCredentialsForProofRequest(proofRecordId: id))
        }
    }

    func respondToProofRequest(_ id: String, selection: ProofSelection) async throws {
        try await withSession { session in
            try await session.answers.withLock(id) {
                let threadId = try await self.requireProofRequest(session, id).threadId
                // The proof is built meanwhile and sent only once this has passed; a presentation sent without a pass is withheld by
                // the platform anyway.
                try await whileChecking({
                    try BiometricMapping.check(id, await self.requirements(session, [threadId])[threadId])
                }, { checked in
                    let retrieved = try await session.agent.proofs.getRequestedCredentialsForProofRequest(proofRecordId: id)
                    let requested = try Mappers.requestedCredentials(retrieved, selection)
                    // The acknowledgement comes back through the mediator.
                    try await self.sendAnswer(session, settled: { signal in
                        switch signal {
                        case .proofAcknowledged(let requestId): return requestId == id
                        case .event(.exchangeFailed(let exchangeId, _)): return exchangeId == id
                        default: return false
                        }
                    }, send: {
                        _ = try await session.agent.proofs.acceptRequest(proofRecordId: id, requestedCredentials: requested, beforeSend: checked)
                    })
                })
            }
        }
    }

    func declineProofRequest(_ id: String) async throws {
        try await withSession { session in
            try await session.answers.withLock(id) {
                _ = try await self.requireProofRequest(session, id)
                let background = BackgroundTime("1·2 iD answer")
                defer { background.end() }
                _ = try await session.agent.proofs.declineRequest(proofRecordId: id)
            }
        }
    }

    private func requireProofRequest(_ session: Session, _ id: String) async throws -> ProofExchangeRecord {
        guard let record = try await session.agent.proofRepository.findById(id), record.state == .RequestReceived else {
            throw OneTwoIdError.notFound(id: id)
        }
        return record
    }

    private func indyProofRequest(_ session: Session, _ recordId: String) async throws -> AriesFramework.ProofRequest {
        let json = try await session.agent.didCommMessageRepository.getAgentMessage(
            associatedRecordId: recordId, messageType: RequestPresentationMessage.type)
        let message = try JSONDecoder().decode(RequestPresentationMessage.self, from: Data(json.utf8))
        return try JSONDecoder().decode(AriesFramework.ProofRequest.self, from: Data(message.indyProofRequest().utf8))
    }

    // MARK: Face check

    func biometricRequirement(_ exchangeId: String) async throws -> BiometricRequirement? {
        return try await withSession { session in
            let threadId = try await self.threadId(session, exchangeId)
            return try await session.platform.biometricRequirements(threadIds: [threadId]).first.map(BiometricMapping.requirement)
        }
    }

    func verifyFace(from viewController: UIViewController, exchangeId: String) async throws -> BiometricOutcome {
        return try await withSession { session in
            let threadId = try await self.threadId(session, exchangeId)
            guard let dto = try await session.platform.biometricRequirements(threadIds: [threadId]).first else {
                return .passed
            }
            let requirement = BiometricMapping.requirement(dto)
            switch requirement.status {
            case .passed: return .passed
            case .pending: break
            default: return .locked
            }
            let captures = self.state.withValue { $0.captures }
            guard let capture = captures[requirement.provider] else {
                throw OneTwoIdError.biometricCaptureUnavailable(provider: requirement.provider)
            }

            let started: StartedSessionDto
            do {
                let modules = captures.values.map { CaptureModuleDto(provider: $0.provider, version: $0.version) }
                started = try await session.platform.startBiometricSession(threadId: threadId, modules: modules)
            } catch let refusal as PlatformRefusal {
                if refusal.code == "capture_module_missing" {
                    throw OneTwoIdError.biometricCaptureUnavailable(provider: requirement.provider)
                }
                if refusal.code.hasPrefix("check_") || refusal.code == "attempts_exhausted" {
                    return .locked
                }
                throw refusal
            }
            SdkLog.info("biometric session started (attempt \(started.attempt), provider \(started.provider))")

            let output = try await capture.capture(from: viewController, session: CaptureSession(
                provider: started.provider, clientConfigJson: started.clientConfigJson ?? "{}", attempt: started.attempt))

            // The vendor may still be processing the capture: the platform answers result_not_ready.
            for _ in 0..<BiometricMapping.resultPolls {
                do {
                    return BiometricMapping.outcome(try await session.platform.completeBiometricSession(
                        sessionId: started.sessionId, clientOutputJson: output.clientOutputJson))
                } catch let refusal as PlatformRefusal where refusal.code == "result_not_ready" {
                    try await SystemClock().sleep(BiometricMapping.resultPollDelay)
                }
            }
            throw OneTwoIdError.networkUnavailable(underlying: nil)
        }
    }

    private func threadId(_ session: Session, _ exchangeId: String) async throws -> String {
        if let offer = try await session.agent.credentialExchangeRepository.findById(exchangeId) {
            return offer.threadId
        }
        guard let request = try await session.agent.proofRepository.findById(exchangeId) else {
            throw OneTwoIdError.notFound(id: exchangeId)
        }
        return request.threadId
    }

    /// Biometric requirements by thread id; empty when the platform cannot be reached (it enforces anyway).
    private func requirements(_ session: Session, _ threadIds: [String]) async -> [String: BiometricRequirement] {
        do {
            let found = try await session.platform.biometricRequirements(threadIds: threadIds)
            return Dictionary(found.map { ($0.threadId, BiometricMapping.requirement($0)) }, uniquingKeysWith: { first, _ in first })
        } catch {
            SdkLog.warn("biometric requirements unavailable", error)
            return [:]
        }
    }

    // MARK: Delivery

    func expectMessages(timeout: TimeInterval) throws {
        guard let session = state.withValue({ $0.session }) else {
            throw OneTwoIdError.notInitialized
        }
        session.delivery.open(timeout: min(max(timeout, 1), WalletCore.maxWindow)) { signal in
            switch signal {
            case .event(.offerReceived), .event(.proofRequested), .event(.exchangeFailed): return true
            default: return false
            }
        }
    }

    func sync(timeout: TimeInterval) async throws -> SyncResult {
        if state.withValue({ $0.session == nil }), let config = state.withValue({ $0.config }) {
            try await initialize(config)
        }
        guard let session = state.withValue({ $0.session }) else {
            throw OneTwoIdError.notInitialized
        }
        let before = session.counters.withValue { $0 }
        let drained = await session.pickups.drain("sync", timeout: timeout)
        session.delivery.tail()
        let after = session.counters.withValue { $0 }
        return SyncResult(
            offersReceived: after.offersReceived - before.offersReceived,
            proofRequestsReceived: after.proofRequestsReceived - before.proofRequestsReceived,
            credentialsStored: after.credentialsStored - before.credentialsStored,
            drained: drained)
    }

    func awaitDelivery(timeout: TimeInterval) async {
        guard let delivery = state.withValue({ $0.session })?.delivery else {
            return
        }
        let done = OneShot<Void>()
        let idle = Task {
            await delivery.awaitIdle()
            done.resolve(())
        }
        let expiry = Task {
            try? await SystemClock().sleep(timeout)
            done.resolve(())
        }
        await done.wait()
        idle.cancel()
        expiry.cancel()
    }

    /// Sends an answer, then polls for the reply until `settled`. Also after a failed send: when the connection dropped, the
    /// organisation may have the answer, and its reply settles the item.
    private func sendAnswer(
        _ session: Session,
        settled: @escaping @Sendable (DeliverySignal) -> Bool,
        send: () async throws -> Void) async throws {

        let background = BackgroundTime("1·2 iD answer")
        defer { background.end() }
        do {
            try await send()
        } catch let error as MessageUndeliverableError {
            session.delivery.open(timeout: WalletCore.window, match: settled)
            throw error
        }
        session.delivery.open(timeout: WalletCore.window, match: settled)
    }

    // MARK: Helpers

    private func withSession<T>(_ body: (Session) async throws -> T) async throws -> T {
        guard let session = state.withValue({ $0.session }) else {
            throw OneTwoIdError.notInitialized
        }
        do {
            return try await body(session)
        } catch is CancellationError {
            throw CancellationError()
        } catch let error as OneTwoIdError {
            throw error
        } catch {
            SdkLog.error("wallet operation failed", error)
            throw WalletCore.failure(error)
        }
    }

    private func connectionLabel(_ session: Session, _ connectionId: String) async -> String? {
        return try? await session.agent.connectionRepository.findById(connectionId)?.theirLabel
    }

    /// The error the app sees for one from the framework.
    static func failure(_ error: Error, _ context: String? = nil) -> OneTwoIdError {
        switch error {
        case let error as OneTwoIdError:
            return error
        case let refusal as PlatformRefusal:
            return refusal.asPlatformError
        case let undeliverable as MessageUndeliverableError where undeliverable.reason != nil:
            // Without a reason there was no address to send to: trying again does not help.
            return .networkUnavailable(underlying: undeliverable)
        case let network as URLError:
            return .networkUnavailable(underlying: network)
        case let ledger as LedgerUnreachableError:
            return .networkUnavailable(underlying: ledger)
        case let wallet as WalletOpenError where wallet.isPermanent:
            return .walletKeyLost(underlying: wallet)
        case let ledger as LedgerOpenError:
            return .ledgerUnavailable(detail: ledger.description, underlying: ledger)
        default:
            return .internalError(detail: (context.map { "\($0): " } ?? "") + "\(error)", underlying: error)
        }
    }
}
