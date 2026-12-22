
import Foundation

public class HttpOutboundTransport: OutboundTransport {
    let logger = AgentLogger(category: "HttpOutboundTransport")
    let agent: Agent

    public init(_ agent: Agent) {
        self.agent = agent
    }

    public func sendPackage(_ package: OutboundPackage) async throws {
        logger.debug("Sending outbound message to endpoint \(package.endpoint)")

        var request = URLRequest(url: try AgentHttpClient.url(package.endpoint))
        request.httpMethod = "POST"
        request.httpBody = try JSONEncoder().encode(package.payload)
        request.addValue(DidCommMimeType.V1.rawValue, forHTTPHeaderField: "Content-Type")

        // 12id fork change (I4): a status outside 2xx is a failed send, and a 429 is sent again after its Retry-After.
        let (data, _) = try await agent.httpClient.data(for: request)

        if data.count > 0 {
            let encryptedMessage = try JSONDecoder().decode(EncryptedMessage.self, from: data)
            try await agent.receiveMessage(encryptedMessage)
        } else if package.responseRequested && agent.agentConfig.mediatorEmptyReturnRetryInterval > 0 {
            // 12id fork change (I3): an interval of 0 or less leaves this pickup to the caller too.
            logger.debug("Requested response but got no data. Will initiate message pickup if necessary.")
            let delay = UInt64(agent.agentConfig.mediatorEmptyReturnRetryInterval * 1_000_000_000)
            Task { [agent, logger] in
                do {
                    try await Task.sleep(nanoseconds: delay)
                    try await agent.mediationRecipient.pickupMessages()
                } catch {
                    logger.warning("Message pickup after an empty response failed: \(error)")
                }
            }
        } else {
            logger.debug("No data received")
        }
    }
}
