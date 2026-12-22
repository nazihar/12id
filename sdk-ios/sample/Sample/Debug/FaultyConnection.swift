#if DEBUG
import Foundation
import ObjectiveC

/**
 Debug-only: the connection to an organisation's agent fails for the next messages, either before anything is sent or after the
 whole message has arrived (the agent has it, the phone never hears back). Mediator and platform traffic is untouched.

 The SDK has no hook for this. A `URLProtocol` is put into every ephemeral session configuration, which the SDK's HTTP client
 uses.
*/
final class FaultyConnection: URLProtocol {
    private static let lock = NSLock()
    private static var remaining = 0
    private static var delivered = false
    private static let markKey = "com.onetwoid.sample.forwarded"
    private var forwarded: URLSessionDataTask?

    /// Before the SDK is used for the first time: its session is created once.
    static func install() {
        guard let original = class_getClassMethod(URLSessionConfiguration.self, #selector(getter: URLSessionConfiguration.ephemeral)),
              let replacement = class_getClassMethod(URLSessionConfiguration.self, #selector(getter: URLSessionConfiguration.sampleEphemeral)) else {
            fatalError("URLSessionConfiguration.ephemeral is gone")
        }
        method_exchangeImplementations(original, replacement)
    }

    static func dropNext(_ count: Int, delivered: Bool) {
        lock.lock()
        defer { lock.unlock() }
        remaining = count
        self.delivered = delivered
    }

    override class func canInit(with request: URLRequest) -> Bool {
        guard request.httpMethod == "POST", request.url?.host?.hasPrefix("agent.") == true,
              URLProtocol.property(forKey: markKey, in: request) == nil else {
            return false
        }
        lock.lock()
        defer { lock.unlock() }
        return remaining > 0
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest {
        return request
    }

    override func startLoading() {
        FaultyConnection.lock.lock()
        FaultyConnection.remaining = max(0, FaultyConnection.remaining - 1)
        let deliver = FaultyConnection.delivered
        FaultyConnection.lock.unlock()

        SampleLog.write("connection dropped \(deliver ? "after" : "before") sending")
        guard deliver else {
            client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
            return
        }
        // A URLProtocol sees the body as a stream.
        guard let copy = (request as NSURLRequest).mutableCopy() as? NSMutableURLRequest else {
            return
        }
        URLProtocol.setProperty(true, forKey: FaultyConnection.markKey, in: copy)
        if copy.httpBody == nil, let stream = request.httpBodyStream {
            copy.httpBodyStream = nil
            copy.httpBody = FaultyConnection.read(stream)
        }
        let task = URLSession.shared.dataTask(with: copy as URLRequest) { [weak self] _, response, error in
            SampleLog.write("the dropped message got HTTP \((response as? HTTPURLResponse)?.statusCode ?? 0) \(error.map { "\($0)" } ?? "")")
            guard let self = self else { return }
            self.client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost))
        }
        forwarded = task
        task.resume()
    }

    override func stopLoading() {}

    private static func read(_ stream: InputStream) -> Data {
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 16_384)
        stream.open()
        defer { stream.close() }
        while true {
            let count = stream.read(&buffer, maxLength: buffer.count)
            if count <= 0 {
                return data
            }
            data.append(buffer, count: count)
        }
    }
}

private extension URLSessionConfiguration {
    /// After the exchange this name calls Apple's own getter.
    @objc class var sampleEphemeral: URLSessionConfiguration {
        let configuration = URLSessionConfiguration.sampleEphemeral
        configuration.protocolClasses = [FaultyConnection.self] + (configuration.protocolClasses ?? [])
        return configuration
    }
}
#endif
