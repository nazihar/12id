import XCTest
@testable import AriesFramework

/// I7 (a failed send leaves the offer or request pending) and I8 (a message is handled again without a second effect).
class DeliveryTest: XCTestCase {
    /// Delivers through the receiver's inbox, as a pickup from the mediator does, and can lose the connection.
    private final class InboxTransport: OutboundTransport {
        let subject: Agent
        var isDown = false
        /// The message arrives, but the sender does not learn it, as after a timeout.
        var losesAnswers = false
        /// The message waits at the mediator.
        var keepsMessages = false
        var beforeDelivery: (() -> Void)?
        var delay: UInt64 = 0
        var delivered = [EncryptedMessage]()

        init(subject: Agent) {
            self.subject = subject
        }

        func sendPackage(_ package: OutboundPackage) async throws {
            try await Task.sleep(nanoseconds: delay)
            if isDown {
                throw AriesFrameworkError.frameworkError("no connection")
            }
            delivered.append(package.payload)
            if keepsMessages {
                return
            }
            beforeDelivery?()
            await subject.mediationRecipient.inbox.receive([package.payload])
            if losesAnswers {
                throw AriesFrameworkError.frameworkError("timeout")
            }
        }
    }

    /// The states the app is told about.
    private final class Events: AgentDelegate {
        var credentials = [CredentialState]()
        var proofs = [ProofState]()

        func onCredentialStateChanged(credentialRecord: CredentialExchangeRecord) { credentials.append(credentialRecord.state) }
        func onProofStateChanged(proofRecord: ProofExchangeRecord) { proofs.append(proofRecord.state) }
    }

    private let events = Events()
    private var faber: Agent!
    private var alice: Agent!
    private var faberConnection: ConnectionRecord!
    private var toAlice: InboxTransport!
    private var toFaber: InboxTransport!
    private var credDefId: String!

    override func setUp() async throws {
        try await super.setUp()
        (faber, alice, faberConnection, _) = try await TestHelper.setupCredentialTests()
        toAlice = InboxTransport(subject: alice)
        toFaber = InboxTransport(subject: faber)
        faber.setOutboundTransport(toAlice)
        alice.setOutboundTransport(toFaber)
        alice.agentDelegate = events
        faber.agentConfig.autoAcceptCredential = .always
        faber.agentConfig.autoAcceptProof = .always
        credDefId = try await TestHelper.prepareForIssuance(faber, ["name", "age"])
    }

    override func tearDown() async throws {
        try await faber?.reset()
        try await alice?.reset()
        try await super.tearDown()
    }

    private func offer() async throws -> CredentialExchangeRecord {
        let threadId = try await faber.credentials.offerCredential(options: CreateOfferOptions(
            connection: faberConnection,
            credentialDefinitionId: credDefId,
            attributes: CredentialPreview.fromDictionary(["name": "John", "age": "99"]).attributes)).threadId
        return try await alice.credentialExchangeRepository.getByThreadAndConnectionId(threadId: threadId, connectionId: nil)
    }

    private func state(_ record: CredentialExchangeRecord) async throws -> CredentialState {
        return try await alice.credentialExchangeRepository.getById(record.id).state
    }

    private func waitForState(_ record: CredentialExchangeRecord, _ expected: CredentialState) async throws {
        let reached = try await AsyncWaiter.wait(timeout: 10) { try await self.state(record) == expected }
        let actual = try await state(record)
        XCTAssertTrue(reached, "expected \(expected), is \(actual)")
    }

    private func proofRequest() throws -> ProofRequest {
        let restrictions = [AttributeFilter(credentialDefinitionId: credDefId)]
        return ProofRequest(
            nonce: try ProofService.generateProofRequestNonce(),
            requestedAttributes: ["name": ProofAttributeInfo(name: "name", names: nil, nonRevoked: nil, restrictions: restrictions)],
            requestedPredicates: [:])
    }

    // MARK: I7

    func testAnOfferCanBeAcceptedAgainAfterAFailedSend() async throws {
        let record = try await offer()

        toFaber.isDown = true
        do {
            _ = try await alice.credentials.acceptOffer(options: AcceptOfferOptions(credentialRecordId: record.id))
            XCTFail("The send failed, so accepting must fail")
        } catch {}
        let pending = try await state(record)
        XCTAssertEqual(pending, .OfferReceived)
        XCTAssertEqual(events.credentials, [.OfferReceived], "nothing was sent, so nothing may be reported")
        let first = try await alice.didCommMessageRepository.getAgentMessage(associatedRecordId: record.id, messageType: RequestCredentialMessage.type)

        toFaber.isDown = false
        _ = try await alice.credentials.acceptOffer(options: AcceptOfferOptions(credentialRecordId: record.id, autoAcceptCredential: .always))
        try await waitForState(record, .Done)
        let received = try await faber.didCommMessageRepository.getAgentMessage(
            associatedRecordId: try await faber.credentialExchangeRepository.getByThreadAndConnectionId(threadId: record.threadId, connectionId: nil).id,
            messageType: RequestCredentialMessage.type)
        XCTAssertEqual(try id(received), try id(first), "the same request must be sent again")
    }

