package org.hyperledger.ariesframework.agent

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import org.hyperledger.ariesframework.InboundMessageContext
import org.hyperledger.ariesframework.OutboundMessage
import org.hyperledger.ariesframework.util.LoggerFactory

/** 12id fork change (F15): nobody handles this message or it cannot be read, so trying again cannot help. */
class UnsupportedMessageException(message: String, cause: Exception? = null) : Exception(message, cause)

class Dispatcher(val agent: Agent) {
    private val logger = LoggerFactory.getLogger(Dispatcher::class.java)
    var handlers = mutableMapOf<String, MessageHandler>()

    fun registerHandler(handler: MessageHandler) {
        handlers[handler.messageType] = handler
        handlers[replaceNewDidCommPrefixWithLegacyDidSov(handler.messageType)] = handler
    }

    suspend fun dispatch(messageContext: InboundMessageContext) {
        logger.debug("Dispatching message of type: ${messageContext.message.type}")
        val handler = handlers[messageContext.message.type]
            ?: throw UnsupportedMessageException("No handler for message type: ${messageContext.message.type}")

        val outboundMessage = try {
            handler.handle(messageContext)
        } catch (e: Exception) {
            logger.error("Failed to dispatch message of type: ${messageContext.message.type}")
            throw e
        }
        if (outboundMessage != null) {
            logger.debug("Finishing dispatch with message of type: ${outboundMessage.payload.type}")
            sendReply(outboundMessage)
        } else {
            logger.debug("Finishing dispatch without response")
        }
    }

    /**
     * 12id fork change (F15): sends an automatic reply (e.g. a credential acknowledgement), and once more when that
     * fails. The message itself was handled, so a lost reply is logged and not reported as a failure.
     */
    private suspend fun sendReply(message: OutboundMessage) {
        try {
            agent.messageSender.send(message)
            return
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            logger.warn("Reply of type ${message.payload.type} was not sent; trying once more: $e")
        }
        delay(REPLY_RETRY_MILLIS)
        try {
            agent.messageSender.send(message)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            logger.error("Reply of type ${message.payload.type} was not sent: $e")
        }
    }

    fun getHandlerForType(messageType: String): MessageHandler? {
        return handlers[messageType]
    }

    fun canHandleMessage(message: AgentMessage): Boolean {
        return handlers[message.type] != null
    }

    companion object {
        private const val REPLY_RETRY_MILLIS = 2_000L

        fun replaceNewDidCommPrefixWithLegacyDidSov(messageType: String): String {
            val didSovPrefix = "did:sov:BzCbsNYhMrjHiqZDTUASHg;spec"
            val didCommPrefix = "https://didcomm.org"

            if (messageType.startsWith(didCommPrefix)) {
                return messageType.replace(didCommPrefix, didSovPrefix)
            }

            return messageType
        }
    }
}
