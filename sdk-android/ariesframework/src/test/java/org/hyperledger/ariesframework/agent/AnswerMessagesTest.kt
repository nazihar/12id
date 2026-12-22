package org.hyperledger.ariesframework.agent

import org.hyperledger.ariesframework.agent.decorators.Attachment
import org.hyperledger.ariesframework.agent.decorators.AttachmentData
import org.hyperledger.ariesframework.agent.decorators.ThreadDecorator
import org.hyperledger.ariesframework.credentials.v1.messages.RequestCredentialMessage
import org.hyperledger.ariesframework.problemreports.messages.CredentialProblemReportMessage
import org.hyperledger.ariesframework.problemreports.messages.PresentationProblemReportMessage
import org.hyperledger.ariesframework.proofs.messages.PresentationMessage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

/** 12id fork change (F13): the holder's answers to an offer or proof request. */
class AnswerMessagesTest {
    private val request = RequestCredentialMessage(
        null,
        // Not Attachment.fromData: it needs Android's Base64.
        listOf(Attachment(RequestCredentialMessage.INDY_CREDENTIAL_REQUEST_ATTACHMENT_ID, data = AttachmentData(base64 = "cmVxdWVzdA=="))),
    )

    @Test
    fun `no answer asks for its reply on the same connection`() {
        val answers = listOf(
            request,
            PresentationMessage(null, emptyList()),
            CredentialProblemReportMessage("thread"),
            PresentationProblemReportMessage("thread"),
        )
        answers.forEach { assertFalse(it.type, it.requestResponse()) }
    }

    @Test
    fun `a stored credential request is read back as the same message`() {
        MessageSerializer.registerMessage(RequestCredentialMessage.type, RequestCredentialMessage::class)
        request.thread = ThreadDecorator("thread")
        // As the SDK stores it: with the legacy prefix.
        request.replaceNewDidCommPrefixWithLegacyDidSov()
        val again = MessageSerializer.decodeFromString(request.toJsonString()) as RequestCredentialMessage
        assertEquals(request.toJsonString(), again.toJsonString())
        assertEquals(request.id, again.id)
        assertEquals("thread", again.threadId)
    }
}
