import Foundation
internal import AriesFramework

/// One open wallet: the agent, and what belongs to it until it is closed.
final class Session: AgentDelegate, @unchecked Sendable {
    struct Counters {
        var offersReceived = 0
        var proofRequestsReceived = 0
        var credentialsStored = 0
    }

    let agent: Agent
    let label: String
    let platform: PlatformClient
    let pickups: PickupRunner
    let delivery: DeliveryScheduler
    let answers = ItemLocks()
    let preparer: ProofPreparer
    let counters = Locked(Counters())
    private let emit: @Sendable (WalletEvent) -> Void
    private let observation = Locked<LifecycleObservation?>(nil)

    init(agent: Agent, label: String, platform: PlatformClient, idlePollInterval: TimeInterval?, emit: @escaping @Sendable (WalletEvent) -> Void) {
        self.agent = agent
        self.label = label
        self.platform = platform
        self.emit = emit
        self.pickups = PickupRunner { [weak agent] in try await agent?.pickupMessages() }
        self.delivery = DeliveryScheduler(pickups: pickups, idlePollInterval: idlePollInterval)
        self.preparer = ProofPreparer { [weak agent] id in try await agent?.proofs.prepareAnswer(proofRecordId: id) }
        agent.agentDelegate = self
    }

    func follow(_ lifecycle: AppLifecycle) async {
        let delivery = delivery
        let observation = await lifecycle.observe(
            onForeground: {
                SdkLog.debug("app in foreground: collecting queued messages")
                delivery.onForeground()
            },
            onBackground: {
                SdkLog.debug("app in background")
                delivery.onBackground()
            })
        self.observation.withValue { $0 = observation }
    }

    func close() async {
        observation.withValue { $0 }?.stop()
        delivery.stop()
        preparer.stop()
        do {
            try await agent.shutdown()
        } catch {
            SdkLog.warn("closing the wallet failed", error)
        }
        agent.agentDelegate = nil
    }

    // MARK: Framework events

    func onConnectionStateChanged(connectionRecord: ConnectionRecord) {
        // The mediator connection carries no mediator id; it is not an organisation.
        if connectionRecord.state == .Complete && connectionRecord.mediatorId != nil {
            publish(.connectionCompleted(connectionId: connectionRecord.id))
        }
    }

    func onCredentialStateChanged(credentialRecord: CredentialExchangeRecord) {
        switch credentialRecord.state {
        case .OfferReceived:
            counters.withValue { $0.offersReceived += 1 }
            publish(.offerReceived(offerId: credentialRecord.id))
        case .Done:
            if let credential = credentialRecord.credentials.first {
                counters.withValue { $0.credentialsStored += 1 }
                publish(.credentialStored(offerId: credentialRecord.id, credentialId: credential.credentialRecordId))
            }
        default:
            break
        }
    }

    func onProofStateChanged(proofRecord: ProofExchangeRecord) {
        switch proofRecord.state {
        case .RequestReceived:
            counters.withValue { $0.proofRequestsReceived += 1 }
            publish(.proofRequested(requestId: proofRecord.id))
        case .PresentationSent:
            publish(.proofSent(requestId: proofRecord.id))
        case .Done:
            delivery.signal(.proofAcknowledged(requestId: proofRecord.id))
        default:
            break
        }
    }

    func onProblemReportReceived(message: BaseProblemReportMessage) {
        let threadId = message.threadId
        let reason = message.description.code.isEmpty ? message.description.en : message.description.code
        Task {
            publish(.exchangeFailed(exchangeId: await exchangeId(threadId: threadId), reason: reason))
        }
    }

    func onPickupCompleted(messageCount: Int) {
        pickups.completed(messageCount: messageCount)
    }

    private func publish(_ event: WalletEvent) {
        delivery.signal(.event(event))
        emit(event)
    }

    private func exchangeId(threadId: String) async -> String? {
        let query = tagQuery("threadId", threadId)
        if let offer = await agent.credentialExchangeRepository.findByQuery(query).first {
            return offer.id
        }
        return await agent.proofRepository.findByQuery(query).first?.id
    }
}

/// An Askar tag filter for one tag.
func tagQuery(_ tag: String, _ value: String) -> String {
    let data = try? JSONEncoder().encode([tag: value])
    return data.map { String(decoding: $0, as: UTF8.self) } ?? "{}"
}
