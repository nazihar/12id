import Foundation

/**
 12id fork change (I22): reads each thing once. Equal questions at the same moment share one read, and its answer is kept for
 the next ones, in memory only and at most `maxKept` of them (the least recently used goes first). A read that fails is not
 kept: everyone waiting for it gets the error, and the next question reads again.

 A read is a task of its own, so a caller that is cancelled does not take it away from the others.
*/
final class SharedReads<Key: Hashable, Value>: @unchecked Sendable {
    /// The native library's objects are safe to share, but not marked as such.
    private struct Kept: @unchecked Sendable {
        let value: Value
    }

    private struct Read {
        let id: UUID
        let task: Task<Kept, Error>
    }

    private let maxKept: Int
    private let lock = NSLock()
    private var reads = [Key: Read]()
    /// The least recently used first.
    private var order = [Key]()

    init(maxKept: Int) {
        self.maxKept = maxKept
    }

    func get(_ key: Key, _ read: @escaping () async throws -> Value) async throws -> Value {
        return try await task(key, read).value.value
    }

    /// Keeps `value` under a `key` it also answers.
    func put(_ key: Key, _ value: Value) {
        lock.lock()
        defer { lock.unlock() }
        if reads[key] == nil {
            let kept = Kept(value: value)
            keep(key, Read(id: UUID(), task: Task { kept }))
        }
    }

    /// The next question for anything reads again.
    func forget() {
        lock.lock()
        defer { lock.unlock() }
        reads = [:]
        order = []
    }

    private func task(_ key: Key, _ read: @escaping () async throws -> Value) -> Task<Kept, Error> {
        lock.lock()
        defer { lock.unlock() }
        if let running = reads[key] {
            order.removeAll { $0 == key }
            order.append(key)
            return running.task
        }
        let id = UUID()
        let task = Task.detached { () async throws -> Kept in
            do {
                return Kept(value: try await read())
            } catch {
                // Before the error is delivered, so whoever tries again after it finds nothing here.
                self.drop(key, id)
                throw error
            }
        }
        keep(key, Read(id: id, task: task))
        return task
    }

    private func keep(_ key: Key, _ read: Read) {
        reads[key] = read
        order.append(key)
        if order.count > maxKept {
            reads[order.removeFirst()] = nil
        }
    }

    private func drop(_ key: Key, _ id: UUID) {
        lock.lock()
        defer { lock.unlock() }
        if reads[key]?.id == id {
            reads[key] = nil
            order.removeAll { $0 == key }
        }
    }
}