    private func id(_ message: String) throws -> String {
        return try MessageReceiver.decodeAgentMessage(plaintextMessage: message).id
    }

    /// The issuer got the request although the send failed: the credential arrives without a retry, or after one.
    func testACredentialForARequestThatSeemedLostIsStored() async throws {
        for retries in [false, true] {
            faber.agentConfig.autoAcceptCredential = .never
            let record = try await offer()
            let options = AcceptOfferOptions(credentialRecordId: record.id, autoAcceptCredential: .always)
            toFaber.losesAnswers = true
            do {
                _ = try await alice.credentials.acceptOffer(options: options)
                XCTFail("The send failed, so accepting must fail")
            } catch {}
            toFaber.losesAnswers = false
            let pending = try await state(record)
            XCTAssertEqual(pending, .OfferReceived)
            if retries {
                _ = try await alice.credentials.acceptOffer(options: options)
            }

            let issuing = try await faber.credentialExchangeRepository.getByThreadAndConnectionId(threadId: record.threadId, connectionId: nil)
            _ = try await faber.credentials.acceptRequest(options: AcceptRequestOptions(credentialRecordId: issuing.id))
            try await waitForState(record, .Done)
        }
    }

    func testAnAcknowledgementForAPresentationThatSeemedLostSettlesTheRequest() async throws {
        alice.agentConfig.autoAcceptCredential = .always
        try await waitForState(try await offer(), .Done)
        faber.agentConfig.autoAcceptProof = .never

        let faberRecord = try await faber.proofs.requestProof(connectionId: faberConnection.id, proofRequest: try proofRequest())
        let record = try await alice.proofRepository.getByThreadAndConnectionId(threadId: faberRecord.threadId, connectionId: nil)
        let retrieved = try await alice.proofs.getRequestedCredentialsForProofRequest(proofRecordId: record.id)
        let selected = try await alice.proofService.autoSelectCredentialsForProofRequest(retrievedCredentials: retrieved)
        toFaber.losesAnswers = true
        do {
            _ = try await alice.proofs.acceptRequest(proofRecordId: record.id, requestedCredentials: selected)
            XCTFail("The send failed, so presenting must fail")
        } catch {}
        toFaber.losesAnswers = false

        _ = try await faber.proofs.acceptPresentation(proofRecordId: faberRecord.id)
        let settled = try await alice.proofRepository.getById(record.id)
        XCTAssertEqual(settled.state, .Done)
        XCTAssertEqual(events.proofs, [.RequestReceived, .PresentationSent, .Done])
    }

    func testAnOfferCanBeDeclinedAgainAfterAFailedSend() async throws {
        let record = try await offer()
        toFaber.isDown = true
        do {
            _ = try await alice.credentials.declineOffer(credentialRecordId: record.id)
            XCTFail("The send failed, so declining must fail")
        } catch {}
        let pending = try await state(record)
        XCTAssertEqual(pending, .OfferReceived)

        toFaber.isDown = false
        _ = try await alice.credentials.declineOffer(credentialRecordId: record.id)
        let declined = try await state(record)
        XCTAssertEqual(declined, .Declined)
    }

    func testAProofRequestCanBeAnsweredAgainAfterAFailedSend() async throws {
        alice.agentConfig.autoAcceptCredential = .always
        try await waitForState(try await offer(), .Done)

        let faberRecord = try await faber.proofs.requestProof(connectionId: faberConnection.id, proofRequest: try proofRequest())
        let record = try await alice.proofRepository.getByThreadAndConnectionId(threadId: faberRecord.threadId, connectionId: nil)
        let retrieved = try await alice.proofs.getRequestedCredentialsForProofRequest(proofRecordId: record.id)
        let selected = try await alice.proofService.autoSelectCredentialsForProofRequest(retrievedCredentials: retrieved)

        toFaber.isDown = true
        do {
            _ = try await alice.proofs.acceptRequest(proofRecordId: record.id, requestedCredentials: selected)
            XCTFail("The send failed, so presenting must fail")
        } catch {}
        let pending = try await alice.proofRepository.getById(record.id)
        XCTAssertEqual(pending.state, .RequestReceived)
        XCTAssertEqual(events.proofs, [.RequestReceived], "nothing was sent, so nothing may be reported")

        toFaber.isDown = false
        _ = try await alice.proofs.acceptRequest(proofRecordId: record.id, requestedCredentials: selected)
        let done = try await AsyncWaiter.wait(timeout: 10) { try await self.alice.proofRepository.getById(record.id).state == .Done }
        XCTAssertTrue(done)
        let verified = try await faber.proofRepository.getById(faberRecord.id)
        XCTAssertEqual(verified.isVerified, true)
    }

