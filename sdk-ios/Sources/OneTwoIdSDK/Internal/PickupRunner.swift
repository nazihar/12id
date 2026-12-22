import Foundation

/// The two pickup operations the delivery schedule needs; `PickupRunner` in the app, a fake in tests.
protocol Pickups: Sendable {
    /// One batch pickup; the number of messages it delivered, or nil when no batch came back in time.
    func batch(_ reason: String) async -> Int?

    /// Batches until one comes back empty (true), or until `timeout` or a failed batch (false).
    @discardableResult
    func drain(_ reason: String, timeout: TimeInterval) async -> Bool
}

/**
 Sends every mediator pickup the SDK makes (windows, foreground drain, sync, idle), one at a time. The framework reports each
 batch once its messages are handled (`onPickupCompleted`, passed on to ``completed(messageCount:)``).
*/
final class PickupRunner: Pickups, @unchecked Sendable {
    private let send: @Sendable () async throws -> Void
    private let batchTimeout: TimeInterval
    private let clock: DeliveryClock
    private let lock = AsyncLock()
    private let answer = Locked<OneShot<Int?>?>(nil)

    init(batchTimeout: TimeInterval = 15, clock: DeliveryClock = SystemClock(), send: @escaping @Sendable () async throws -> Void) {
        self.batchTimeout = batchTimeout
        self.clock = clock
        self.send = send
    }

    func completed(messageCount: Int) {
        answer.withValue { $0 }?.resolve(messageCount)
    }

    func batch(_ reason: String) async -> Int? {
        return await lock.withLock { await batchLocked(reason, timeout: batchTimeout) }
    }

    func drain(_ reason: String, timeout: TimeInterval) async -> Bool {
        return await lock.withLock {
            let deadline = clock.now + timeout
            while true {
                let left = deadline - clock.now
                guard left > 0, let count = await batchLocked(reason, timeout: min(batchTimeout, left)) else {
                    return false
                }
                if count == 0 {
                    return true
                }
            }
        }
    }

    private func batchLocked(_ reason: String, timeout: TimeInterval) async -> Int? {
        if Task.isCancelled {
            return nil
        }
        // Rare by design (on-demand delivery), so one line per pickup is affordable at info.
        SdkLog.info("mediator pickup (\(reason))")
        let next = OneShot<Int?>()
        answer.withValue { $0 = next }
        // The mediator deletes what it hands over, so iOS must not suspend the app before the batch is handled.
        let background = BackgroundTime("1·2 iD mediator pickup")
        defer { background.end() }

        let expiry = Task { [clock] in
            try? await clock.sleep(timeout)
            next.resolve(nil)
        }
        // Not awaited: a send can take longer than the time this batch has.
        Task { [send] in
            do {
                try await send()
            } catch {
                SdkLog.warn("mediator pickup failed", error)
                next.resolve(nil)
            }
        }
        let count = await withTaskCancellationHandler {
            await next.wait()
        } onCancel: {
            next.resolve(nil)
        }
        expiry.cancel()
        return count
    }
}
