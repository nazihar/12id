import XCTest
@testable import OneTwoIdSDK

/// A proof request is prepared once, a few at a time, and a failure is nobody's problem.
final class ProofPreparerTest: XCTestCase {
    private let clock = TestClock()
    private let prepared = Locked([String]())

    func testARequestIsPreparedOnceHoweverOftenTheAppLooksAtIt() async {
        let preparer = ProofPreparer { [prepared] id in prepared.withValue { $0.append(id) } }
        for id in ["request-1", "request-1", "request-2", "request-1"] {
            preparer.start(id)
            await clock.settle()
        }
        XCTAssertEqual(prepared.withValue { $0 }, ["request-1", "request-2"])
    }

    func testAtMostThreeArePreparedAtATime() async {
        let preparer = ProofPreparer { [prepared, clock] id in
            prepared.withValue { $0.append(id) }
            try await clock.sleep(5)
        }
        for id in ["a", "b", "c", "d", "e"] { preparer.start(id) }
        await clock.settle()
        XCTAssertEqual(prepared.withValue { $0.count }, 3)
        await clock.advance(by: 5)
        await clock.settle()
        XCTAssertEqual(prepared.withValue { $0.sorted() }, ["a", "b", "c", "d", "e"])
        await clock.advance(by: 5)
    }

    func testWithoutANetworkTheNextLookTriesAgain() async {
        let preparer = ProofPreparer { [prepared] id in
            let tries = prepared.withValue { tries -> Int in tries.append(id); return tries.count }
            if tries == 1 { throw URLError(.notConnectedToInternet) }
        }
        for _ in 0..<3 {
            preparer.start("request")
            await clock.settle()
        }
        XCTAssertEqual(prepared.withValue { $0.count }, 2)
    }

    func testAClosedWalletPreparesNothing() async {
        let preparer = ProofPreparer { [prepared] id in prepared.withValue { $0.append(id) } }
        preparer.stop()
        preparer.start("request")
        await clock.settle()
        XCTAssertEqual(prepared.withValue { $0 }, [])
    }
}

/// The proof is built while the platform says whether a face check is needed; it leaves only after that answer.
final class WhileCheckingTest: XCTestCase {
    private let clock = TestClock()
    private let steps = Locked([String]())

    private func answer(_ refusal: OneTwoIdError?) -> Task<Void, Error> {
        return Task { [clock, steps] in
            try await whileChecking({
                try await clock.sleep(5)
                if let refusal = refusal { throw refusal }
            }, { checked in
                steps.withValue { $0.append("built") }
                try await checked()
                steps.withValue { $0.append("sent") }
            })
        }
    }

    func testTheProofIsBuiltAtOnceAndSentAfterTheAnswer() async throws {
        let answer = answer(nil)
        await clock.settle()
        XCTAssertEqual(steps.withValue { $0 }, ["built"])
        await clock.advance(by: 5)
        try await answer.value
        XCTAssertEqual(steps.withValue { $0 }, ["built", "sent"])
    }

    func testANeededFaceCheckDropsTheBuiltProof() async {
        let answer = answer(.biometricRequired(exchangeId: "request"))
        await clock.settle()
        await clock.advance(by: 5)
        await assertThrows("biometricRequired", { try await answer.value }) {
            if case .biometricRequired = $0 { return true }
            return false
        }
        XCTAssertEqual(steps.withValue { $0 }, ["built"])
    }

    func testTheFaceCheckIsNamedEvenWhenTheProofFailsFirst() async {
        await assertThrows("biometricRequired", {
            try await whileChecking({
                try await Task.sleep(nanoseconds: 20_000_000)
                throw OneTwoIdError.biometricRequired(exchangeId: "request")
            }, { _ in throw URLError(.notConnectedToInternet) })
        }) {
            if case .biometricRequired = $0 { return true }
            return false
        }
    }

    func testAFailedProofIsReportedWhenNoFaceCheckIsNeeded() async throws {
        do {
            try await whileChecking({}, { _ in throw URLError(.notConnectedToInternet) })
            XCTFail("expected the error")
        } catch is URLError {}
    }
}
