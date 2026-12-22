import UIKit

/// Tells the wallet when the app comes to the foreground and leaves it; a fake in tests.
protocol AppLifecycle: Sendable {
    /// Calls `onForeground` at once when the app is in the foreground already. Ends when the returned value is stopped.
    @MainActor
    func observe(onForeground: @escaping @Sendable () -> Void, onBackground: @escaping @Sendable () -> Void) -> LifecycleObservation
}

protocol LifecycleObservation: Sendable {
    func stop()
}

struct SystemLifecycle: AppLifecycle {
    func observe(onForeground: @escaping @Sendable () -> Void, onBackground: @escaping @Sendable () -> Void) -> LifecycleObservation {
        return Observation(onForeground: onForeground, onBackground: onBackground)
    }

    private final class Observation: LifecycleObservation, @unchecked Sendable {
        private var tokens = [NSObjectProtocol]()

        @MainActor
        init(onForeground: @escaping @Sendable () -> Void, onBackground: @escaping @Sendable () -> Void) {
            // Opened by a push: nothing polls; sync() collects.
            let foreground = Locked(UIApplication.shared.applicationState != .background)
            let enter: @Sendable (Notification) -> Void = { _ in
                if foreground.withValue({ was in let entered = !was; was = true; return entered }) {
                    onForeground()
                }
            }
            let center = NotificationCenter.default
            // Not every kind of launch sends the first one.
            tokens.append(center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: nil, using: enter))
            tokens.append(center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: nil, using: enter))
            tokens.append(center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil) { _ in
                foreground.withValue { $0 = false }
                onBackground()
            })
            if foreground.withValue({ $0 }) {
                onForeground()
            }
        }

        func stop() {
            tokens.forEach { NotificationCenter.default.removeObserver($0) }
        }
    }
}
