import Foundation
@testable import AriesFramework
@testable import OneTwoIdSDK

/// A mediator, an issuer who is also the verifier, and the wallet, connected in memory. The AnonCreds work is real; the
/// ledger is `FakeLedgerService`.
final class TestNetwork: @unchecked Sendable {
    static let mediatorEndpoint = "https://mediator.test"
    static let issuerEndpoint = "https://issuer.test"

    private struct State {
        var down = Set<String>()
        var queue = [EncryptedMessage]()
        var wallet: Agent?
    }

    private let state = Locked(State())
    let directory: URL
    private(set) var mediator: Agent!
    private(set) var issuer: Agent!
    private var mediatorKey = ""

    init(directory: URL) async throws {
        self.directory = directory
        mediator = try await makeAgent("mediator", TestNetwork.mediatorEndpoint)
        issuer = try await makeAgent("issuer", TestNetwork.issuerEndpoint)
        mediatorKey = try await mediator.wallet.createDid().1
        for type in [MediationRequestMessage.type, KeylistUpdateMessage.type, BatchPickupMessage.type, ForwardMessage.type] {
            mediator.dispatcher.registerHandler(handler: MediatorHandler(network: self, messageType: type))
        }
    }

    func close() async {
        try? await mediator.reset()
        try? await issuer.reset()
    }

    /// Messages to this address fail as they do without a connection.
    func setDown(_ endpoint: String, _ isDown: Bool) {
        state.withValue { state in
            if isDown { state.down.insert(endpoint) } else { state.down.remove(endpoint) }
        }
    }

    var queued: Int { state.withValue { $0.queue.count } }

    func mediatorInvitation() async throws -> String {
        return try await mediator.oob.createInvitation(config: CreateOutOfBandInvitationConfig())
            .outOfBandInvitation.toUrl(domain: TestNetwork.mediatorEndpoint)
    }

    func issuerInvitation() async throws -> String {
        return try await issuer.oob.createInvitation(config: CreateOutOfBandInvitationConfig(label: "Acme"))
            .outOfBandInvitation.toUrl(domain: TestNetwork.issuerEndpoint)
    }

    /// For `WalletCore`: the wallet's agent, on this network.
    func makeWalletAgent(_ config: AgentConfig) -> Agent {
        let agent = Agent(agentConfig: config, agentDelegate: nil)
        agent.ledgerService = FakeLedgerService(agent: agent)
        agent.setOutboundTransport(Transport(network: self))
        state.withValue { $0.wallet = agent }
        return agent
    }

    private func makeAgent(_ name: String, _ endpoint: String) async throws -> Agent {
        let agent = Agent(agentConfig: AgentConfig(
            walletId: name,
            walletKey: try Agent.generateWalletKey(),
            genesisPath: "",
            label: name,
            autoAcceptCredential: .always,
            autoAcceptProof: .always,
            publicDidSeed: "000000000000000000000000Trustee1",
            agentEndpoints: [endpoint],
            storageDirectory: directory.appendingPathComponent(name)), agentDelegate: nil)
        agent.ledgerService = FakeLedgerService(agent: agent)
        agent.setOutboundTransport(Transport(network: self))
        try await agent.initialize()
        return agent
    }

    private struct Transport: OutboundTransport {
        let network: TestNetwork

        func sendPackage(_ package: OutboundPackage) async throws {
            let (isDown, wallet) = network.state.withValue { ($0.down.contains(package.endpoint), $0.wallet) }
            if isDown {
                throw URLError(.notConnectedToInternet)
            }
            switch package.endpoint {
            case TestNetwork.mediatorEndpoint: try await network.mediator.receiveMessage(package.payload)
            case TestNetwork.issuerEndpoint: try await network.issuer.receiveMessage(package.payload)
            default: try await wallet?.receiveMessage(package.payload) // the answer on the wallet's own connection
            }
        }
    }

    private struct MediatorHandler: MessageHandler {
        let network: TestNetwork
        let messageType: String

        func handle(messageContext: InboundMessageContext) async throws -> OutboundMessage? {
            let json = Data(messageContext.plaintextMessage.utf8)
            let answer: AgentMessage
            switch messageType {
            case ForwardMessage.type:
                let message = try JSONDecoder().decode(ForwardMessage.self, from: json).message
                network.state.withValue { $0.queue.append(message) }
                return nil
            case MediationRequestMessage.type:
                answer = MediationGrantMessage(routingKeys: [network.mediatorKey], endpoint: TestNetwork.mediatorEndpoint)
            case KeylistUpdateMessage.type:
                let updates = try JSONDecoder().decode(KeylistUpdateMessage.self, from: json).updates
                answer = KeylistUpdateResponseMessage(updated: updates.map {
                    KeylistUpdated(recipientKey: $0.recipientKey, action: $0.action, result: .Success)
                })
            default:
                let size = try JSONDecoder().decode(BatchPickupMessage.self, from: json).batchSize
                let batch = network.state.withValue { state -> [EncryptedMessage] in
                    let batch = Array(state.queue.prefix(size))
                    state.queue.removeFirst(batch.count)
                    return batch
                }
                answer = BatchMessage(messages: batch.map { BatchMessageMessage(id: UUID().uuidString, message: $0) })
            }
            return OutboundMessage(payload: answer, connection: try messageContext.assertReadyConnection())
        }
    }

    // MARK: The issuer's side

    private var issuerConnection: ConnectionRecord {
        get async throws {
            guard let connection = try await issuer.connectionRepository.query().first(where: { $0.isReady() }) else {
                throw AriesFrameworkError.frameworkError("The wallet has not connected")
            }
            return connection
        }
    }

    func publishCredentialDefinition(_ attributes: [String]) async throws -> String {
        guard let did = issuer.wallet.publicDid else {
            throw AriesFrameworkError.frameworkError("The issuer has no public DID")
        }
        let template = SchemaTemplate(name: "schema-\(UUID().uuidString)", version: "1.0", attributes: attributes)
        let schemaId = try await issuer.ledgerService.registerSchema(did: did, schemaTemplate: template)
        let (schema, seqNo) = try await issuer.ledgerService.getSchema(schemaId: schemaId)
        return try await issuer.ledgerService.registerCredentialDefinition(
            did: did, credentialDefinitionTemplate: CredentialDefinitionTemplate(schema: schema, tag: "default", supportRevocation: false, seqNo: seqNo))
    }

    func offer(_ credDefId: String, _ attributes: [String: String]) async throws {
        _ = try await issuer.credentials.offerCredential(options: CreateOfferOptions(
            connection: try await issuerConnection,
            credentialDefinitionId: credDefId,
            attributes: CredentialPreview.fromDictionary(attributes).attributes))
    }

    func requestProof(_ credDefId: String, attribute: String) async throws -> String {
        let request = AriesFramework.ProofRequest(
            nonce: try ProofService.generateProofRequestNonce(),
            requestedAttributes: ["who": ProofAttributeInfo(name: attribute, restrictions: [AttributeFilter(credentialDefinitionId: credDefId)])],
            requestedPredicates: [:])
        return try await issuer.proofs.requestProof(connectionId: try await issuerConnection.id, proofRequest: request).id
    }

    func proof(_ id: String) async throws -> ProofExchangeRecord {
        return try await issuer.proofRepository.getById(id)
    }
}
