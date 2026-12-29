import Foundation
internal import AriesFramework

struct LedgerConfig: Decodable {
    struct Genesis: Decodable {
        let url: String
        let sha256: String
        let signatureUrl: String?
    }

    let indyNamespace: String
    let genesis: Genesis
    let vdrProxyUrl: String?
    /// How phones read the ledger here: `https` through `vdrProxyUrl`; anything else, its own ports.
    let reads: String?

    /// The address to read the ledger from, or nil for the ledger's own ports.
    func readUrl() throws -> String? {
        guard reads == "https" else {
            return nil
        }
        guard let url = vdrProxyUrl, url.hasPrefix("https://") else {
            throw OneTwoIdError.ledgerUnavailable(detail: "the platform names no https address to read the ledger from", underlying: nil)
        }
        return url
    }
}

struct BiometricRequirementDto: Decodable {
    let threadId: String
    let recordType: String
    let status: String
    let attemptsRemaining: Int
    let captureProvider: String
    let expiresAt: String
}

struct CaptureModuleDto: Encodable {
    let provider: String
    let version: Int
}

struct StartedSessionDto {
    let sessionId: String
    let provider: String
    /// The platform's `clientConfig` object as JSON, or nil when it sent none.
    let clientConfigJson: String?
    let attempt: Int
    let attemptsRemaining: Int
}

struct SessionOutcomeDto: Decodable {
    let outcome: String
    let attemptsRemaining: Int
}

/// A 4xx from the platform with its `error` code, for callers that branch on it (e.g. `result_not_ready`).
struct PlatformRefusal: Error {
    let status: Int
    let code: String
    let reason: String

    var asPlatformError: OneTwoIdError { .platformError(statusCode: status, detail: "\(code): \(reason)") }
}

/// The SDK-facing platform API routes (`services/platform-api`).
final class PlatformClient: @unchecked Sendable {
    private struct ErrorBody: Decodable {
        let error: String?
        let reason: String?
    }

    private let base: String
    private let http: AgentHttpClient
    private let walletTokenProvider: @Sendable () async throws -> String

    // The wallet token is cached for this process and fetched again only after a 401. Asking the host app on every call would
    // reach the customer backend each time, and a backend that retries POST /v1/wallets rotates the token, so concurrent
    // calls invalidated each other.
    private let tokenLock = AsyncLock()
    private let cachedToken = Locked<String?>(nil)

    init(apiBaseUrl: String, http: AgentHttpClient = AgentHttpClient(), walletTokenProvider: @escaping @Sendable () async throws -> String) {
        var base = apiBaseUrl
        while base.hasSuffix("/") {
            base.removeLast()
        }
        self.base = base
        self.http = http
        self.walletTokenProvider = walletTokenProvider
    }

    /// The cached token, or a new one when `rejected` is still the cached one (only one caller refreshes).
    private func walletToken(rejected: String? = nil) async throws -> String {
        return try await tokenLock.withLock {
            if let current = cachedToken.withValue({ $0 }), current != rejected {
                return current
            }
            let token = try await walletTokenProvider()
            cachedToken.withValue { $0 = token }
            return token
        }
    }

    /// `GET /v1/ledger`, public.
    func ledgerConfig() async throws -> LedgerConfig {
        return try JSONDecoder().decode(LedgerConfig.self, from: await execute(URLRequest(url: url("/v1/ledger"))))
    }

    /// Downloads a small file (the genesis) by absolute URL.
    func download(_ address: String) async throws -> Data {
        guard let url = URL(string: address), url.host != nil else {
            throw OneTwoIdError.platformError(statusCode: 200, detail: "not a URL: \(address)")
        }
        return try await execute(URLRequest(url: url))
    }

    /// `GET /v1/wallet/mediator-invitation`. Every call mints a new single-use invitation and replaces the wallet's previous one.
    func mediatorInvitation() async throws -> String {
        struct Response: Decodable {
            let invitationUrl: String
        }
        do {
            let body = try await authorized(URLRequest(url: url("/v1/wallet/mediator-invitation")))
            return try JSONDecoder().decode(Response.self, from: body).invitationUrl
        } catch let refusal as PlatformRefusal {
            throw refusal.asPlatformError
        }
    }

    /// `GET /v1/wallet/biometric-requirements`: checks for these threads; threads without one are omitted.
    func biometricRequirements(threadIds: [String]) async throws -> [BiometricRequirementDto] {
        struct Response: Decodable {
            let requirements: [BiometricRequirementDto]
        }
        if threadIds.isEmpty {
            return []
        }
        let query = threadIds.prefix(20).map { URLQueryItem(name: "threadId", value: $0) }
        let body = try await authorized(URLRequest(url: url("/v1/wallet/biometric-requirements", query: query)))
        return try JSONDecoder().decode(Response.self, from: body).requirements
    }

