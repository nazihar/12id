import XCTest
@testable import OneTwoIdSDK

/// The SDK's only path to the mediator: one pickup at a time, answered by the framework's `onPickupCompleted`.
final class PickupRunnerTest: XCTestCase {
    /// Like the framework over HTTP: the batch is handled, and reported, before `send` returns.
    private final class FakeMediator: @unchecked Sendable {
        struct State {
            var queue: [Int]
            var inFlight = 0
            var maxInFlight = 0
            var sends = 0
        }

        enum Mode { case answers, silent, refuses }

        let state: Locked<State>
        private let clock: TestClock
        private let mode: Mode
        private(set) var runner: PickupRunner!

        init(_ clock: TestClock, queue: [Int] = [], mode: Mode = .answers) {
            self.clock = clock
            self.mode = mode
            self.state = Locked(State(queue: queue))
            // A strong reference: a pickup nobody waits for any more can still start after the test has ended.
            self.runner = PickupRunner(batchTimeout: 15, clock: clock) { try await self.send() }
        }

        private func send() async throws {
            state.withValue { state in
                state.sends += 1
                state.inFlight += 1
                state.maxInFlight = max(state.maxInFlight, state.inFlight)
            }
            try await clock.sleep(0.1)
            let count = state.withValue { state -> Int in
                state.inFlight -= 1
                return state.queue.isEmpty ? 0 : state.queue.removeFirst()
            }
            switch mode {
            case .answers: runner.completed(messageCount: count)
            case .silent: break
            case .refuses: throw URLError(.notConnectedToInternet)
            }
        }
    }

    private let clock = TestClock()

    /// Runs `body` while the time moves on, and says when it returned.
    private func run<T: Sendable>(_ body: @escaping @Sendable () async -> T) async -> (T, TimeInterval) {
        let clock = clock
        let task = Task { () -> (T, TimeInterval) in
            let value = await body()
            return (value, clock.now)
        }
        return await clock.run(task)
    }

    func testABatchReturnsTheNumberOfMessagesItDelivered() async {
        let mediator = FakeMediator(clock, queue: [3])
        let (count, _) = await run { await mediator.runner.batch("window") }
        XCTAssertEqual(count, 3)
    }

    func testABatchThatNeverAnswersCountsAsFailedAfter15Seconds() async {
        let mediator = FakeMediator(clock, mode: .silent)
        let (count, returnedAt) = await run { await mediator.runner.batch("window") }
        XCTAssertNil(count)
        XCTAssertEqual(returnedAt, 15)
    }

    func testARefusedSendCountsAsFailedAtOnce() async {
        let mediator = FakeMediator(clock, mode: .refuses)
        let (count, returnedAt) = await run { await mediator.runner.batch("window") }
        XCTAssertNil(count)
        XCTAssertEqual(returnedAt, 0.1)
    }

    func testDrainAsksUntilABatchComesBackEmpty() async {
        let mediator = FakeMediator(clock, queue: [10, 10, 4])
        let (drained, _) = await run { await mediator.runner.drain("sync", timeout: 20) }
        XCTAssertTrue(drained)
        XCTAssertEqual(mediator.state.withValue { $0.sends }, 4)
    }

    func testDrainStopsAtAFailedBatch() async {
        let mediator = FakeMediator(clock, mode: .silent)
        let (drained, _) = await run { await mediator.runner.drain("sync", timeout: 60) }
        XCTAssertFalse(drained)
        XCTAssertEqual(mediator.state.withValue { $0.sends }, 1)
    }

    func testDrainGivesUpAtItsTimeout() async {
        let mediator = FakeMediator(clock, queue: Array(repeating: 10, count: 100))
        let (drained, returnedAt) = await run { await mediator.runner.drain("sync", timeout: 1) }
        XCTAssertFalse(drained)
        XCTAssertEqual(returnedAt, 1, accuracy: 0.001)
    }

    func testConcurrentCallersNeverOverlapAtTheMediator() async {
        let mediator = FakeMediator(clock)
        _ = await run {
            async let window = mediator.runner.batch("window")
            async let foreground = mediator.runner.drain("foreground", timeout: 20)
            async let tail = mediator.runner.batch("tail")
            async let sync = mediator.runner.drain("sync", timeout: 20)
            _ = await (window, foreground, tail, sync)
        }
        XCTAssertEqual(mediator.state.withValue { $0.maxInFlight }, 1)
        XCTAssertEqual(mediator.state.withValue { $0.sends }, 4)
    }

    func testACancelledCallerStopsWaiting() async {
        let mediator = FakeMediator(clock, mode: .silent)
        let task = Task { await mediator.runner.batch("window") }
        await clock.advance(by: 1)
        task.cancel()
        let count = await task.value
        XCTAssertNil(count)
        XCTAssertEqual(clock.now, 1)
    }
}
