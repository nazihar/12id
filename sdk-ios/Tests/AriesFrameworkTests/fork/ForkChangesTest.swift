import XCTest
@testable import AriesFramework

/// The fork changes that need no second agent (I1, I2, I3, I5, I9, I10, I14, I18, I19, I20); see FORK.md.
class ForkChangesTest: XCTestCase {
    override func tearDown() {
        AgentLog.setSink(nil)
        super.tearDown()
    }

    // MARK: I1

    func testAnInvitationWithoutALabelIsRead() throws {
        let outOfBand = try OutOfBandInvitation.fromJson("""
        {
            "@type": "https://didcomm.org/out-of-band/1.1/invitation",
            "@id": "69212a3a-d068-4f9d-a2dd-4741bca89af3",
            "handshake_protocols": ["https://didcomm.org/connections/1.0"],
            "services": ["did:sov:LjgpST2rjsoxYegQDRm7EL"]
        }
        """)
        XCTAssertEqual(outOfBand.label, "")

        let connection = try JSONDecoder().decode(ConnectionInvitationMessage.self, from: Data("""
        {
            "@type": "\(ConnectionInvitationMessage.type)",
            "@id": "04a2c382-999e-4de9-a1d2-9dec0b2fa5e4",
            "recipientKeys": ["recipientKeyOne"],
            "serviceEndpoint": "https://example.com"
        }
        """.utf8))
        XCTAssertEqual(connection.label, "")
    }

    // MARK: I2

