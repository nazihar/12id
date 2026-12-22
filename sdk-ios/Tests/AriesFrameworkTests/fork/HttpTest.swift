import XCTest
import CryptoKit
import Base58Swift
@testable import AriesFramework

/// I4 (status codes and 429) and I6 (tails files).
class HttpTest: XCTestCase {
    private let request = URLRequest(url: URL(string: "https://example.com/didcomm")!)

    private func assertStatus(_ status: Int, _ client: AgentHttpClient) async {
        do {
            _ = try await client.data(for: request)
            XCTFail("HTTP \(status) must be an error")
        } catch {
            XCTAssertEqual((error as? HttpStatusError)?.statusCode, status, "\(error)")
        }
    }

    func testARefusalWithAnEmptyBodyIsAnError() async {
        let client = StubHttp.client([StubHttp.Answer(status: 503)])
        await assertStatus(503, client)
        XCTAssertEqual(StubHttp.requests, 1)
    }

    func test429IsSentAgainAfterRetryAfter() async throws {
        let waits = StubHttp.Waits()
        let client = StubHttp.client([
            StubHttp.Answer(status: 429, headers: ["Retry-After": "3"]),
            StubHttp.Answer(status: 429),
            StubHttp.Answer(body: Data("ok".utf8))
        ], waits: waits)
        let (data, _) = try await client.data(for: request)
        XCTAssertEqual(data, Data("ok".utf8))
        XCTAssertEqual(waits.all, [3, 2])
    }

    func test429IsSentAgainTwiceAtMost() async {
        let client = StubHttp.client(Array(repeating: StubHttp.Answer(status: 429), count: 5))
        await assertStatus(429, client)
        XCTAssertEqual(StubHttp.requests, 3)
    }

    func testALongRetryAfterIsNotWaitedFor() async {
        let client = StubHttp.client([StubHttp.Answer(status: 429, headers: ["Retry-After": "60"])])
        await assertStatus(429, client)
        XCTAssertEqual(StubHttp.requests, 1)
    }

    func testARefusedDidCommPostIsAFailedSend() async throws {
        let agent = Agent(agentConfig: try TestHelper.getBaseConfig(name: "http"), agentDelegate: nil)
        agent.httpClient = StubHttp.client([StubHttp.Answer(status: 500), StubHttp.Answer(status: 200)])
        let package = OutboundPackage(
            payload: EncryptedMessage(protected: "", iv: "", ciphertext: "", tag: ""),
            responseRequested: false, endpoint: "https://example.com/didcomm", connectionId: "c")
        do {
            try await HttpOutboundTransport(agent).sendPackage(package)
            XCTFail("HTTP 500 must be an error")
        } catch {}
        try await HttpOutboundTransport(agent).sendPackage(package)
    }

    func testAnInvalidEndpointThrows() {
        XCTAssertThrowsError(try AgentHttpClient.url(""))
        XCTAssertThrowsError(try AgentHttpClient.url("didcomm:transport/queue"))
    }

    // MARK: tails files

    private let content = Data((0..<1000).map { UInt8($0 % 251) })

    private func hash(_ data: Data) -> String {
        return Base58.base58Encode([UInt8](SHA256.hash(data: data)))
    }

    private func target() -> URL {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("tails-\(UUID().uuidString)")
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        return directory.appendingPathComponent("file")
    }

    private func assertNothingLeft(_ target: URL) {
        let files = try? FileManager.default.contentsOfDirectory(atPath: target.deletingLastPathComponent().path)
        XCTAssertEqual(files ?? [], [])
    }

    func testATailsFileIsFetchedOnceAndChecked() async throws {
        let target = target()
        let client = StubHttp.client([StubHttp.Answer(body: content)])
        for _ in 0..<2 {
            let file = try await TailsFile.fetch(client: client, location: "https://example.com/tails", tailsHash: hash(content), target: target)
            XCTAssertEqual(try Data(contentsOf: file), content)
        }
        XCTAssertEqual(StubHttp.requests, 1)
    }

    func testACorruptedCachedFileIsFetchedAgain() async throws {
        let target = target()
        try FileManager.default.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("corrupted".utf8).write(to: target)
        let file = try await TailsFile.fetch(
            client: StubHttp.client([StubHttp.Answer(body: content)]), location: "https://example.com/tails", tailsHash: hash(content), target: target)
        XCTAssertEqual(try Data(contentsOf: file), content)
    }

    func testAWrongTailsFileIsRefused() async throws {
        let target = target()
        do {
            _ = try await TailsFile.fetch(
                client: StubHttp.client([StubHttp.Answer(body: Data("other".utf8))]),
                location: "https://example.com/tails", tailsHash: hash(content), target: target)
            XCTFail("Should throw")
        } catch {}
        assertNothingLeft(target)
    }

    func testATailsFileOverTheLimitIsRefused() async throws {
        let target = target()
        do {
            _ = try await TailsFile.fetch(
                client: StubHttp.client([StubHttp.Answer(body: content)]),
                location: "https://example.com/tails", tailsHash: hash(content), target: target, maxBytes: 999)
            XCTFail("Should throw")
        } catch {}
        assertNothingLeft(target)
    }
}
