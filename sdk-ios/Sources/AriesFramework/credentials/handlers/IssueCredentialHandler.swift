
import Foundation

class IssueCredentialHandler: MessageHandler {
    let agent: Agent
    let messageType = IssueCredentialMessage.type

    init(agent: Agent) {
        self.agent = agent
    }

    func handle(messageContext: InboundMessageContext) async throws -> OutboundMessage? {
        let credentialRecord = try await agent.credentialService.processCredential(messageContext: messageContext)
        // 12id fork change (I8): a replayed message whose credential is stored and acknowledged.
        if credentialRecord.state == .Done {
            return nil
        }

        if (credentialRecord.autoAcceptCredential != nil && credentialRecord.autoAcceptCredential! == .always) || agent.agentConfig.autoAcceptCredential == .always {
            let message = try await agent.credentialService.createAck(options: AcceptCredentialOptions(credentialRecordId: credentialRecord.id))
            return OutboundMessage(payload: message, connection: messageContext.connection!)
        }

        return nil
    }
}
