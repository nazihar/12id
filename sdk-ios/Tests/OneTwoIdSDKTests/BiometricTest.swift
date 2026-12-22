import XCTest
@testable import OneTwoIdSDK

/// Face check: mapping, the client-side guard, and the three wallet routes.
final class BiometricTest: XCTestCase {
    override func setUp() {
        FakePlatform.reset()
    }

    private func dto(_ status: String, expiresAt: String = "2026-09-21T10:00:00.000Z") -> BiometricRequirementDto {
        return BiometricRequirementDto(
            threadId: "th", recordType: "credential", status: status, attemptsRemaining: 2, captureProvider: "aws-rekognition", expiresAt: expiresAt)
    }

    func testMapsPlatformRequirementsAndOutcomes() {
        XCTAssertEqual(
            BiometricMapping.requirement(dto("pending")),
            BiometricRequirement(status: .pending, attemptsRemaining: 2, provider: "aws-rekognition", expiresAt: Date(timeIntervalSince1970: 1_789_984_800)))
        XCTAssertEqual(BiometricMapping.requirement(dto("pending", expiresAt: "2026-09-21T10:00:00Z")).expiresAt.timeIntervalSince1970, 1_789_984_800)
        XCTAssertEqual(BiometricMapping.requirement(dto("cancelled", expiresAt: "bad")).status, .cancelled)
        XCTAssertEqual(BiometricMapping.outcome(SessionOutcomeDto(outcome: "passed", attemptsRemaining: 0)), .passed)
        XCTAssertEqual(BiometricMapping.outcome(SessionOutcomeDto(outcome: "failed", attemptsRemaining: 1)), .failed(attemptsRemaining: 1))
        XCTAssertEqual(BiometricMapping.outcome(SessionOutcomeDto(outcome: "locked", attemptsRemaining: 0)), .locked)
    }

    func testGuardBlocksPendingAndFailedChecksAndLetsPassedAndUnknownThrough() async throws {
        try BiometricMapping.check("x", nil)
        try BiometricMapping.check("x", BiometricMapping.requirement(dto("passed")))
        await assertThrows("biometricRequired", { try BiometricMapping.check("x", BiometricMapping.requirement(dto("pending"))) }) {
            if case .biometricRequired(let id) = $0 { return id == "x" }
            return false
        }
        for status in ["failed", "expired", "cancelled"] {
            await assertThrows("biometricFailed", { try BiometricMapping.check("x", BiometricMapping.requirement(dto(status))) }) {
                if case .biometricFailed = $0 { return true }
                return false
            }
        }
    }

    func testRequirementsQueryEveryThread() async throws {
        FakePlatform.enqueue(.init(200, """
            {"requirements":[{"threadId":"a","recordType":"credential","status":"pending","attemptsRemaining":3,"captureProvider":"mock",
             "expiresAt":"2026-09-21T10:00:00.000Z","extra":1}]}
            """))
        let result = try await FakePlatform.client().biometricRequirements(threadIds: ["a", "b"])
        XCTAssertEqual(result.map { $0.threadId }, ["a"])
        XCTAssertEqual(FakePlatform.requests[0].pathAndQuery, "/v1/wallet/biometric-requirements?threadId=a&threadId=b")
        XCTAssertEqual(FakePlatform.requests[0].authorization, "Bearer t1")
    }

    func testNoThreadsMeansNoRequest() async throws {
        let result = try await FakePlatform.client().biometricRequirements(threadIds: [])
        XCTAssertTrue(result.isEmpty)
        XCTAssertTrue(FakePlatform.requests.isEmpty)
    }

    func testStartSessionRetriesOnceWithAFreshTokenAndSendsTheCaptureModules() async throws {
        FakePlatform.enqueue(.init(401))
        FakePlatform.enqueue(.init(201, #"{"sessionId":"s1","provider":"mock","clientConfig":{"sessionId":"v1"},"attempt":1,"attemptsRemaining":2}"#))
        let started = try await FakePlatform.client(tokens: ["old", "new"])
            .startBiometricSession(threadId: "th", modules: [CaptureModuleDto(provider: "mock", version: 1)])
        XCTAssertEqual(started.sessionId, "s1")
        XCTAssertEqual(started.clientConfigJson, #"{"sessionId":"v1"}"#)
        let retried = FakePlatform.requests[1]
        XCTAssertEqual(retried.method, "POST")
        XCTAssertEqual(retried.authorization, "Bearer new")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(retried.body.utf8)) as? NSDictionary)
        XCTAssertEqual(body, ["threadId": "th", "captureModules": [["provider": "mock", "version": 1] as [String: Any]]] as NSDictionary)
    }

    func testRefusalsKeepThePlatformErrorCode() async throws {
        FakePlatform.enqueue(.init(409, #"{"error":"result_not_ready","reason":"still processing"}"#))
        do {
            _ = try await FakePlatform.client().completeBiometricSession(sessionId: "s1", clientOutputJson: #"{"live":true}"#)
            XCTFail("expected a refusal")
        } catch let refusal as PlatformRefusal {
            XCTAssertEqual(refusal.status, 409)
            XCTAssertEqual(refusal.code, "result_not_ready")
        }
        XCTAssertEqual(FakePlatform.requests[0].pathAndQuery, "/v1/wallet/biometric-sessions/s1/complete")
        XCTAssertEqual(FakePlatform.requests[0].body, #"{"clientOutput":{"live":true}}"#)
    }

    func testMalformedCaptureOutputIsSentAsAnEmptyObject() async throws {
        FakePlatform.enqueue(.init(200, #"{"outcome":"failed","attemptsRemaining":1}"#))
        let outcome = try await FakePlatform.client().completeBiometricSession(sessionId: "s1", clientOutputJson: "not json")
        XCTAssertEqual(outcome.outcome, "failed")
        XCTAssertEqual(FakePlatform.requests[0].body, #"{"clientOutput":{}}"#)
    }

    func testAMissingClientConfigParsesAsNil() async throws {
        FakePlatform.enqueue(.init(201, #"{"sessionId":"s1","provider":"mock","attempt":1,"attemptsRemaining":0}"#))
        let started = try await FakePlatform.client().startBiometricSession(threadId: "th", modules: [])
        XCTAssertNil(started.clientConfigJson)
    }

    func testTheWalletTokenIsCachedAndRefreshedOnlyAfterA401() async throws {
        let client = FakePlatform.client(tokens: ["t1", "t2"])
        for _ in 0..<3 {
            FakePlatform.enqueue(.init(200, #"{"requirements":[]}"#))
            _ = try await client.biometricRequirements(threadIds: ["a"])
        }
        FakePlatform.enqueue(.init(401))
        FakePlatform.enqueue(.init(200, #"{"requirements":[]}"#))
        _ = try await client.biometricRequirements(threadIds: ["a"])
        XCTAssertEqual(FakePlatform.requests.map { $0.authorization }, ["Bearer t1", "Bearer t1", "Bearer t1", "Bearer t1", "Bearer t2"])
    }
}