    /// `POST /v1/wallet/biometric-sessions`. Uses one attempt.
    func startBiometricSession(threadId: String, modules: [CaptureModuleDto]) async throws -> StartedSessionDto {
        struct Body: Encodable {
            let threadId: String
            let captureModules: [CaptureModuleDto]
        }
        struct Response: Decodable {
            let sessionId: String
            let provider: String
            let attempt: Int
            let attemptsRemaining: Int
        }
        let payload = try JSONEncoder().encode(Body(threadId: threadId, captureModules: modules))
        let body = try await authorized(post("/v1/wallet/biometric-sessions", payload))
        let started = try JSONDecoder().decode(Response.self, from: body)
        let clientConfig = (try JSONSerialization.jsonObject(with: body) as? [String: Any])?["clientConfig"] as? [String: Any]
        return StartedSessionDto(
            sessionId: started.sessionId,
            provider: started.provider,
            clientConfigJson: try clientConfig.map { String(decoding: try JSONSerialization.data(withJSONObject: $0), as: UTF8.self) },
            attempt: started.attempt,
            attemptsRemaining: started.attemptsRemaining)
    }

    /// `POST /v1/wallet/biometric-sessions/{id}/complete`; `clientOutputJson` is the add-on's output as is.
    func completeBiometricSession(sessionId: String, clientOutputJson: String) async throws -> SessionOutcomeDto {
        let output = try? JSONSerialization.jsonObject(with: Data(clientOutputJson.utf8))
        let payload = try JSONSerialization.data(withJSONObject: ["clientOutput": output ?? [String: Any]()])
        let body = try await authorized(post("/v1/wallet/biometric-sessions/\(sessionId)/complete", payload))
        return try JSONDecoder().decode(SessionOutcomeDto.self, from: body)
    }

    private func url(_ path: String, query: [URLQueryItem]? = nil) throws -> URL {
        var components = URLComponents(string: base + path)
        components?.queryItems = query
        guard let url = components?.url else {
            throw OneTwoIdError.invalidConfiguration(detail: "apiBaseUrl '\(base)' is not a URL")
        }
        return url
    }

    private func post(_ path: String, _ payload: Data) throws -> URLRequest {
        var request = URLRequest(url: try url(path))
        request.httpMethod = "POST"
        request.httpBody = payload
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        return request
    }

    /// A wallet-token call: a 401 asks the token provider once more (a retried `POST /v1/wallets` rotates the token); other
    /// 4xx become ``PlatformRefusal`` with the platform's error code.
    private func authorized(_ request: URLRequest) async throws -> Data {
        var request = request
        var token = try await walletToken()
        for attempt in 0...1 {
            if attempt == 1 {
                token = try await walletToken(rejected: token)
            }
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            do {
                return try await send(request)
            } catch let status as HttpStatusError where status.statusCode == 401 {
                continue
            } catch let status as HttpStatusError where (400..<500).contains(status.statusCode) {
                let parsed = try? JSONDecoder().decode(ErrorBody.self, from: status.body)
                throw PlatformRefusal(
                    status: status.statusCode,
                    code: parsed?.error ?? "http_\(status.statusCode)",
                    reason: parsed?.reason ?? PlatformClient.excerpt(status.body))
            } catch let status as HttpStatusError {
                throw PlatformClient.platformError(status)
            }
        }
        cachedToken.withValue { $0 = $0 == token ? nil : $0 }
        throw OneTwoIdError.walletTokenRejected
    }

    private func execute(_ request: URLRequest) async throws -> Data {
        do {
            return try await send(request)
        } catch let status as HttpStatusError {
            throw PlatformClient.platformError(status)
        }
    }

    private func send(_ request: URLRequest) async throws -> Data {
        do {
            return try await http.data(for: request).0
        } catch let error as URLError {
            if error.code == .cancelled {
                throw CancellationError()
            }
            throw OneTwoIdError.networkUnavailable(underlying: error)
        }
    }

    private static func platformError(_ status: HttpStatusError) -> OneTwoIdError {
        return .platformError(statusCode: status.statusCode, detail: excerpt(status.body))
    }

    private static func excerpt(_ body: Data) -> String {
        return String(String(decoding: body, as: UTF8.self).prefix(200))
    }
}
