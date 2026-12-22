import Foundation

/**
 12id fork change (I10): waits for a condition by asking for it. Upstream waited for a flag and cleared it when the wait
 began, so an answer that came before the wait was lost and the wait ran to its timeout.
*/
enum AsyncWaiter {
    static let tick: UInt64 = 200_000_000 // 0.2 seconds

    /// True when `condition` held within `timeout`, false when the time ran out.
    static func wait(timeout: TimeInterval = 20, until condition: () async throws -> Bool) async throws -> Bool {
        let deadline = Date(timeIntervalSinceNow: timeout)
        while true {
            if try await condition() {
                return true
            }
            if Date() > deadline {
                return false
            }
            try await Task.sleep(nanoseconds: tick)
        }
    }
}
