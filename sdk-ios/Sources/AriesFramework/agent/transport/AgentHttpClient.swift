import Foundation

/// 12id fork change (I4): the server answered with a status outside 2xx.
public struct HttpStatusError: Error, CustomStringConvertible {
    public let statusCode: Int
    let host: String
    /// Empty for a download.
    public var body = Data()

    public var description: String { "HTTP \(statusCode) from \(host)" }
}

/**
 12id fork change (I4): the framework's HTTP client.

 - A status outside 2xx is an error. Upstream ignored it: a refusal with an empty body counted as a delivered message.
 - A 429 is sent again after its `Retry-After` (2 s when absent, twice at most; a wait over 10 s is not waited for). The
   platform's edge limits requests per address, and phones share addresses. Only 429 is repeated: it is refused before it
   is processed, so a second copy cannot deliver a message twice.
*/
public struct AgentHttpClient {
    static let defaultWait: TimeInterval = 2
    static let maxWait: TimeInterval = 10

    private static let defaultSession: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 30
        configuration.httpShouldSetCookies = false
        return URLSession(configuration: configuration)
    }()

    private let logger = AgentLogger(category: "AgentHttpClient")
    let session: URLSession
    let maxRetries: Int
    let sleep: (TimeInterval) async throws -> Void

    public init() {
        self.init(session: AgentHttpClient.defaultSession)
    }

    init(
        session: URLSession,
        maxRetries: Int = 2,
        sleep: @escaping (TimeInterval) async throws -> Void = { try await Task.sleep(nanoseconds: UInt64($0 * 1_000_000_000)) }) {

        self.session = session
        self.maxRetries = maxRetries
        self.sleep = sleep
    }

    static func url(_ string: String) throws -> URL {
        guard let url = URL(string: string), url.host != nil else {
            throw AriesFrameworkError.frameworkError("Invalid url: \(string)")
        }
        return url
    }

    public func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        return try await perform(request, errorBody: { $0 }, send: { try await session.data(for: request) })
    }

    /// Downloads to a temporary file, which the caller moves or deletes.
    func download(for request: URLRequest) async throws -> (URL, HTTPURLResponse) {
        return try await perform(request, discard: { try? FileManager.default.removeItem(at: $0) }, send: { try await session.download(for: request) })
    }

    private func perform<T>(_ request: URLRequest, discard: (T) -> Void = { _ in }, errorBody: (T) -> Data = { _ in Data() }, send: () async throws -> (T, URLResponse)) async throws -> (T, HTTPURLResponse) {
        let host = request.url?.host ?? "unknown host"
        var retries = 0
        while true {
            let (body, response) = try await send()
            guard let response = response as? HTTPURLResponse else {
                discard(body)
                throw AriesFrameworkError.frameworkError("Not an HTTP response from \(host)")
            }
            if (200..<300).contains(response.statusCode) {
                return (body, response)
            }
            let refusal = errorBody(body)
            discard(body)
            guard response.statusCode == 429, retries < maxRetries,
                  let wait = AgentHttpClient.wait(retryAfter: response.value(forHTTPHeaderField: "Retry-After")) else {
                logger.warning("Request refused: HTTP \(response.statusCode) from \(host)")
                throw HttpStatusError(statusCode: response.statusCode, host: host, body: refusal)
            }
            logger.warning("HTTP 429 from \(host); sending the request again in \(wait) s")
            try await sleep(wait)
            retries += 1
        }
    }

    /// The wait a `Retry-After` header asks for, or nil when it is longer than the cap.
    static func wait(retryAfter: String?) -> TimeInterval? {
        // The HTTP-date form is not used by the platform; treat it like a missing header.
        guard let retryAfter = retryAfter, let seconds = Int(retryAfter.trimmingCharacters(in: .whitespaces)) else {
            return defaultWait
        }
        return TimeInterval(seconds) > maxWait ? nil : TimeInterval(max(seconds, 0))
    }
}
