import XCTest
@testable import OneTwoIdSDK

final class GenesisCacheTest: XCTestCase {
    private let genesis = Data(#"{"reqSignature":{},"txn":{"data":{"data":{"alias":"Node1"}}}}"#.utf8)
    private let signer = TestMinisign()
    private let attacker = TestMinisign(keyId: [8, 7, 6, 5, 4, 3, 2, 1])
    private var sha: String { GenesisCache.sha256(genesis) }
    private var directory: URL!

    override func setUp() {
        FakePlatform.reset()
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("genesis-\(UUID().uuidString)")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: directory)
    }

    private func ledger(_ sha256: String, signed: Bool = true, more: String = "") -> FakePlatform.Answer {
        let signature = signed ? #","signatureUrl":"\#(FakePlatform.url)/genesis.minisig""# : ""
        return .init(200, #"{"indyNamespace":"12id","genesis":{"url":"\#(FakePlatform.url)/genesis","sha256":"\#(sha256)"\#(signature)}\#(more)}"#)
    }

    private func cache(trusted: [String]? = nil) throws -> GenesisCache {
        return try GenesisCache(directory: directory, client: FakePlatform.client(), trustedKeys: trusted ?? [signer.publicKey])
    }

    /// A genesis this SDK already verified: the file and its signature.
    private func putInCache(signature: String?) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try genesis.write(to: directory.appendingPathComponent("genesis-\(sha).txn"))
        try signature?.write(to: directory.appendingPathComponent("genesis-\(sha).txn.minisig"), atomically: true, encoding: .utf8)
    }

    private var files: [String] {
        return ((try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []).sorted()
    }

    private func assertRefused(_ known: String? = nil, _ line: UInt = #line) async {
        await assertThrows("ledgerUnavailable", { try await cache().resolve(knownSha256: known) }, line: line) {
            if case .ledgerUnavailable = $0 { return true }
            return false
        }
    }

    func testDownloadsVerifiesAndCachesTheGenesisWithItsSignature() async throws {
        let signature = try signer.sign(genesis)
        FakePlatform.enqueue(ledger(sha))
        FakePlatform.enqueue(.init(data: genesis))
        FakePlatform.enqueue(.init(200, signature))

        let resolved = try await cache().resolve(knownSha256: nil)

        XCTAssertEqual(resolved.sha256, sha)
        XCTAssertEqual(try Data(contentsOf: resolved.file), genesis)
        XCTAssertEqual(files, ["genesis-\(sha).txn", "genesis-\(sha).txn.minisig"])
    }

    func testThePlatformSaysWhereTheLedgerIsReadAndOnlyOverHttps() async throws {
        try putInCache(signature: try signer.sign(genesis))
        func readUrl(_ more: String) async throws -> String? {
            FakePlatform.enqueue(ledger(sha, more: more))
            return try await cache().resolve(knownSha256: sha, knownReadUrl: "https://old").readUrl
        }
        let proxy = #","vdrProxyUrl":"https://vdr""#

        var url = try await readUrl(proxy + #","reads":"https""#)
        XCTAssertEqual(url, "https://vdr")
        url = try await readUrl(proxy + #","reads":"ports""#)
        XCTAssertNil(url)
        // A platform from before the setting: its proxy could not answer a question about revocation.
        url = try await readUrl(proxy)
        XCTAssertNil(url)
        for more in [#","reads":"https""#, #","reads":"https","vdrProxyUrl":"http://vdr""#] {
            FakePlatform.enqueue(ledger(sha, more: more))
            await assertRefused(sha)
        }
    }

    func testOfflineTheLedgerIsReadWhereItWasTheLastTime() async throws {
        try putInCache(signature: try signer.sign(genesis))
        let resolved = try await cache().resolve(knownSha256: sha, knownReadUrl: "https://vdr")
        XCTAssertEqual(resolved.readUrl, "https://vdr")
    }

    /// The platform is the attacker here: the checksum matches and the signature is valid, by its own key.
    func testAGenesisSignedByAKeyTheAppDoesNotTrustIsRefusedAndNothingIsCached() async throws {
        FakePlatform.enqueue(ledger(sha))
        FakePlatform.enqueue(.init(data: genesis))
        FakePlatform.enqueue(.init(200, try attacker.sign(genesis)))
        await assertRefused()
        XCTAssertEqual(files, [])
    }

    func testAGenesisWithoutAPublishedSignatureIsRefused() async throws {
        FakePlatform.enqueue(ledger(sha, signed: false))
        FakePlatform.enqueue(.init(data: genesis))
        await assertRefused()
        XCTAssertEqual(files, [])
    }

    func testACachedFileWithoutASignatureIsDownloadedAndVerifiedAgain() async throws {
        try putInCache(signature: nil)
        FakePlatform.enqueue(ledger(sha))
        FakePlatform.enqueue(.init(data: genesis))
        FakePlatform.enqueue(.init(200, try signer.sign(genesis)))

        _ = try await cache().resolve(knownSha256: sha)

        XCTAssertEqual(FakePlatform.requests.count, 3)
        XCTAssertEqual(files.count, 2)
    }

    func testOfflineACachedFileWhoseSignatureIsNotFromATrustedKeyIsNotUsed() async throws {
        try putInCache(signature: try attacker.sign(genesis))
        await assertRefused(sha)
    }

    func testAKeyThatIsNotAMinisignPublicKeyIsAConfigurationError() async {
        await assertThrows("invalidConfiguration", { try cache(trusted: ["not a key"]) }) {
            if case .invalidConfiguration = $0 { return true }
            return false
        }
    }

    func testACachedFileMatchingThePlatformChecksumIsNotDownloadedAgain() async throws {
        try putInCache(signature: try signer.sign(genesis))
        FakePlatform.enqueue(ledger(sha))
        let resolved = try await cache().resolve(knownSha256: sha)
        XCTAssertEqual(resolved.sha256, sha)
        XCTAssertEqual(FakePlatform.requests.count, 1)
    }

    func testAChecksumMismatchIsRefusedAndNothingIsCached() async {
        FakePlatform.enqueue(ledger(String(repeating: "0", count: 64)))
        FakePlatform.enqueue(.init(data: genesis))
        await assertRefused()
        XCTAssertEqual(files, [])
    }

    func testARotatedGenesisReplacesTheOldCachedFile() async throws {
        let old = String(repeating: "1", count: 64)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try Data("old".utf8).write(to: directory.appendingPathComponent("genesis-\(old).txn"))
        try Data("old".utf8).write(to: directory.appendingPathComponent("genesis-\(old).txn.minisig"))
        FakePlatform.enqueue(ledger(sha))
        FakePlatform.enqueue(.init(data: genesis))
        FakePlatform.enqueue(.init(200, try signer.sign(genesis)))

        _ = try await cache().resolve(knownSha256: old)

        XCTAssertEqual(files, ["genesis-\(sha).txn", "genesis-\(sha).txn.minisig"])
    }

    func testOfflineThePreviouslyVerifiedFileIsUsed() async throws {
        try putInCache(signature: try signer.sign(genesis))
        let resolved = try await cache().resolve(knownSha256: sha)
        XCTAssertEqual(resolved.sha256, sha)
    }

    func testOfflineWithoutACachedFileReportsLedgerUnavailable() async {
        await assertRefused()
    }
}
