import Foundation

/// Asks iOS to keep the app running until ``end()`` when the user leaves it, for at most the few seconds iOS allows. Nothing
/// to configure in the app, and no effect in the foreground.
final class BackgroundTime: Sendable {
    private let ended = DispatchSemaphore(value: 0)

    init(_ reason: String) {
        // iOS holds the app while the block runs, and calls it a second time with `expired` when the time is up.
        ProcessInfo.processInfo.performExpiringActivity(withReason: reason) { [ended] expired in
            if expired {
                ended.signal()
            } else {
                ended.wait()
            }
        }
    }

    func end() {
        ended.signal()
    }
}
