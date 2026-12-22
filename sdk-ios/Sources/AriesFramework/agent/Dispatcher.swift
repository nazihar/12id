
import Foundation

/// No handler exists for this message type, so trying again cannot help.
struct UnsupportedMessageError: Error {
    let messageType: String
}

public class Dispatcher {
    let agent: Agent
    let logger = AgentLogger(category: "Dispatcher")
    var handlers: [String: MessageHandler] = [:]
    var replyRetryNanoseconds: UInt64 = 2_000_000_000

    init(agent: Agent) {
        self.agent = agent
        registerProblemReportHandlers()
    }

    public func registerHandler(handler: MessageHandler) {
        handlers[handler.messageType] = handler
        handlers[Dispatcher.replaceNewDidCommPrefixWithLegacyDidSov(messageType: handler.messageType)] = handler
    }

    private func registerProblemReportHandlers() {
        registerHandler(handler: ProblemReportHandler(agent: agent, messageType: PresentationProblemReportMessage.type))
        registerHandler(handler: ProblemReportHandler(agent: agent, messageType: CredentialProblemReportMessage.type))
        registerHandler(handler: ProblemReportHandler(agent: agent, messageType: MediationProblemReportMessage.type))
    }

    func dispatch(messageContext: InboundMessageContext) async throws {
        logger.debug("Dispatching message of type: \(messageContext.message.type)")
        guard let handler = handlers[messageContext.message.type] else {
            throw UnsupportedMessageError(messageType: messageContext.message.type)
        }

        do {
            if let outboundMessage = try await handler.handle(messageContext: messageContext) {
                logger.debug("Finishing dispatch with message of type: \(outboundMessage.payload.type)")
                Task {
                    await sendReply(outboundMessage)
                }
            } else {
                logger.debug("Finishing dispatch without response")
            }
        } catch {
            logger.error("Failed to dispatch message of type: \(messageContext.message.type)")
            throw error
        }
    }

    /// 12id fork change (I9): upstream dropped the error of an automatic reply (e.g. a credential acknowledgement).
    private func sendReply(_ message: OutboundMessage) async {
        do {
            try await agent.messageSender.send(message: message)
        } catch {
            logger.warning("Reply of type \(message.payload.type) was not sent; trying once more: \(error)")
            do {
                try await Task.sleep(nanoseconds: replyRetryNanoseconds)
                try await agent.messageSender.send(message: message)
            } catch {
                logger.error("Reply of type \(message.payload.type) was not sent: \(error)")
            }
        }
    }

    func getHandlerForType(messageType: String) -> MessageHandler? {
        return handlers[messageType]
    }

    func canHandleMessage(_ message: AgentMessage) -> Bool {
        return handlers[message.type] != nil
    }

    static func replaceNewDidCommPrefixWithLegacyDidSov(messageType: String) -> String {
        let didSovPrefix = "did:sov:BzCbsNYhMrjHiqZDTUASHg;spec"
        let didCommPrefix = "https://didcomm.org"

        if messageType.starts(with: didCommPrefix) {
            return messageType.replacingOccurrences(of: didCommPrefix, with: didSovPrefix)
        }

        return messageType
    }
}
