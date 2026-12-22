
import Foundation

public protocol AgentDelegate {
    func onConnectionStateChanged(connectionRecord: ConnectionRecord)
    func onMediationStateChanged(mediationRecord: MediationRecord)
    func onOutOfBandStateChanged(outOfBandRecord: OutOfBandRecord)
    func onCredentialStateChanged(credentialRecord: CredentialExchangeRecord)
    func onProofStateChanged(proofRecord: ProofExchangeRecord)
    func onProblemReportReceived(message: BaseProblemReportMessage)
    /// 12id fork change (I3): a batch from the mediator was handled; 0 means its queue is empty.
    func onPickupCompleted(messageCount: Int)
}

// Default implementation of AgentDelegate
public extension AgentDelegate {
    func onConnectionStateChanged(connectionRecord: ConnectionRecord) {
    }

    func onMediationStateChanged(mediationRecord: MediationRecord) {
    }

    func onOutOfBandStateChanged(outOfBandRecord: OutOfBandRecord) {
    }

    func onCredentialStateChanged(credentialRecord: CredentialExchangeRecord) {
    }

    func onProofStateChanged(proofRecord: ProofExchangeRecord) {
    }

    func onProblemReportReceived(message: BaseProblemReportMessage) {
    }

    func onPickupCompleted(messageCount: Int) {
    }
}
