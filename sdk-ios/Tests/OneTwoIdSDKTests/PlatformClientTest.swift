import XCTest
@testable import OneTwoIdSDK

final class PlatformClientTest: XCTestCase {
    override func setUp() {
        FakePlatform.reset()
    }

    private func isPlatformError(_ error: OneTwoIdError, _ status: Int, containing text: String = "") -> Bool {
        guard case .platformError(let statusCode, let detail) = error else {
            return false
        }
        return statusCode == status && (text.isEmpty || detail.contains(text))
    }

    func testLedgerConfigIsParsedAndUnknownFieldsIgnored() async throws {
        FakePlatform.enqueue(.init(200, """
            {"indyNamespace":"12id:staging","genesis":{"url":"https://g/v1/genesis","sha256":"ab","signatureUrl":"https://g/sig",
             "signingPublicKey":"k"},"vdrProxyUrl":"https://vdr","extra":true}
            """))
        let config = try await FakePlatform.client().ledgerConfig()
        XCTAssertEqual(config.indyNamespace, "12id:staging")
        XCTAssertEqual(config.genesis.url, "https://g/v1/genesis")
        XCTAssertEqual(FakePlatform.requests.map { $0.pathAndQuery }, ["/v1/ledger"])
        XCTAssertNil(FakePlatform.requests[0].authorization)
    }

    func testMediatorInvitationSendsTheWalletToken() async throws {
        FakePlatform.enqueue(.init(200, #"{"invitationUrl":"https://m/invitation?oob=x"}"#))
        let url = try await FakePlatform.client(tokens: ["12id_wt_first"]).mediatorInvitation()
        XCTAssertEqual(url, "https://m/invitation?oob=x")
        XCTAssertEqual(FakePlatform.requests.map { $0.pathAndQuery }, ["/v1/wallet/mediator-invitation"])
        XCTAssertEqual(FakePlatform.requests[0].authorization, "Bearer 12id_wt_first")
    }

    func testARejectedTokenIsReplacedOnceByAskingTheProviderAgain() async throws {
        FakePlatform.enqueue(.init(401))
        FakePlatform.enqueue(.init(200, #"{"invitationUrl":"https://m/i"}"#))
        let url = try await FakePlatform.client(tokens: ["old", "new"]).mediatorInvitation()
        XCTAssertEqual(url, "https://m/i")
        XCTAssertEqual(FakePlatform.requests.map { $0.authorization }, ["Bearer old", "Bearer new"])
    }

    func testTwoRejectionsReportWalletTokenRejected() async {
        FakePlatform.enqueue(.init(401))
        FakePlatform.enqueue(.init(401))
        await assertThrows("walletTokenRejected", { try await FakePlatform.client(tokens: ["old", "still-old"]).mediatorInvitation() }) {
            if case .walletTokenRejected = $0 { return true }
            return false
        }
        XCTAssertEqual(FakePlatform.requests.count, 2)
    }

    func testOtherErrorStatusesReportPlatformErrorWithTheStatus() async {
        FakePlatform.enqueue(.init(409, #"{"error":"wallet_revoked"}"#))
        await assertThrows("platformError 409", { try await FakePlatform.client().mediatorInvitation() }) {
            isPlatformError($0, 409, containing: "wallet_revoked")
        }
        FakePlatform.enqueue(.init(503, "maintenance"))
        await assertThrows("platformError 503", { try await FakePlatform.client().ledgerConfig() }) {
            isPlatformError($0, 503, containing: "maintenance")
        }
    }

    func testARateLimitedCallIsSentAgainAfterRetryAfter() async throws {
        FakePlatform.enqueue(.init(429, "429 Too Many Requests", headers: ["Retry-After": "0"]))
        FakePlatform.enqueue(.init(200, #"{"invitationUrl":"https://m/i"}"#))
        let url = try await FakePlatform.client().mediatorInvitation()
        XCTAssertEqual(url, "https://m/i")
        XCTAssertEqual(FakePlatform.requests.count, 2)
    }

    func testARateLimitWithALongWaitReportsPlatformError429AtOnce() async {
        FakePlatform.enqueue(.init(429, #"{"error":"rate_limited","reason":"retry after 60 s"}"#, headers: ["Retry-After": "60"]))
        await assertThrows("platformError 429", { try await FakePlatform.client().mediatorInvitation() }) {
            isPlatformError($0, 429, containing: "rate_limited")
        }
        XCTAssertEqual(FakePlatform.requests.count, 1)
    }

    func testAnUnreachablePlatformReportsNetworkUnavailable() async {
        await assertThrows("networkUnavailable", { try await FakePlatform.client().ledgerConfig() }) {
            if case .networkUnavailable = $0 { return true }
            return false
        }
    }

    func testConcurrentCallsAskTheProviderOnce() async throws {
        FakePlatform.route("/v1/wallet/mediator-invitation", .init(200, #"{"invitationUrl":"https://m/i"}"#))
        let calls = Locked(0)
        let client = PlatformClient(apiBaseUrl: FakePlatform.url, http: FakePlatform.http) {
            try await Task.sleep(nanoseconds: 20_000_000)
            return calls.withValue { $0 += 1; return "t\($0)" }
        }
        try await withThrowingTaskGroup(of: String.self) { group in
            for _ in 0..<5 {
                group.addTask { try await client.mediatorInvitation() }
            }
            try await group.waitForAll()
        }
        XCTAssertEqual(calls.withValue { $0 }, 1)
    }
}
