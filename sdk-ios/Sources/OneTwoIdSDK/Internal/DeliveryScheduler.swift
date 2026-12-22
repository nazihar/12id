import Foundation

/// What can end a window: the events the app sees, and the acknowledgement of a proof, which it does not (apps see
/// ``WalletEvent/proofSent(requestId:)``).
enum DeliverySignal: Equatable {
    case event(WalletEvent)
    case proofAcknowledged(requestId: String)
}

/**
 When the wallet asks the mediator for messages (on-demand delivery). Nothing polls while the app is idle: every message comes
 from something the customer's backend started, so either the app knows a reply is coming (a window) or the backend relays
 `wallet.sync_requested` as a push (sync).

 - **Windows**: after `connect`, `acceptOffer`, `respondToProofRequest` or `expectMessages`, poll every second for five polls,
   then every two seconds, until the expected event arrives or the window times out.
 - **Foreground drain**: one drain each time the app comes to the foreground, for anything a missed push left queued.
 - **Sync tail**: three polls in the 32 s after a sync. The platform sends at most one `wallet.sync_requested` per wallet per
   30 s, so a message queued right after a push gets no push of its own; the tail collects it. iOS may stop the app before
   the last one; the next foreground drain covers it.
 - **Idle polling**: only when the host app opted in with `OneTwoIdConfig.idlePollInterval`.
*/
final class DeliveryScheduler: @unchecked Sendable {
    static let fastInterval: TimeInterval = 1
    static let slowInterval: TimeInterval = 2
    static let fastPolls = 5
    /// The batch size the framework asks for.
    static let fullBatch = 10
    static let tailPolls: [TimeInterval] = [10, 20, 32]
    static let drainTimeout: TimeInterval = 20

    private struct Window {
        let id: UUID
        let match: @Sendable (DeliverySignal) -> Bool
        var deadline: Job?
    }

    private struct State {
        var windows = [Window]()
        var fastPolls = 0
        var loop: Job?
        var tail: Job?
        var foregroundDrain: Job?
        var idle: Job?
        var stopped = false
    }

    private let state = Locked(State())
    private let pickups: Pickups
    private let idlePollInterval: TimeInterval?
    private let clock: DeliveryClock

    init(pickups: Pickups, idlePollInterval: TimeInterval? = nil, clock: DeliveryClock = SystemClock()) {
        self.pickups = pickups
        self.idlePollInterval = idlePollInterval
        self.clock = clock
    }

    /// Polls until a signal matching `match` arrives, or for at most `timeout`.
    func open(timeout: TimeInterval, match: @escaping @Sendable (DeliverySignal) -> Bool) {
        let id = UUID()
        state.withValue { state in
            guard !state.stopped else {
                return
            }
            let deadline = Job { [weak self, clock] in
                guard (try? await clock.sleep(timeout)) != nil else {
                    return
                }
                self?.close(id)
            }
            state.windows.append(Window(id: id, match: match, deadline: deadline))
            // A new expectation starts fast again.
            state.fastPolls = 0
            if state.loop == nil {
                state.loop = Job { [weak self] in await self?.runWindows() }
            }
        }
    }

    /// Ends every window waiting for `signal`.
    func signal(_ signal: DeliverySignal) {
        let done: [Window] = state.withValue { state in
            let done = state.windows.filter { $0.match(signal) }
            state.windows.removeAll { window in done.contains { $0.id == window.id } }
            return done
        }
        done.forEach { $0.deadline?.cancel() }
    }

    /// Starts (or restarts) the follow-up polls after a sync.
    func tail() {
        state.withValue { state in
            guard !state.stopped else {
                return
            }
            state.tail?.cancel()
            state.tail = Job { [weak self, clock] in
                var elapsed: TimeInterval = 0
                for at in DeliveryScheduler.tailPolls {
                    guard (try? await clock.sleep(at - elapsed)) != nil, let self = self else {
                        return
                    }
                    elapsed = at
                    // A running window polls anyway.
                    if !self.windowsOpen {
                        await self.pickups.drain("tail", timeout: DeliveryScheduler.drainTimeout)
                    }
                }
            }
        }
    }

    func onForeground() {
        state.withValue { state in
            guard !state.stopped else {
                return
            }
            if state.foregroundDrain?.isActive != true {
                state.foregroundDrain = Job { [pickups] in
                    await pickups.drain("foreground", timeout: DeliveryScheduler.drainTimeout)
                }
            }
            if let interval = idlePollInterval, state.idle == nil {
                state.idle = Job { [weak self, clock] in
                    while (try? await clock.sleep(interval)) != nil, let self = self {
                        if !self.windowsOpen {
                            await self.pickups.drain("idle", timeout: DeliveryScheduler.drainTimeout)
                        }
                    }
                }
            }
        }
    }

    /// Stops idle polling. Windows and the sync tail run to their end: they are short and were asked for.
    func onBackground() {
        state.withValue { state in
            state.idle?.cancel()
            state.idle = nil
        }
    }

    /// Returns when no window, sync tail or foreground drain is running.
    func awaitIdle() async {
        while true {
            let running = state.withValue { [$0.loop, $0.tail, $0.foregroundDrain].compactMap { $0 }.filter { $0.isActive } }
            if running.isEmpty {
                return
            }
            for job in running {
                await job.join()
            }
        }
    }

    /// Ends everything; the wallet is closing.
    func stop() {
        let jobs: [Job?] = state.withValue { state in
            let jobs = state.windows.map { $0.deadline } + [state.loop, state.tail, state.foregroundDrain, state.idle]
            state = State()
            state.stopped = true
            return jobs
        }
        jobs.forEach { $0?.cancel() }
    }

    private func runWindows() async {
        var immediate = false
        while true {
            let pause: TimeInterval? = state.withValue { state in
                if state.windows.isEmpty {
                    state.loop = nil
                    return nil
                }
                if immediate {
                    return 0
                }
                state.fastPolls += 1
                return state.fastPolls <= DeliveryScheduler.fastPolls ? DeliveryScheduler.fastInterval : DeliveryScheduler.slowInterval
            }
            guard let pause = pause else {
                return
            }
            guard (try? await clock.sleep(pause)) != nil else {
                return
            }
            if !windowsOpen {
                continue
            }
            // A full batch means more is queued: ask again at once.
            immediate = await pickups.batch("window") == DeliveryScheduler.fullBatch
        }
    }

    private func close(_ id: UUID) {
        state.withValue { state in
            state.windows.removeAll { $0.id == id }
        }
    }

    private var windowsOpen: Bool {
        return state.withValue { !$0.windows.isEmpty }
    }
}
