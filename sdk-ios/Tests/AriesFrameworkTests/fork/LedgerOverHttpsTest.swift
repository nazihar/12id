import XCTest
@testable import AriesFramework

/// 12id fork change (I23): the ledger read through an indy-vdr-proxy.
final class LedgerOverHttpsTest: XCTestCase {
    private struct NotNeeded: Error {}

    private func question(_ path: String..., times: [(name: String, time: Int)] = []) -> LedgerQuestion {
        return LedgerQuestion(path: path, times: times) { throw NotNeeded() }
    }

    private func ledger(_ answers: [StubHttp.Answer] = []) -> LedgerOverHttps {
        return LedgerOverHttps(http: StubHttp.client(answers), baseUrl: "https://vdr.test")
    }

    func testTheAnswerIsPassedOnAsItCame() async throws {
        let body = #"{"op":"REPLY","result":{"data":null}}"#
        let answer = try await ledger([.init(body: Data(body.utf8))]).read(question("schema", "S"))
        XCTAssertEqual(answer, body)
    }

    func testANameStaysOnePartOfThePath() throws {
        XCTAssertEqual(
            try ledger().url(question("cred_def", "ABC:3:CL:10:a b/../c?d#e")).absoluteString,
            "https://vdr.test/cred_def/ABC:3:CL:10:a%20b%2F..%2Fc%3Fd%23e")
    }

    func testTheTimesOfARevocationQuestionAreInTheQuery() throws {
        XCTAssertEqual(
            try ledger().url(question("rev_reg_delta", "R", times: [("from", 0), ("to", 1_798_000_000)])).absoluteString,
            "https://vdr.test/rev_reg_delta/R?from=0&to=1798000000")
    }

    func testAProxyThatCannotAskNowIsAnUnreachableLedger() async throws {
        for status in [409, 429, 500, 502, 503, 504] {
            // A 429 is sent twice more before it counts.
            let answers = Array(repeating: StubHttp.Answer(status: status), count: 3)
            do {
                _ = try await ledger(answers).read(question("schema", "S"))
                XCTFail("expected LedgerUnreachableError for \(status)")
            } catch {
                XCTAssertTrue(error is LedgerUnreachableError, "\(status): \(error)")
            }
        }
        // No answers left: the connection fails.
        do {
            _ = try await ledger().read(question("schema", "S"))
            XCTFail("expected LedgerUnreachableError")
        } catch {
            XCTAssertTrue(error is LedgerUnreachableError, "\(error)")
        }
    }

    func testARefusedQuestionIsNotAnUnreachableLedger() async throws {
        do {
            _ = try await ledger([.init(status: 400, body: Data("Invalid schema ID".utf8))]).read(question("schema", "S"))
            XCTFail("expected an error")
        } catch {
            XCTAssertFalse(error is LedgerUnreachableError)
            XCTAssertTrue("\(error)".contains("Invalid schema ID"), "\(error)")
        }
    }
}
