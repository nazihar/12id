import XCTest
@testable import AriesFramework

/// 12id fork change (I22): each thing is read once.
final class SharedReadsTest: XCTestCase {
    private actor Ledger {
        private(set) var reads = 0
        private var isOpen = false

        func open() { isOpen = true }

        /// Answers once the test opens the ledger.
        func read(_ answer: String = "answer") async throws -> String {
            reads += 1
            while !isOpen { try await Task.sleep(nanoseconds: 1_000_000) }
            return answer
        }
    }

    private struct NoNetwork: Error {}

    private let kept = SharedReads<String, String>(maxKept: 3)
    private let ledger = Ledger()

    private func waitForTheRead() async throws {
        while await ledger.reads == 0 { try await Task.sleep(nanoseconds: 1_000_000) }
    }

    func testEqualQuestionsAtOnceAreOneRead() async throws {
        let answers = (0..<46).map { _ in Task { [kept, ledger] in try await kept.get("registry") { try await ledger.read() } } }
        try await waitForTheRead()
        await ledger.open()
        for answer in answers {
            let value = try await answer.value
            XCTAssertEqual(value, "answer")
        }
        let reads = await ledger.reads
        XCTAssertEqual(reads, 1)
    }

    func testAnAnswerIsKeptForItsKeyOnly() async throws {
        let first = try await kept.get("one") { "first" }
        let again = try await kept.get("one") { "again" }
        let other = try await kept.get("other") { "other" }
        XCTAssertEqual([first, again, other], ["first", "first", "other"])
    }

    func testAFailedReadIsNotKept() async throws {
        do {
            _ = try await kept.get("one") { throw NoNetwork() }
            XCTFail("expected the error")
        } catch is NoNetwork {}
        let value = try await kept.get("one") { "answer" }
        XCTAssertEqual(value, "answer")
    }

    func testACallerThatGivesUpLeavesTheReadToTheOthers() async throws {
        let first = Task { [kept, ledger] in try await kept.get("one") { try await ledger.read() } }
        try await waitForTheRead()
        let second = Task { [kept, ledger] in try await kept.get("one") { try await ledger.read() } }
        first.cancel()
        await ledger.open()
        let value = try await second.value
        XCTAssertEqual(value, "answer")
        let reads = await ledger.reads
        XCTAssertEqual(reads, 1)
    }

    func testAnAnswerCanBeKeptUnderASecondKey() async throws {
        _ = try await kept.get("1000") { "first" }
        kept.put("900", "first")
        kept.put("1000", "not used")
        let values = [try await kept.get("900") { "again" }, try await kept.get("1000") { "again" }]
        XCTAssertEqual(values, ["first", "first"])
    }

    func testForgettingReadsAgain() async throws {
        _ = try await kept.get("one") { "old" }
        kept.forget()
        let value = try await kept.get("one") { "new" }
        XCTAssertEqual(value, "new")
    }

    func testOnlySoManyAreKeptAndTheLeastUsedGoesFirst() async throws {
        for key in ["1", "2", "3"] { _ = try await kept.get(key) { "first" } }
        _ = try await kept.get("1") { "again" }
        _ = try await kept.get("4") { "first" }
        let used = try await kept.get("1") { "again" }
        let unused = try await kept.get("2") { "again" }
        XCTAssertEqual([used, unused], ["first", "again"])
    }
}
