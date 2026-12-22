package org.hyperledger.ariesframework.credentials.v1.messages

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import org.hyperledger.ariesframework.agent.AgentMessage
import org.hyperledger.ariesframework.agent.decorators.Attachment
import org.hyperledger.ariesframework.credentials.CredentialsConstants

@Serializable
class RequestCredentialMessage(
    val comment: String? = null,
    @SerialName("requests~attach")
    val requestAttachments: List<Attachment>,
) : AgentMessage(generateId(), type) {
    companion object {
        const val INDY_CREDENTIAL_REQUEST_ATTACHMENT_ID = "libindy-cred-request-0"
        const val type = CredentialsConstants.REQUEST_CREDENTIAL_V1
    }

    fun getRequestAttachmentById(id: String): Attachment? {
        return requestAttachments.firstOrNull { it.id == id }
    }

    /** 12id fork change (F13): the answer comes through the mediator. On this connection it would be lost if the connection dropped. */
    override fun requestResponse(): Boolean {
        return false
    }
}
