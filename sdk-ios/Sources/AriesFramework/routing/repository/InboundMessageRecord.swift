import Foundation

/// 12id fork change (I8): a message collected from the mediator and not handled yet.
struct InboundMessageRecord: BaseRecord, Codable {
    static let type = "InboundMessageRecord"

    var id = InboundMessageRecord.generateId()
    var createdAt = Date()
    var tags: Tags?
    let message: EncryptedMessage
    var attempts = 0
    var nextAttemptAt = Date()

    init(message: EncryptedMessage, createdAt: Date) {
        self.message = message
        self.createdAt = createdAt
        self.nextAttemptAt = createdAt
    }

    func getTags() -> Tags {
        return tags ?? [:]
    }
}

class InboundMessageRepository: Repository<InboundMessageRecord> {}
