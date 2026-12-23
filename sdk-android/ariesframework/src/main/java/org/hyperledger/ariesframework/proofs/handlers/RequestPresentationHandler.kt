package org.hyperledger.ariesframework.proofs.handlers

import org.hyperledger.ariesframework.InboundMessageContext
import org.hyperledger.ariesframework.OutboundMessage
import org.hyperledger.ariesframework.agent.Agent
import org.hyperledger.ariesframework.agent.MessageHandler
import org.hyperledger.ariesframework.proofs.messages.RequestPresentationMessage
import org.hyperledger.ariesframework.proofs.models.AutoAcceptProof
import org.hyperledger.ariesframework.proofs.models.ProofState
import org.hyperledger.ariesframework.proofs.repository.ProofExchangeRecord

class RequestPresentationHandler(val agent: Agent) : MessageHandler {
    override val messageType = RequestPresentationMessage.type

    override suspend fun handle(messageContext: InboundMessageContext): OutboundMessage? {
        val proofRecord = agent.proofService.processRequest(messageContext)
        // 12id fork change (F15): a repeated request that is already answered.
        if (proofRecord.state != ProofState.RequestReceived) {
            return null
        }

        if (proofRecord.autoAcceptProof == AutoAcceptProof.Always ||
            agent.agentConfig.autoAcceptProof == AutoAcceptProof.Always
        ) {
            sendPresentation(proofRecord)
        }

        return null
    }

    private suspend fun sendPresentation(record: ProofExchangeRecord) {
        val retrievedCredentials = agent.proofs.getRequestedCredentialsForProofRequest(record.id)
        val requestedCredentials = agent.proofService.autoSelectCredentialsForProofRequest(retrievedCredentials)

        // 12id fork change (F13): the command sends the presentation and moves the record on afterwards.
        agent.proofs.acceptRequest(record.id, requestedCredentials)
    }
}
