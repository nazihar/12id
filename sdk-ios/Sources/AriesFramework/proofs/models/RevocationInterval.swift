
import Foundation

public struct RevocationInterval {
    public let from: Int?
    public let to: Int?

    public init(from: Int?, to: Int?) {
        self.from = from
        self.to = to
    }
}

extension RevocationInterval: Codable {
    private enum CodingKeys: String, CodingKey {
        case from, to
    }
}
