import Foundation

/**
 12id fork change (I8): knows whether the mediator still owes an answer to a pickup.

 The mediator deletes messages when it hands them over, so closing the wallet between the pickup and its answer would lose
 them. Shutting down waits for the answer, and no new pickup starts.
*/
final class PickupTracker {
    private let lock = NSLock()
    private var askedAt: Date?
    private var closing = false

    /// False while the agent shuts down.
    func begin() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if !closing {
            askedAt = Date()
        }
        return !closing
    }

    func end() {
        lock.lock()
        defer { lock.unlock() }
        askedAt = nil
    }

    func setClosing(_ value: Bool) {
        lock.lock()
        defer { lock.unlock() }
        closing = value
    }

    /// An answer that has not come after half a minute is not coming.
    var isWaiting: Bool {
        lock.lock()
        defer { lock.unlock() }
        return askedAt.map { Date().timeIntervalSince($0) < 30 } ?? false
    }
}
