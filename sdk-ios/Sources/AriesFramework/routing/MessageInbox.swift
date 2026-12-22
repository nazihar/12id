import Foundation

/// The storage the inbox needs: `InboundMessageRepository` in the wallet, a fake in tests.
protocol InboxStore: AnyObject {
    func save(_ record: InboundMessageRecord) async throws
    func update(_ record: InboundMessageRecord) async throws
    func deleteById(_ id: String) async throws
    func getAll() async -> [InboundMessageRecord]
}

extension InboundMessageRepository: InboxStore {}

/**
 12id fork change (I8): keeps every message from the mediator until it is handled.

 The mediator deletes a message when it hands it over. Storing a credential then reads the ledger, so a lost connection, or
 iOS stopping the app at that moment, lost the credential for good. Messages (still encrypted) are saved in the wallet
 first and deleted once handled. What is left is tried again after the next pickup, with growing pauses, and at the
 next start; a message that still fails after a week is dropped.

 Handling must therefore be safe to repeat: `processOffer`, `processCredential` and `processRequest` recognise a message they
 have already recorded.
*/
actor MessageInbox {
    static let maxAge: TimeInterval = 7 * 24 * 3600
    static let firstPause: TimeInterval = 5
    static let maxPause: TimeInterval = 3600

    private let store: InboxStore
    private let handle: (EncryptedMessage) async throws -> Void
    private let now: () -> Date
    private let logger = AgentLogger(category: "MessageInbox")
    /// The actor can be re-entered while a message is handled; no message may be handled twice at once.
    private var handling = Set<String>()

    init(repository: InboxStore, now: @escaping () -> Date = Date.init, handle: @escaping (EncryptedMessage) async throws -> Void) {
        self.store = repository
        self.now = now
        self.handle = handle
    }

    var isIdle: Bool {
        return handling.isEmpty
    }

    /// Saves the whole batch, then handles it in order. One failing message does not stop the others.
    func receive(_ messages: [EncryptedMessage]) async {
        var records = [InboundMessageRecord]()
        for message in messages {
            let record = InboundMessageRecord(message: message, createdAt: now())
            handling.insert(record.id)
            do {
                try await store.save(record)
            } catch {
                // Still handle it: this is what happened before the inbox existed.
                logger.error("A message could not be saved before handling it: \(error)")
            }
            records.append(record)
        }
        for record in records {
            await process(record)
        }
        await replay()
    }

    /// Tries the messages left from earlier: those whose pause is over, or all of them.
    func replay(all: Bool = false) async {
        let waiting = await store.getAll().sorted { $0.createdAt < $1.createdAt }
        for record in waiting where !handling.contains(record.id) && (all || record.nextAttemptAt <= now()) {
            handling.insert(record.id)
            await process(record)
        }
    }

    private func process(_ record: InboundMessageRecord) async {
        defer { handling.remove(record.id) }
        do {
            try await handle(record.message)
        } catch let error where MessageInbox.isPermanent(error) {
            logger.warning("A message was dropped: \(error)")
        } catch {
            if now().timeIntervalSince(record.createdAt) > MessageInbox.maxAge {
                logger.error("A message was dropped after a week of failures: \(error)")
            } else {
                await postpone(record, error)
                return
            }
        }
        do {
            try await store.deleteById(record.id)
        } catch {
            logger.warning("A handled message could not be removed from the inbox: \(error)")
        }
    }

    private func postpone(_ record: InboundMessageRecord, _ error: Error) async {
        var record = record
        let pause = min(MessageInbox.firstPause * pow(2, Double(min(record.attempts, 20))), MessageInbox.maxPause)
        record.attempts += 1
        record.nextAttemptAt = now().addingTimeInterval(pause)
        logger.warning("A message could not be handled (attempt \(record.attempts)); it is kept: \(error)")
        do {
            try await store.update(record)
        } catch {
            logger.error("A failed message could not be updated in the inbox: \(error)")
        }
    }

    /// A message nobody handles, or that is not valid JSON of its type, fails the same way every time.
    static func isPermanent(_ error: Error) -> Bool {
        return error is UnsupportedMessageError || error is DecodingError
    }
}
