import XCTest
@testable import OneTwoIdSDK

/// On-demand delivery: when the wallet asks the mediator for messages (virtual time).
final class DeliverySchedulerTest: XCTestCase {
    /// Records every pickup with its time; batches answer from `counts`, then 0.
    private final class FakePickups: Pickups, @unchecked Sendable {
        struct Call: Equatable {
            let at: TimeInterval
            let reason: String
        }

        private struct State {
            var calls = [Call]()
            var counts: [Int?]
        }

        private let clock: TestClock
        private let state: Locked<State>
        var onBatch: @Sendable (Int) -> Void = { _ in }

        init(_ clock: TestClock, counts: [Int?] = []) {
            self.clock = clock
            self.state = Locked(State(counts: counts))
        }

        var calls: [Call] { state.withValue { $0.calls } }

        func times(_ reason: String) -> [TimeInterval] {
            return calls.filter { $0.reason == reason }.map { $0.at }
        }

        func batch(_ reason: String) async -> Int? {
            clock.touch()
            let at = clock.now
            let (count, number) = state.withValue { state -> (Int?, Int) in
                state.calls.append(Call(at: at, reason: reason))
                return (state.counts.isEmpty ? 0 : state.counts.removeFirst(), state.calls.count)
            }
            onBatch(number)
            return count
        }

        func drain(_ reason: String, timeout: TimeInterval) async -> Bool {
            while true {
                guard let count = await batch(reason) else {
                    return false
                }
                if count == 0 {
                    return true
                }
            }
        }
    }

    /// Long enough for every window, drain and tail to finish.
    private let runOut: TimeInterval = 200
    private let offer = DeliverySignal.event(.offerReceived(offerId: "offer-1"))
    private let clock = TestClock()

    func testNothingPollsWhileIdle() async {
        let pickups = FakePickups(clock)
        let delivery = DeliveryScheduler(pickups: pickups, clock: clock)
        await clock.advance(by: 600)
        XCTAssertTrue(pickups.calls.isEmpty)
        delivery.stop()
    }

    func testAWindowPollsEverySecondFiveTimesThenEveryTwoSecondsUntilItsTimeout() async {
        let pickups = FakePickups(clock)
        let delivery = DeliveryScheduler(pickups: pickups, clock: clock)
        delivery.open(timeout: 15) { _ in false }
        await clock.advance(by: runOut)
        XCTAssertEqual(pickups.times("window"), [1, 2, 3, 4, 5, 7, 9, 11, 13])
    }

    func testAWindowEndsWhenItsEventArrives() async {
        let pickups = FakePickups(clock)
        let delivery = DeliveryScheduler(pickups: pickups, clock: clock)
        let offer = offer
        // The third pickup delivers the offer: the event comes before the batch returns.
        pickups.onBatch = { if $0 == 3 { delivery.signal(offer) } }
        delivery.open(timeout: 30) { $0 == offer }
        await clock.advance(by: runOut)
        XCTAssertEqual(pickups.calls.count, 3)
    }

    func testAProofAnswersWindowEndsWithItsAcknowledgementNotWithTheEventForTheApp() async {
        let pickups = FakePickups(clock)
        let delivery = DeliveryScheduler(pickups: pickups, clock: clock)
        pickups.onBatch = {
            if $0 == 1 { delivery.signal(.event(.proofSent(requestId: "p"))) }
            if $0 == 2 { delivery.signal(.proofAcknowledged(requestId: "p")) }
        }
        delivery.open(timeout: 30) { $0 == .proofAcknowledged(requestId: "p") }
        await clock.advance(by: runOut)
        XCTAssertEqual(pickups.times("window"), [1, 2])
    }

    func testAnUnrelatedEventLeavesTheWindowOpen() async {
        let pickups = FakePickups(clock)
        let delivery = DeliveryScheduler(pickups: pickups, clock: clock)
        let offer = offer
        pickups.onBatch = { if $0 == 1 { delivery.signal(.event(.proofSent(requestId: "p"))) } }
        delivery.open(timeout: 4) { $0 == offer }
        await clock.advance(by: runOut)
        XCTAssertEqual(pickups.times("window"), [1, 2, 3])
    }

    func testAFullBatchIsFollowedAtOnceByAnotherPickup() async {
        let pickups = FakePickups(clock, counts: [DeliveryScheduler.fullBatch, 3])
        let delivery = DeliveryScheduler(pickups: pickups, clock: clock)
        delivery.open(timeout: 2.5) { _ in false }
        await clock.advance(by: runOut)
        XCTAssertEqual(pickups.times("window"), [1, 1, 2])
    }

