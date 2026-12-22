import Foundation
internal import Semaphore

/// A value behind a lock.
final class Locked<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var value: Value

    init(_ value: Value) {
        self.value = value
    }

    func withValue<T>(_ body: (inout Value) throws -> T) rethrows -> T {
        lock.lock()
        defer { lock.unlock() }
        return try body(&value)
    }
}

/// The time the delivery schedule runs on; virtual in tests.
protocol DeliveryClock: Sendable {
    func sleep(_ seconds: TimeInterval) async throws

    /// Seconds since some fixed moment; also counts while the phone sleeps.
    var now: TimeInterval { get }
}

struct SystemClock: DeliveryClock {
    func sleep(_ seconds: TimeInterval) async throws {
        try await Task.sleep(nanoseconds: UInt64(max(seconds, 0) * 1_000_000_000))
    }

    var now: TimeInterval { Date().timeIntervalSinceReferenceDate }
}

/// A task that can say whether it still runs.
final class Job: @unchecked Sendable {
    private let finished = Locked(false)
    private let task = Locked<Task<Void, Never>?>(nil)

    init(_ body: @escaping @Sendable () async -> Void) {
        let finished = finished
        let started = Task.detached {
            await body()
            finished.withValue { $0 = true }
        }
        task.withValue { $0 = started }
    }

    var isActive: Bool {
        return !finished.withValue { $0 } && !(task.withValue { $0?.isCancelled } ?? true)
    }

    func cancel() {
        task.withValue { $0 }?.cancel()
    }

    func join() async {
        await task.withValue { $0 }?.value
    }
}

/// An answer that comes once, from whoever is first.
final class OneShot<Value: Sendable>: @unchecked Sendable {
    private enum State {
        case empty
        case waiting(CheckedContinuation<Value, Never>)
        case resolved(Value)
    }

    private let state = Locked(State.empty)

    func resolve(_ value: Value) {
        let continuation: CheckedContinuation<Value, Never>? = state.withValue { state in
            switch state {
            case .resolved:
                return nil
            case .empty:
                state = .resolved(value)
                return nil
            case .waiting(let continuation):
                state = .resolved(value)
                return continuation
            }
        }
        continuation?.resume(returning: value)
    }

    /// One caller at most.
    func wait() async -> Value {
        return await withCheckedContinuation { continuation in
            let value: Value? = state.withValue { state in
                if case .resolved(let value) = state {
                    return value
                }
                state = .waiting(continuation)
                return nil
            }
            if let value = value {
                continuation.resume(returning: value)
            }
        }
    }
}

/// One caller at a time, in the order they came.
final class AsyncLock: Sendable {
    private let semaphore = AsyncSemaphore(value: 1)

    func withLock<T>(_ body: () async throws -> T) async rethrows -> T {
        await semaphore.wait()
        defer { semaphore.signal() }
        return try await body()
    }
}

/// One lock per offer or proof request. An item stays pending until its answer is sent, so a second tap can come while the
/// first is still sending: it waits here, and then finds the item answered.
final class ItemLocks: Sendable {
    private let locks = Locked([String: AsyncLock]())

    func withLock<T>(_ id: String, _ body: () async throws -> T) async rethrows -> T {
        let lock = locks.withValue { locks -> AsyncLock in
            if let lock = locks[id] {
                return lock
            }
            let lock = AsyncLock()
            locks[id] = lock
            return lock
        }
        return try await lock.withLock(body)
    }
}
