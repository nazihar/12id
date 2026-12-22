import XCTest
import IndyVdr
@testable import AriesFramework

/// 12id fork change (I21): a ledger that does not answer is told apart from one that refuses, and a dead pool is replaced.
final class LedgerUnreachableTest: XCTestCase {
    private var pools = [String]()

    /// Reads on "first"; a reopened pool is "second".
    private func read(_ answer: (String) throws -> String) async throws -> String {
        pools = []
        return try await reachingLedger("first", reopen: { _ in "second" }, read: { pool in
            pools.append(pool)
            return try answer(pool)
        })
    }

    private func assertUnreachable(_ expectedPools: [String], _ answer: (String) throws -> String) async {
        do {
            _ = try await read(answer)
            XCTFail("expected LedgerUnreachableError")
        } catch {
            XCTAssertTrue(error is LedgerUnreachableError, "\(error)")
        }
        XCTAssertEqual(pools, expectedPools)
    }

    func testNoAnswerIsUnreachableAndKeepsThePool() async {
        for error in [ErrorCode.PoolTimeout(message: "x"), .Connection(message: "x"), .PoolNoConsensus(message: "x")] {
            await assertUnreachable(["first"]) { _ in throw error }
        }
    }

    func testARefusalIsPassedOnAsItIs() async {
        do {
            _ = try await read { _ in throw ErrorCode.PoolRequestFailed(message: "not found") }
            XCTFail("expected the refusal")
        } catch ErrorCode.PoolRequestFailed {
            XCTAssertEqual(pools, ["first"])
        } catch {
            XCTFail("\(error)")
        }
    }

    func testADeadPoolIsReplacedAndTheReadMadeAgain() async throws {
        let reply = try await read { pool in
            if pool == "first" { throw ErrorCode.Resource(message: "Error sending networker event") }
            return "reply"
        }
        XCTAssertEqual(reply, "reply")
        XCTAssertEqual(pools, ["first", "second"])
    }

    func testTheReadIsMadeAgainOnlyOnce() async {
        await assertUnreachable(["first", "second"]) { _ in throw ErrorCode.Resource(message: "dead") }
    }

    func testTheNewPoolCanBeOffline() async {
        await assertUnreachable(["first", "second"]) { pool in
            if pool == "first" { throw ErrorCode.Resource(message: "dead") }
            throw ErrorCode.PoolTimeout(message: "x")
        }
    }

    /// The real library: an address it cannot connect to makes its network thread panic, as seen on phones after a spell
    /// offline. Neither replacing such a pool nor closing the ledger may hang or crash the app.
    func testAPoolWhoseThreadHasEndedIsReplacedAndClosed() async throws {
        var config = try TestHelper.getBaseConfig(name: "ledger")
        let genesis = try String(contentsOfFile: config.genesisPath, encoding: .utf8)
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).txn")
        try genesis.replacingOccurrences(of: "\"127.0.0.1\"", with: "\"no such host\"").write(to: file, atomically: true, encoding: .utf8)
        defer { try? FileManager.default.removeItem(at: file) }
        config.genesisPath = file.path

        let ledger = IndyLedgerService(agent: Agent(agentConfig: config, agentDelegate: nil))
        try await ledger.initialize()
        for _ in 1...3 {
            do {
                _ = try await ledger.getSchema(schemaId: "Th7MpTaRZVRYnPiabds81Y:2:none:1.0")
                XCTFail("expected LedgerUnreachableError")
            } catch {
                XCTAssertTrue(error is LedgerUnreachableError, "\(error)")
            }
        }
        // Long enough for the thread to be gone altogether: closing the pool then waited for ever.
        try await Task.sleep(nanoseconds: 1_000_000_000)
        try await ledger.close()
    }
}
