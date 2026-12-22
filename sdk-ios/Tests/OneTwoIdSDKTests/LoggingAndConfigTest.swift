import XCTest
@testable import AriesFramework
@testable import OneTwoIdSDK

/// The log floor, and what a configuration must hold.
final class LoggingAndConfigTest: XCTestCase {
    private let seen = Locked([String]())

    override func tearDown() {
        SdkLog.install(nil, minLevel: .info)
    }

    private func collect(_ minLevel: LogLevel) {
        SdkLog.install({ [seen] level, message, _ in seen.withValue { $0.append("\(level) \(message)") } }, minLevel: minLevel)
    }

    private func assertRefused(_ what: String, _ body: () throws -> Void, line: UInt = #line) async {
        await assertThrows("a refusal of \(what)", body, line: line) {
            if case .invalidConfiguration = $0 { return true }
            return false
        }
    }

    func testADebugLineDoesNotReachASinkConfiguredAtInfo() {
        collect(.info)
        SdkLog.debug("Proof request json: {...}")
        SdkLog.info("wallet ready")
        SdkLog.error("boom")
        XCTAssertEqual(seen.withValue { $0 }, ["info wallet ready", "error boom"])
    }

    func testTheFrameworkIsSilentBelowTheFloorAndSpeaksAboveIt() {
        collect(.info)
        let logger = AgentLogger(category: "ProofCommand")
        logger.debug("Proof request json: {}")
        logger.warning("Pickup messages failed")
        XCTAssertEqual(seen.withValue { $0 }, ["warn [ProofCommand] Pickup messages failed"])
    }

    func testOptingInToDebugDeliversFrameworkDebugLines() {
        collect(.debug)
        AgentLogger(category: "ConnectionService").debug("Connection record: {...}")
        XCTAssertEqual(seen.withValue { $0.count }, 1)
    }

    func testWithoutASinkNoLineIsBuilt() {
        SdkLog.install(nil, minLevel: .debug)
        SdkLog.error({ XCTFail("built"); return "" }())
        AgentLogger(category: "x").error({ XCTFail("built"); return "" }())
    }

    func testTheBaseUrlMustBeHttpsOutsideTheSimulator() async throws {
        try ConfigChecks.checkApiBaseUrl("https://api.12id.com", simulator: false)
        try ConfigChecks.checkApiBaseUrl("http://localhost:3500", simulator: true)
        for url in ["http://api.12id.com", "ftp://api.12id.com", "api.12id.com", "https://", ""] {
            await assertRefused("'\(url)'") { try ConfigChecks.checkApiBaseUrl(url, simulator: false) }
        }
    }

    func testIdlePollingIsOffByDefaultAndAtLeast10SecondsWhenSet() async throws {
        try ConfigChecks.checkIdlePollInterval(nil)
        try ConfigChecks.checkIdlePollInterval(10)
        try ConfigChecks.checkIdlePollInterval(60)
        for interval in [9.9, 1, 0, -1, .nan] {
            await assertRefused("\(interval)") { try ConfigChecks.checkIdlePollInterval(interval) }
        }
    }

    func testTheGenesisKeysMustBeMinisignPublicKeysAndAtLeastOne() async throws {
        let key = StagingGenesis.publicKey
        try ConfigChecks.checkGenesisPublicKeys([key])
        try ConfigChecks.checkGenesisPublicKeys([key, TestMinisign().publicKey])
        for keys in [[], ["not a key"], [key, ""]] {
            await assertRefused("\(keys)") { try ConfigChecks.checkGenesisPublicKeys(keys) }
        }
    }

    func testTheGenesisKeysDefaultToTheBuiltInOnes() {
        XCTAssertEqual(OneTwoIdConfig(apiBaseUrl: "https://api.12id.com") { "t" }.genesisPublicKeys, ConfigChecks.productionGenesisPublicKeys)
    }
}
