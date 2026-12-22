import XCTest
@testable import OneTwoIdSDK

/// A second answer to the same offer waits for the first; other offers do not.
final class ItemLocksTest: XCTestCase {
    func testASecondTapWaitsUntilTheFirstAnswerIsSent() async {
        let locks = ItemLocks()
        let clock = TestClock()
        let order = Locked([String]())
        let first = Task {
            await locks.withLock("offer-1") {
                order.withValue { $0.append("first") }
                try? await clock.sleep(5)
                order.withValue { $0.append("first sent") }
            }
        }
        await clock.settle()
        let second = Task { await locks.withLock("offer-1") { order.withValue { $0.append("second") } } }
        await clock.settle()
        let other = Task { await locks.withLock("offer-2") { order.withValue { $0.append("other offer") } } }
        await other.value
        XCTAssertEqual(order.withValue { $0 }, ["first", "other offer"])

        await clock.advance(by: 5)
        await first.value
        await second.value
        XCTAssertEqual(order.withValue { $0 }, ["first", "other offer", "first sent", "second"])
    }

    func testAFailedAnswerFreesTheOfferForTheNextTry() async {
        let locks = ItemLocks()
        try? await locks.withLock("offer-1") { throw URLError(.notConnectedToInternet) }
        let result = await locks.withLock("offer-1") { "sent" }
        XCTAssertEqual(result, "sent")
    }
}
