import Foundation

/// 12id fork change (I7): an offer or request stays listed while its answer is being sent, so a second tap must not build a
/// second answer.
final class AnswerGuard {
    private let lock = NSLock()
    private var recordIds = Set<String>()

    func answering<T>(_ recordId: String, _ body: () async throws -> T) async throws -> T {
        guard begin(recordId) else {
            throw AriesFrameworkError.frameworkError("An answer for \(recordId) is already being sent")
        }
        defer { end(recordId) }
        return try await body()
    }

    private func begin(_ recordId: String) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return recordIds.insert(recordId).inserted
    }

    private func end(_ recordId: String) {
        lock.lock()
        defer { lock.unlock() }
        recordIds.remove(recordId)
    }
}
