import Foundation

/// 12id fork change (I10): the keys the mediator confirmed. Each waiting update takes its own key.
final class KeylistConfirmations {
    private let lock = NSLock()
    private var keys = Set<String>()

    func confirm(_ key: String) {
        lock.lock()
        defer { lock.unlock() }
        keys.insert(key)
    }

    func take(_ key: String) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return keys.remove(key) != nil
    }
}