    func testTheDidDocumentCarriesTheContextTheMediatorAccepts() throws {
        let didDoc = DidDoc(id: "did", publicKey: [], service: [], authentication: [])
        let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(didDoc)) as? [String: Any]
        XCTAssertEqual(json?["@context"] as? String, "https://www.w3.org/ns/did/v1")
    }

    // MARK: I3

    func testAnIntervalOfZeroStartsNoPolling() async throws {
        var config = try TestHelper.getBaseConfig(name: "polling")
        config.mediatorPollingInterval = 0
        let agent = Agent(agentConfig: config, agentDelegate: nil)
        // Polling would look the connection up first, and there is none.
        try await agent.mediationRecipient.initiateMessagePickup(
            mediator: MediationRecord(state: .Granted, role: .Mediator, connectionId: "none", threadId: "none", invitationUrl: ""))
        XCTAssertNil(agent.mediationRecipient.pickupTimer)
    }

    /// One pickup at a time is the caller's job, so an empty answer must not start another.
    func testAnEmptyAnswerStartsNoPickupWhenTheIntervalIsZero() async throws {
        func picksUp(_ interval: TimeInterval) async throws -> Bool {
            var config = try TestHelper.getBaseConfig(name: "empty")
            config.mediatorEmptyReturnRetryInterval = interval
            let agent = Agent(agentConfig: config, agentDelegate: nil)
            agent.httpClient = StubHttp.client([StubHttp.Answer(), StubHttp.Answer()])
            let lines = LogLines()
            AgentLog.setSink(minLevel: .debug) { _, _, message in lines.add(message) }
            try await HttpOutboundTransport(agent).sendPackage(OutboundPackage(
                payload: EncryptedMessage(protected: "", iv: "", ciphertext: "", tag: ""),
                responseRequested: true, endpoint: "https://example.com/didcomm", connectionId: "c"))
            return lines.contain("initiate message pickup")
        }
        let atZero = try await picksUp(0)
        let atOne = try await picksUp(0.01)
        XCTAssertFalse(atZero)
        XCTAssertTrue(atOne)
    }

    private final class LogLines {
        private let lock = NSLock()
        private var lines = [String]()

        func add(_ line: String) {
            lock.lock()
            defer { lock.unlock() }
            lines.append(line)
        }

        func contain(_ text: String) -> Bool {
            lock.lock()
            defer { lock.unlock() }
            return lines.contains { $0.contains(text) }
        }
    }

    // MARK: I5

    private func query(_ restrictions: [AttributeFilter]) throws -> String {
        return try AnoncredsService.credentialQuery(attributes: ["name"], restrictions: restrictions)
    }

    func testEveryRestrictionCounts() throws {
        XCTAssertEqual(try query([]), #"{"attr::name::marker":"1"}"#)
        XCTAssertEqual(
            try query([AttributeFilter(credentialDefinitionId: "a")]),
            #"{"attr::name::marker":"1","credentialDefinitionId":"a"}"#)
        XCTAssertEqual(
            try query([AttributeFilter(credentialDefinitionId: "a"), AttributeFilter(credentialDefinitionId: "b")]),
            #"{"$or":[{"credentialDefinitionId":"a"},{"credentialDefinitionId":"b"}],"attr::name::marker":"1"}"#)
    }

    func testAnEmptyRestrictionAllowsAnyCredential() throws {
        XCTAssertEqual(try query([AttributeFilter(credentialDefinitionId: "a"), AttributeFilter()]), #"{"attr::name::marker":"1"}"#)
    }

    func testTheWalletAnswersAQueryWithSeveralRestrictions() async throws {
        let agent = Agent(agentConfig: try TestHelper.getBaseConfig(name: "query"), agentDelegate: nil)
        try await agent.wallet.initialize()
        for id in ["a", "b", "c"] {
            var record = InboundMessageRecord(message: EncryptedMessage(protected: "", iv: "", ciphertext: id, tag: ""), createdAt: Date())
            record.tags = ["attr::name::marker": "1", "credentialDefinitionId": id]
            try await agent.inboxRepository.save(record)
        }
        let found = await agent.inboxRepository.findByQuery(
            try query([AttributeFilter(credentialDefinitionId: "a"), AttributeFilter(credentialDefinitionId: "b")]))
        XCTAssertEqual(found.map { $0.message.ciphertext }.sorted(), ["a", "b"])
        try await agent.wallet.delete()
    }

    // MARK: I7

    func testACredentialIsNotAskedForOnTheSameConnection() throws {
        let agent = Agent(agentConfig: try TestHelper.getBaseConfig(name: "route"), agentDelegate: nil)
        func route(_ message: AgentMessage, _ connection: ConnectionRecord) -> String? {
            return agent.messageSender.decorateMessage(OutboundMessage(payload: message, connection: connection)).transport?.returnRoute
        }
        let request = { RequestCredentialMessage(id: nil, comment: nil, requestAttachments: []) }
        let presentation = { PresentationMessage(comment: nil, presentationAttachments: []) }

        var connection = TestHelper.getMockConnection(state: .Complete)
        XCTAssertNil(route(request(), connection))
        XCTAssertNil(route(presentation(), connection))
        XCTAssertNil(route(CredentialProblemReportMessage(threadId: "1"), connection))
        XCTAssertNil(route(PresentationProblemReportMessage(threadId: "1"), connection))
        XCTAssertEqual(route(TrustPingMessage(comment: ""), connection), "all")

        // Without an address of ours the same connection is the only way back.
        connection.didDoc.service = [DidDocService.didComm(DidCommService(id: "s", serviceEndpoint: DID_COMM_TRANSPORT_QUEUE, recipientKeys: ["key-1"]))]
        XCTAssertEqual(route(request(), connection), "all")
    }

    // MARK: I9

    private final class CountingTransport: OutboundTransport {
        let failures: Int
        var sends = 0

        init(failures: Int) {
            self.failures = failures
        }

        func sendPackage(_ package: OutboundPackage) async throws {
            sends += 1
            if sends <= failures {
                throw AriesFrameworkError.frameworkError("no connection")
            }
        }
    }

    private final class ReplyingHandler: MessageHandler {
        let messageType = "https://didcomm.org/test/1.0/ping"
        let reply: OutboundMessage

        init(reply: OutboundMessage) {
            self.reply = reply
        }

        func handle(messageContext: InboundMessageContext) async throws -> OutboundMessage? {
            return reply
        }
    }

    func testAnAutomaticReplyIsSentOnceMoreAfterAFailure() async throws {
        let agent = Agent(agentConfig: try TestHelper.getBaseConfig(name: "reply"), agentDelegate: nil)
        try await agent.wallet.initialize()
        let (_, verkey) = try await agent.wallet.createDid()
        var connection = TestHelper.getMockConnection(state: .Complete)
        connection.verkey = verkey
        connection.theirDidDoc = DidDoc(id: "their-did", publicKey: [], service: [
            DidDocService.didComm(DidCommService(id: "s", serviceEndpoint: "https://example.com", recipientKeys: [verkey]))
        ], authentication: [])

        let transport = CountingTransport(failures: 1)
        agent.setOutboundTransport(transport)
        agent.dispatcher.replyRetryNanoseconds = 1_000_000
        let handler = ReplyingHandler(reply: OutboundMessage(payload: TrustPingMessage(comment: "pong"), connection: connection))
        agent.dispatcher.registerHandler(handler: handler)
        try await agent.dispatcher.dispatch(messageContext: InboundMessageContext(
            message: AgentMessage(id: "1", type: handler.messageType), plaintextMessage: "{}",
            connection: connection, senderVerkey: nil, recipientVerkey: nil))

        let sentTwice = try await AsyncWaiter.wait(timeout: 5) { transport.sends == 2 }
        XCTAssertTrue(sentTwice)
        try await agent.wallet.delete()
    }

    // MARK: I10

    func testAnAnswerThatCameBeforeTheWaitCounts() async throws {
        let confirmations = KeylistConfirmations()
        confirmations.confirm("first")
        confirmations.confirm("second")
        let start = Date()
        let second = try await AsyncWaiter.wait(timeout: 5) { confirmations.take("second") }
        let first = try await AsyncWaiter.wait(timeout: 5) { confirmations.take("first") }
        XCTAssertTrue(first && second)
        XCTAssertLessThan(Date().timeIntervalSince(start), 1)
        XCTAssertFalse(confirmations.take("first"))
    }

    func testAWaitEndsAtItsTimeout() async throws {
        let result = try await AsyncWaiter.wait(timeout: 0.3) { false }
        XCTAssertFalse(result)
    }

    // MARK: I14

    func testLogLinesGoToTheSinkOnly() {
        var lines = [String]()
        AgentLog.setSink { level, category, message in
            // Agents of earlier tests may still be logging.
            if category == "Test" {
                lines.append("\(level) \(message)")
            }
        }
        let logger = AgentLogger(category: "Test")
        var built = false
        func secret() -> String {
            built = true
            return "contents"
        }
        logger.debug(secret())
        logger.info("one")
        logger.error("two")
        XCTAssertEqual(lines, ["info one", "error two"])
        XCTAssertFalse(built, "a debug line must not even be built")
    }

    // MARK: I18

    func testAnInvitationCanBeAcceptedWithoutWaitingForTheConnection() async throws {
        let faber = TestHelper.makeAgent(try TestHelper.getBaseConfig(name: "faber"))
        let alice = TestHelper.makeAgent(try TestHelper.getBaseConfig(name: "alice"))
        try await faber.initialize()
        try await alice.initialize()
        // The request is sent and nobody answers it.
        let transport = CountingTransport(failures: 0)
        alice.setOutboundTransport(transport)

        let invitation = try await faber.oob.createInvitation(config: CreateOutOfBandInvitationConfig()).outOfBandInvitation
        let start = Date()
        let (_, connection) = try await alice.oob.receiveInvitation(
            invitation, config: ReceiveOutOfBandInvitationConfig(autoAcceptConnection: true, waitForConnection: false))
        XCTAssertLessThan(Date().timeIntervalSince(start), 5)
        XCTAssertEqual(transport.sends, 1)
        XCTAssertEqual(connection?.state, .Requested)
        try await faber.reset()
        try await alice.reset()
    }

    // MARK: I19

    func testAFailedReadIsNotAnEmptyWallet() async throws {
        let agent = Agent(agentConfig: try TestHelper.getBaseConfig(name: "read"), agentDelegate: nil)
        try await agent.wallet.initialize()
        let none = try await agent.connectionRepository.query()
        XCTAssertTrue(none.isEmpty)
        try await agent.wallet.close()
        do {
            _ = try await agent.connectionRepository.query()
            XCTFail("a closed wallet must be an error")
        } catch {}
        try await agent.wallet.delete()
    }

    func testAWrongKeyIsPermanentAndALockedDatabaseIsNot() async throws {
        var config = try TestHelper.getBaseConfig(name: "key")
        let agent = Agent(agentConfig: config, agentDelegate: nil)
        try await agent.wallet.initialize()
        try await agent.wallet.close()

        config.walletKey = try Agent.generateWalletKey()
        do {
            try await Agent(agentConfig: config, agentDelegate: nil).wallet.initialize()
            XCTFail("a wrong key must be an error")
        } catch {
            XCTAssertEqual((error as? WalletOpenError)?.isPermanent, true, "\(error)")
        }
        XCTAssertFalse(WalletOpenError(reason: AriesFrameworkError.frameworkError("database is locked")).isPermanent)
        try await agent.wallet.delete()
    }

    // MARK: I20

    func testHttpIsTriedBeforeWebSockets() {
        let services = ["wss://a", "https://b", "ws://c", "http://d"].map {
            DidDocService.didComm(DidCommService(id: $0, serviceEndpoint: $0, recipientKeys: []))
        }
        XCTAssertEqual(MessageSender.httpFirst(services).map { $0.serviceEndpoint }, ["https://b", "http://d", "wss://a", "ws://c"])
    }
}
