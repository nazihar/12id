import XCTest
@testable import AriesFramework

/// I8: messages from the mediator are kept until they are handled.
class MessageInboxTest: XCTestCase {
    private final class MemoryStore: InboxStore {
        var records = [String: InboundMessageRecord]()

        func save(_ record: InboundMessageRecord) async throws { records[record.id] = record }
        func update(_ record: InboundMessageRecord) async throws { records[record.id] = record }
        func deleteById(_ id: String) async throws { records[id] = nil }
        func getAll() async -> [InboundMessageRecord] { Array(records.values) }
    }

    private final class Recorder {
        var handled = [String]()
        var errors = [String: Error]()
        var savedAtFirst: Int?
    }

    private let store = MemoryStore()
    private let recorder = Recorder()
    private var time = Date(timeIntervalSince1970: 1_000_000)

    private func message(_ name: String) -> EncryptedMessage {
        return EncryptedMessage(protected: "", iv: "", ciphertext: name, tag: "")
    }

    private func makeInbox() -> MessageInbox {
        return MessageInbox(repository: store, now: { [unowned self] in self.time }, handle: { [store, recorder] message in
            recorder.savedAtFirst = recorder.savedAtFirst ?? store.records.count
            recorder.handled.append(message.ciphertext)
            if let error = recorder.errors[message.ciphertext] {
                throw error
            }
        })
    }

    private let failure = AriesFrameworkError.frameworkError("no connection")

    func testTheWholeBatchIsSavedBeforeTheFirstMessageIsHandled() async {
        await makeInbox().receive([message("a"), message("b"), message("c")])
        XCTAssertEqual(recorder.savedAtFirst, 3)
        XCTAssertEqual(recorder.handled, ["a", "b", "c"])
        XCTAssertTrue(store.records.isEmpty)
    }

    func testAFailedMessageIsKeptAndDoesNotStopTheOthers() async {
        recorder.errors["a"] = failure
        await makeInbox().receive([message("a"), message("b")])
        XCTAssertEqual(recorder.handled, ["a", "b"])
        XCTAssertEqual(store.records.values.map { $0.message.ciphertext }, ["a"])
        XCTAssertEqual(store.records.values.first?.attempts, 1)
    }

    func testAKeptMessageWaitsForItsPause() async {
        recorder.errors["a"] = failure
        let inbox = makeInbox()
        await inbox.receive([message("a")])
        await inbox.replay()
        XCTAssertEqual(recorder.handled, ["a"])

        time += MessageInbox.firstPause
        recorder.errors = [:]
        await inbox.receive([message("b")])
        XCTAssertEqual(recorder.handled, ["a", "b", "a"])
        XCTAssertTrue(store.records.isEmpty)
    }

    func testTheNextStartTriesEverythingAtOnce() async {
        recorder.errors["a"] = failure
        await makeInbox().receive([message("a")])
        recorder.errors = [:]
        await makeInbox().replay(all: true)
        XCTAssertEqual(recorder.handled, ["a", "a"])
        XCTAssertTrue(store.records.isEmpty)
    }

    func testPausesGrowToAnHour() async throws {
        recorder.errors["a"] = failure
        let inbox = makeInbox()
        await inbox.receive([message("a")])
        var pauses = [TimeInterval]()
        for _ in 0..<12 {
            let record = try XCTUnwrap(store.records.values.first)
            pauses.append(record.nextAttemptAt.timeIntervalSince(time))
            time = record.nextAttemptAt
            await inbox.replay()
        }
        XCTAssertEqual(Array(pauses.prefix(4)), [5, 10, 20, 40])
        XCTAssertEqual(pauses.last, MessageInbox.maxPause)
    }

    func testAMessageIsDroppedAfterAWeek() async {
        recorder.errors["a"] = failure
        let inbox = makeInbox()
        await inbox.receive([message("a")])
        time += MessageInbox.maxAge + 1
        await inbox.replay()
        XCTAssertTrue(store.records.isEmpty)
    }

    func testAMessageNobodyHandlesIsDroppedAtOnce() async {
        recorder.errors["a"] = UnsupportedMessageError(messageType: "https://didcomm.org/unknown/1.0/x")
        await makeInbox().receive([message("a")])
        XCTAssertTrue(store.records.isEmpty)
    }

    func testTheWalletKeepsMessagesAcrossARestart() async throws {
        let agent = Agent(agentConfig: try TestHelper.getBaseConfig(name: "inbox"), agentDelegate: nil)
        try await agent.wallet.initialize()
        try await agent.inboxRepository.save(InboundMessageRecord(message: message("a"), createdAt: time))
        try await agent.wallet.close()
        try await agent.wallet.initialize()

        let records = await agent.inboxRepository.getAll()
        XCTAssertEqual(records.map { $0.message.ciphertext }, ["a"])
        XCTAssertEqual(records.first?.createdAt, time)
        try await agent.wallet.delete()
    }
}
