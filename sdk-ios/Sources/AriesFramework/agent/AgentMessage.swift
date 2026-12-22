
import Foundation

public class AgentMessage: Codable {
    var id: String
    var type: String
    var thread: ThreadDecorator?
    var transport: TransportDecorator?

    public var threadId: String {
        return thread?.threadId ?? id
    }

    private enum CodingKeys: String, CodingKey {
        case id = "@id", type = "@type", thread = "~thread", transport = "~transport"
    }

    public init(id: String? = nil, type: String) {
        self.id = id ?? UUID().uuidString
        self.type = type
    }

    public func createOutboundMessage(connection: ConnectionRecord) -> OutboundMessage {
        return OutboundMessage(payload: self, connection: connection)
    }

    func requestResponse() -> Bool {
        return true
    }

    /// 12id fork change (I7): whether the answer may come back on the connection that carries this message. A credential or an
    /// acknowledgement written into a connection that dropped is lost, so those come through the mediator.
    func acceptsAnswerOnSameConnection() -> Bool {
        return true
    }

    public static func generateId() -> String {
        return UUID().uuidString
    }

    public func toJsonString() -> String {
        let encoder = JSONEncoder()
        // swiftlint:disable:next force_try
        let data = try! encoder.encode(self)
        return String(data: data, encoding: .utf8)!
    }

    public func replaceNewDidCommPrefixWithLegacyDidSov() {
        self.type = Dispatcher.replaceNewDidCommPrefixWithLegacyDidSov(messageType: self.type)
    }
}
