import Foundation
import IndyVdr

/**
 12id fork change (I23): one question to the ledger, for both ways to ask it. The library's request goes to the validators'
 ports; `path` and `times` name the same question at an indy-vdr-proxy.
*/
struct LedgerQuestion {
    let path: [String]
    var times = [(name: String, time: Int)]()
    /// Builds the library's request. Called for each try: a request can be submitted only once.
    let request: () throws -> Request
}

/**
 12id fork change (I23): reads the ledger through the platform's indy-vdr-proxy at `baseUrl`, for a network whose ports are
 closed to phones. It answers with the same JSON as the validators. The proxy checks the validators' signatures; the phone
 trusts the proxy's TLS certificate for that. A false answer can make a proof fail but not pass: the verifier reads the
 ledger itself.
*/
struct LedgerOverHttps {
    let http: AgentHttpClient
    let baseUrl: String

    func read(_ question: LedgerQuestion) async throws -> String {
        var request = URLRequest(url: try url(question))
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        do {
            return String(decoding: try await http.data(for: request).0, as: UTF8.self)
        } catch let error as HttpStatusError {
            // The proxy, or the edge before it, could not ask: no consensus, too many requests, a restart, a timeout.
            if error.statusCode == 409 || error.statusCode == 429 || error.statusCode >= 500 {
                throw LedgerUnreachableError(reason: error)
            }
            let detail = String(decoding: error.body.prefix(200), as: UTF8.self)
            throw AriesFrameworkError.frameworkError("Ledger read failed: \(error): \(detail)")
        } catch let error as URLError where error.code != .cancelled {
            throw LedgerUnreachableError(reason: error)
        }
    }

    func url(_ question: LedgerQuestion) throws -> URL {
        // A name on the ledger may hold any character: it must stay one part of the path.
        let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~:")
        let path = question.path.map { "/" + ($0.addingPercentEncoding(withAllowedCharacters: allowed) ?? "") }.joined()
        let query = question.times.map { "\($0.name)=\($0.time)" }.joined(separator: "&")
        let base = baseUrl.hasSuffix("/") ? String(baseUrl.dropLast()) : baseUrl
        return try AgentHttpClient.url(base + path + (query.isEmpty ? "" : "?" + query))
    }
}
