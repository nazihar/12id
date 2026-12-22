import Foundation
@testable import AriesFramework
@testable import OneTwoIdSDK

/// The platform's HTTP side without a network: answers from a queue, or from `routes`, and keeps the requests.
final class FakePlatform: URLProtocol {
    struct Answer {
        var status = 200
        var headers = [String: String]()
        var body = Data()

        init(_ status: Int = 200, _ body: String = "", headers: [String: String] = [:]) {
            self.init(status, data: Data(body.utf8), headers: headers)
        }

        init(_ status: Int = 200, data: Data, headers: [String: String] = [:]) {
            self.status = status
            self.body = data
            self.headers = headers
        }
    }

    struct Received {
        let method: String
        let pathAndQuery: String
        let authorization: String?
        let body: String
    }

    private struct State {
        var queue = [Answer]()
        var routes = [String: Answer]()
        var received = [Received]()
        var isUnreachable = false
    }

    static let url = "https://platform.test"
    private static let state = Locked(State())

    static var requests: [Received] { state.withValue { $0.received } }

    static func reset() {
        state.withValue { $0 = State() }
    }

    static func enqueue(_ answer: Answer) {
        state.withValue { $0.queue.append(answer) }
    }

    /// The answer for a path whenever it is asked for.
    static func route(_ path: String, _ answer: Answer?) {
        state.withValue { $0.routes[path] = answer }
    }

    static func whileUnreachable(_ body: () async throws -> Void) async throws {
        state.withValue { $0.isUnreachable = true }
        defer { state.withValue { $0.isUnreachable = false } }
        try await body()
    }

    static var http: AgentHttpClient {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [FakePlatform.self]
        return AgentHttpClient(session: URLSession(configuration: configuration), sleep: { _ in })
    }

    /// Hands out the tokens in turn, then the last one again.
    static func client(tokens: [String] = ["t1"]) -> PlatformClient {
        let calls = Locked(0)
        return PlatformClient(apiBaseUrl: url + "/", http: http) {
            calls.withValue { calls in
                defer { calls += 1 }
                return tokens[min(calls, tokens.count - 1)]
            }
        }
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let url = request.url, let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            return
        }
        let received = Received(
            method: request.httpMethod ?? "GET",
            pathAndQuery: components.path + (components.query.map { "?\($0)" } ?? ""),
            authorization: request.value(forHTTPHeaderField: "Authorization"),
            body: String(decoding: body(), as: UTF8.self))
        // Out of answers means the platform cannot be reached.
        let answer: Answer? = FakePlatform.state.withValue { state in
            state.received.append(received)
            if state.isUnreachable {
                return nil
            }
            return state.routes[components.path] ?? (state.queue.isEmpty ? nil : state.queue.removeFirst())
        }
        guard let answer = answer,
              let response = HTTPURLResponse(url: url, statusCode: answer.status, httpVersion: "HTTP/1.1", headerFields: answer.headers) else {
            client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost))
            return
        }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: answer.body)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    private func body() -> Data {
        guard let stream = request.httpBodyStream else {
            return request.httpBody ?? Data()
        }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while true {
            let count = stream.read(&buffer, maxLength: buffer.count)
            if count <= 0 {
                return data
            }
            data.append(contentsOf: buffer[0..<count])
        }
    }
}
