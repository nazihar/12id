import Foundation
@testable import AriesFramework

/// Answers HTTP requests from a list, in order, without a network.
final class StubHttp: URLProtocol {
    struct Answer {
        var status = 200
        var headers = [String: String]()
        var body = Data()
    }

    private static let lock = NSLock()
    private static var answers = [Answer]()
    private static var requestCount = 0

    static var requests: Int {
        lock.lock()
        defer { lock.unlock() }
        return requestCount
    }

    /// A client that gets these answers. `waits` collects the pauses it was asked to make.
    static func client(_ answers: [Answer], waits: Waits = Waits()) -> AgentHttpClient {
        lock.lock()
        self.answers = answers
        requestCount = 0
        lock.unlock()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StubHttp.self]
        return AgentHttpClient(session: URLSession(configuration: configuration), sleep: { waits.add($0) })
    }

    final class Waits {
        private let lock = NSLock()
        private var values = [TimeInterval]()

        func add(_ value: TimeInterval) {
            lock.lock()
            defer { lock.unlock() }
            values.append(value)
        }

        var all: [TimeInterval] {
            lock.lock()
            defer { lock.unlock() }
            return values
        }
    }

    private static func next() -> Answer? {
        lock.lock()
        defer { lock.unlock() }
        requestCount += 1
        return answers.isEmpty ? nil : answers.removeFirst()
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let answer = StubHttp.next(), let url = request.url,
              let response = HTTPURLResponse(url: url, statusCode: answer.status, httpVersion: "HTTP/1.1", headerFields: answer.headers) else {
            client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost))
            return
        }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: answer.body)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
