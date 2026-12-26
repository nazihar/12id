package org.hyperledger.ariesframework.credentials.v1.handlers

import org.hyperledger.ariesframework.InboundMessageContext
import org.hyperledger.ariesframework.OutboundMessage
import org.hyperledger.ariesframework.agent.Agent
import org.hyperledger.ariesframework.agent.MessageHandler
import org.hyperledger.ariesframework.credentials.models.AcceptOfferOptions
import org.hyperledger.ariesframework.credentials.v1.messages.OfferCredentialMessage
import org.hyperledger.ariesframework.credentials.models.AutoAcceptCredential
import org.hyperledger.ariesframework.credentials.models.CredentialState
import org.hyperledger.ariesframework.util.LoggerFactory

class OfferCredentialHandler(val agent: Agent) : MessageHandler {
    private val logger = LoggerFactory.getLogger(OfferCredentialHandler::class.java)
    override val messageType = OfferCredentialMessage.type

    override suspend fun handle(messageContext: InboundMessageContext): OutboundMessage? {
        val credentialRecord = agent.credentialService.processOffer(messageContext)
        // 12id fork change (F15): a repeated offer that is already answered.
        if (credentialRecord.state != CredentialState.OfferReceived) {
            return null
        }

        if (credentialRecord.autoAcceptCredential == AutoAcceptCredential.Always ||
            agent.agentConfig.autoAcceptCredential == AutoAcceptCredential.Always
        ) {
            // 12id fork change (F13): the command sends the request and moves the record on afterwards.
            agent.credentials.acceptOffer(AcceptOfferOptions(credentialRecord.id))
        }

        return null
    }
}
