import Foundation
internal import Semaphore

/// Does the slow part of answering a proof request while the user reads it: what `prepare` reads and computes is kept by the
/// framework, and the answer finds it there or waits for it. Once for each request and at most three at a time. A failure
/// changes nothing for the app: the answer does the work itself, and the next look at the request tries again.
final class ProofPreparer: @unchecked Sendable {
    static let maxAtOnce = 3

    private struct State {
        var started = Set<String>()
        var isStopped = false
    }

    private let state = Locked(State())
    private let slots = AsyncSemaphore(value: ProofPreparer.maxAtOnce)
    private let prepare: @Sendable (String) async throws -> Void

    init(prepare: @escaping @Sendable (String) async throws -> Void) {
        self.prepare = prepare
    }

    func start(_ requestId: String) {
        guard state.withValue({ !$0.isStopped && $0.started.insert(requestId).inserted }) else {
            return
        }
        Task.detached { [self] in
            await slots.wait()
            defer { slots.signal() }
            guard !state.withValue({ $0.isStopped }) else {
                return
            }
            do {
                try await prepare(requestId)
            } catch {
                _ = state.withValue { $0.started.remove(requestId) }
                SdkLog.debug("proof request \(requestId) could not be prepared: \(error)")
            }
        }
    }

    /// The wallet closes: nothing more is started.
    func stop() {
        state.withValue { $0.isStopped = true }
    }
}