    /// The offer stays pending until the request is out, so a stop in between does not lose it, and a second tap is refused.
    func testAnOfferIsPendingWhileItsAnswerIsBeingSent() async throws {
        let record = try await offer()
        toFaber.delay = 1_000_000_000
        async let accepted = alice.credentials.acceptOffer(options: AcceptOfferOptions(credentialRecordId: record.id, autoAcceptCredential: .always))
        try await Task.sleep(nanoseconds: 500_000_000)
        let during = try await state(record)
        XCTAssertEqual(during, .OfferReceived)
        do {
            _ = try await alice.credentials.declineOffer(credentialRecordId: record.id)
            XCTFail("A second answer must be refused")
        } catch {}

        _ = try await accepted
        toFaber.delay = 0
        try await waitForState(record, .Done)
    }

    // MARK: I8

    func testACredentialThatArrivesWhileTheLedgerIsAwayIsStoredLater() async throws {
        let record = try await offer()
        let ledger = try XCTUnwrap(alice.ledgerService as? FakeLedgerService)
        toAlice.beforeDelivery = { ledger.isOffline = true }
        _ = try await alice.credentials.acceptOffer(options: AcceptOfferOptions(credentialRecordId: record.id, autoAcceptCredential: .always))
        let kept = try await AsyncWaiter.wait(timeout: 10) { await self.alice.inboxRepository.getAll().first?.attempts == 1 }
        XCTAssertTrue(kept)
        let before = await alice.credentialRepository.getAll()
        XCTAssertTrue(before.isEmpty)

        ledger.isOffline = false
        await alice.mediationRecipient.inbox.replay(all: true)
        try await waitForState(record, .Done)
        let waiting = await alice.inboxRepository.getAll()
        XCTAssertTrue(waiting.isEmpty)
        let credentials = await alice.credentialRepository.getAll()
        XCTAssertEqual(credentials.count, 1)
        // The last acknowledgement, so that the wallets do not close under it.
        let issued = try await AsyncWaiter.wait(timeout: 10) {
            try await self.faber.credentialExchangeRepository.getByThreadAndConnectionId(threadId: record.threadId, connectionId: nil).state == .Done
        }
        XCTAssertTrue(issued)
    }

    /// The mediator has handed the offer over and deleted it, and the app shuts the wallet down before it arrives.
    func testShuttingDownDuringAPickupLosesNothing() async throws {
        toAlice.keepsMessages = true
        let threadId = try await faber.credentials.offerCredential(options: CreateOfferOptions(
            connection: faberConnection,
            credentialDefinitionId: credDefId,
            attributes: CredentialPreview.fromDictionary(["name": "John", "age": "99"]).attributes)).threadId
        let batch = BatchMessage(messages: toAlice.delivered.suffix(1).map { BatchMessageMessage(id: "1", message: $0) })
        let context = InboundMessageContext(
            message: batch, plaintextMessage: batch.toJsonString(),
            connection: TestHelper.getMockConnection(state: .Complete), senderVerkey: nil, recipientVerkey: nil)

        XCTAssertTrue(alice.mediationRecipient.pickups.begin())
        let arrival = Task {
            try await Task.sleep(nanoseconds: 500_000_000)
            try await self.alice.mediationRecipient.processBatchMessage(messageContext: context)
        }
        try await alice.shutdown()
        try await arrival.value
        XCTAssertFalse(alice.mediationRecipient.pickups.begin(), "no pickup may start while the wallet is closed")

        try await alice.initialize()
        let arrived = try await AsyncWaiter.wait(timeout: 10) {
            try await self.alice.credentialExchangeRepository.findByThreadAndConnectionId(threadId: threadId, connectionId: nil)?.state == .OfferReceived
        }
        XCTAssertTrue(arrived)
        XCTAssertTrue(alice.mediationRecipient.pickups.begin())
        alice.mediationRecipient.pickups.end()
    }

    func testMessagesHandledTwiceHaveOneEffect() async throws {
        alice.agentConfig.autoAcceptCredential = .always
        try await waitForState(try await offer(), .Done)
        let faberRecord = try await faber.proofs.requestProof(connectionId: faberConnection.id, proofRequest: try proofRequest())

        // The offer, the credential and the proof request once more, as after a stop half-way.
        for message in toAlice.delivered {
            await alice.mediationRecipient.inbox.receive([message])
        }
        let offers = await alice.credentialExchangeRepository.getAll()
        XCTAssertEqual(offers.count, 1)
        XCTAssertEqual(offers.first?.state, .Done)
        let credentials = await alice.credentialRepository.getAll()
        XCTAssertEqual(credentials.count, 1)
        let proofs = await alice.proofRepository.getAll()
        XCTAssertEqual(proofs.map { $0.threadId }, [faberRecord.threadId])
        let waiting = await alice.inboxRepository.getAll()
        XCTAssertTrue(waiting.isEmpty)
    }
}