    func testWindowsShareOnePollingLoopAndANewOneStartsFastAgain() async {
        let pickups = FakePickups(clock)
        let delivery = DeliveryScheduler(pickups: pickups, clock: clock)
        let offer = offer
        delivery.open(timeout: 30) { $0 == .event(.connectionCompleted(connectionId: "c")) }
        await clock.advance(by: 8.5)
        XCTAssertEqual(pickups.times("window"), [1, 2, 3, 4, 5, 7])
        delivery.open(timeout: 30) { $0 == offer }
        // The loop's pending 2 s pause still ends at 9 s; the second window made the next one 1 s.
        await clock.advance(by: 2)
        XCTAssertEqual(pickups.times("window"), [1, 2, 3, 4, 5, 7, 9, 10])
        delivery.signal(.event(.connectionCompleted(connectionId: "c")))
        delivery.signal(offer)
        await clock.advance(by: runOut)
        XCTAssertEqual(pickups.calls.count, 8)
    }

    func testComingToTheForegroundDrainsOnce() async {
        let pickups = FakePickups(clock, counts: [DeliveryScheduler.fullBatch, 2])
        let delivery = DeliveryScheduler(pickups: pickups, clock: clock)
        delivery.onForeground()
        await clock.advance(by: runOut)
        XCTAssertEqual(pickups.times("foreground"), [0, 0, 0])
        XCTAssertEqual(pickups.calls.count, 3)
    }

    func testTheSyncTailChecksThreeTimesInThe32SecondsAfterASync() async {
        let pickups = FakePickups(clock)
        let delivery = DeliveryScheduler(pickups: pickups, clock: clock)
        delivery.tail()
        await clock.advance(by: runOut)
        XCTAssertEqual(pickups.times("tail"), [10, 20, 32])
    }

    func testASecondSyncRestartsTheTail() async {
        let pickups = FakePickups(clock)
        let delivery = DeliveryScheduler(pickups: pickups, clock: clock)
        delivery.tail()
        await clock.advance(by: 15)
        delivery.tail()
        await clock.advance(by: runOut)
        XCTAssertEqual(pickups.times("tail"), [10, 25, 35, 47])
    }

    func testTheTailSkipsACheckWhileAWindowIsPollingAnyway() async {
        let pickups = FakePickups(clock)
        let delivery = DeliveryScheduler(pickups: pickups, clock: clock)
        delivery.tail()
        await clock.advance(by: 9.5)
        delivery.open(timeout: 5) { _ in false }
        await clock.advance(by: runOut)
        XCTAssertEqual(pickups.times("tail"), [20, 32])
    }

    func testIdlePollingRunsOnlyWhenConfiguredAndOnlyInTheForeground() async {
        let pickups = FakePickups(clock)
        let delivery = DeliveryScheduler(pickups: pickups, idlePollInterval: 15, clock: clock)
        await clock.advance(by: 60)
        XCTAssertTrue(pickups.calls.isEmpty, "no idle poll before the app is in the foreground")
        delivery.onForeground()
        await clock.advance(by: 46)
        XCTAssertEqual(pickups.calls.map { $0.at }, [60, 75, 90, 105])
        delivery.onBackground()
        await clock.advance(by: 60)
        XCTAssertEqual(pickups.calls.count, 4)
    }

    func testGoingToTheBackgroundKeepsAWindowRunning() async {
        let pickups = FakePickups(clock)
        let delivery = DeliveryScheduler(pickups: pickups, clock: clock)
        delivery.open(timeout: 3) { _ in false }
        delivery.onBackground()
        await clock.advance(by: runOut)
        XCTAssertEqual(pickups.times("window"), [1, 2])
    }

    func testAwaitIdleReturnsOnceTheWindowAndTheTailAreDone() async {
        let pickups = FakePickups(clock)
        let delivery = DeliveryScheduler(pickups: pickups, clock: clock)
        delivery.open(timeout: 5) { _ in false }
        delivery.tail()
        let returnedAt = Locked<TimeInterval?>(nil)
        let clock = clock
        let waiting = Task {
            await delivery.awaitIdle()
            returnedAt.withValue { $0 = clock.now }
        }
        await clock.advance(by: runOut)
        await waiting.value
        XCTAssertEqual(returnedAt.withValue { $0 }, 32)
    }

    func testAwaitIdleReturnsAtOnceWhenNothingRuns() async {
        let delivery = DeliveryScheduler(pickups: FakePickups(clock), clock: clock)
        await delivery.awaitIdle()
    }

    func testAFailingPickupDoesNotStopTheWindow() async {
        let pickups = FakePickups(clock, counts: [nil])
        let delivery = DeliveryScheduler(pickups: pickups, clock: clock)
        delivery.open(timeout: 3) { _ in false }
        await clock.advance(by: runOut)
        XCTAssertEqual(pickups.calls.count, 2)
    }

    func testStoppingEndsEverythingAndNothingStartsAgain() async {
        let pickups = FakePickups(clock)
        let delivery = DeliveryScheduler(pickups: pickups, idlePollInterval: 15, clock: clock)
        delivery.open(timeout: 30) { _ in false }
        delivery.tail()
        await clock.advance(by: 1.5)
        delivery.stop()
        delivery.open(timeout: 30) { _ in false }
        delivery.tail()
        delivery.onForeground()
        await clock.advance(by: runOut)
        XCTAssertEqual(pickups.times("window"), [1])
        XCTAssertEqual(pickups.calls.count, 1)
    }
}
