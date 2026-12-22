
import Foundation

class OfferCredentialHandler: MessageHandler {
    let agent: Agent
    let messageType = OfferCredentialMessage.type

    init(agent: Agent) {
        self.agent = agent
    }

    func handle(messageContext: InboundMessageContext) async throws -> OutboundMessage? {
        let credentialRecord = try await agent.credentialService.processOffer(messageContext: messageContext)
        // 12id fork change (I8): a replayed offer that is already answered.
        if credentialRecord.state != .OfferReceived {
            return nil
        }

        if (credentialRecord.autoAcceptCredential != nil && credentialRecord.autoAcceptCredential! == .always) || agent.agentConfig.autoAcceptCredential == .always {
            let message = try await agent.credentialService.createRequest(options: AcceptOfferOptions(credentialRecordId: credentialRecord.id))
            return OutboundMessage(payload: message, connection: messageContext.connection!)
        }

        return nil
    }
}
