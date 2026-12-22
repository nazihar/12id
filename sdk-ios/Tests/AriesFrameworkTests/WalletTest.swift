
import XCTest
@testable import AriesFramework

class WalletTest: XCTestCase {
    var agent: Agent!

    override func setUp() async throws {
        try await super.setUp()

        let config = try TestHelper.getBaseConfig(name: "alice")
        agent = Agent(agentConfig: config, agentDelegate: nil)
        try await agent.wallet.initialize()
    }

    override func tearDown() async throws {
        try await super.tearDown()
        if agent.wallet.session != nil {
            try await agent.wallet.delete()
        }
    }

    func testInitAndDelete() async throws {
        let wallet = agent.wallet!
        XCTAssertNotNil(wallet.session)

        try? await wallet.delete()
        XCTAssertNil(wallet.session)
    }

    func testIfTheDuplicateErrorIsIgnoredWhenCreatingDID() async throws {
        let (_, _) = try await agent.wallet.createDid(seed: "00000000000000000000000000000My1")
        let (_, _) = try await agent.wallet.createDid(seed: "00000000000000000000000000000My1")
    }

    func testPackUnpack() async throws {
        let json = """
          {
            "@type": "\(ConnectionInvitationMessage.type)",
            "@id": "04a2c382-999e-4de9-a1d2-9dec0b2fa5e4",
            "recipientKeys": ["recipientKeyOne", "recipientKeyTwo"],
            "serviceEndpoint": "https://example.com",
            "label": "test"
          }
        """
        let invitation = try JSONDecoder().decode(ConnectionInvitationMessage.self, from: Data(json.utf8))
        let (_, verkey) = try await agent.wallet.createDid(seed: "00000000000000000000000000000My1")
        let encryptedMessage = try await agent.wallet.pack(message: invitation, recipientKeys: [verkey], senderVerkey: verkey)
        let decryptedMessage = try await agent.wallet.unpack(encryptedMessage: encryptedMessage)
        XCTAssertEqual(decryptedMessage.senderKey, verkey)
        let decrypedInvitation = try JSONDecoder().decode(ConnectionInvitationMessage.self, from: Data(decryptedMessage.plaintextMessage.utf8))
        XCTAssertEqual(decrypedInvitation.id, invitation.id)
    }

    func testInitTwice() async throws {
        let wallet = agent.wallet!
        XCTAssertNotNil(wallet.session)

        // Try to initialize again. It will close the wallet and reopen it.
        try await wallet.initialize()
        XCTAssertNotNil(wallet.session)
    }

    // MARK: 12id fork changes

    private var directory: URL {
        return agent.agentConfig.resolvedStorageDirectory.appendingPathComponent("wallet").appendingPathComponent(agent.agentConfig.walletId)
    }

    /// I12: the link secret's id is in the wallet, so a second start uses the same one.
    func testLinkSecretSurvivesARestart() async throws {
        let linkSecretId = try XCTUnwrap(agent.wallet.linkSecretId)
        let linkSecret = try await agent.anoncredsService.getLinkSecret(id: linkSecretId)
        try await agent.wallet.close()

        try await agent.wallet.initialize()
        XCTAssertEqual(agent.wallet.linkSecretId, linkSecretId)
        let after = try await agent.anoncredsService.getLinkSecret(id: linkSecretId)
        XCTAssertEqual(after, linkSecret)
    }

    /// I12: the default place is Application Support (a path with a space), and it is not backed up.
    func testDefaultStorageDirectory() async throws {
        var config = try TestHelper.getBaseConfig(name: "default-storage")
        config.storageDirectory = nil
        let agent = Agent(agentConfig: config, agentDelegate: nil)
        try await agent.wallet.initialize()

        let root = config.resolvedStorageDirectory
        XCTAssertTrue(root.path.hasSuffix("Library/Application Support/AriesFramework"), root.path)
        XCTAssertTrue(FileManager.default.fileExists(atPath: root.path + "/wallet/\(config.walletId)/sqlite.db"))
        XCTAssertEqual(try root.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, true)
        try await agent.wallet.delete()
    }

    /// I15: files left by an interrupted creation do not break the next one.
    func testCreationAfterAnInterruptedOne() async throws {
        try await agent.wallet.delete()
        XCTAssertFalse(FileManager.default.fileExists(atPath: directory.path))

        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        for name in ["sqlite.db", "sqlite.db-wal", "sqlite.db-shm"] {
            try Data("left over".utf8).write(to: directory.appendingPathComponent(name))
        }
        try await agent.wallet.initialize()
        XCTAssertNotNil(agent.wallet.linkSecretId)
    }

    /// I15: upstream failed about one run in a hundred here.
    func testCreateAndDeleteRepeatedly() async throws {
        for _ in 0..<40 {
            try await agent.wallet.delete()
            try await agent.wallet.initialize()
        }
    }

    func testBusyDatabaseIsTriedAgain() async throws {
        var calls = 0
        let result: Int = try await Wallet.retryingBusyDatabase(pause: 1) {
            calls += 1
            if calls < 3 {
                throw AriesFrameworkError.frameworkError("error returned from database: (code: 5) database is locked")
            }
            return 7
        }
        XCTAssertEqual(result, 7)
        XCTAssertEqual(calls, 3)
    }

    func testOtherErrorsAreNotTriedAgain() async throws {
        var calls = 0
        do {
            let _: Int = try await Wallet.retryingBusyDatabase(pause: 1) {
                calls += 1
                throw AriesFrameworkError.frameworkError("wrong key")
            }
            XCTFail("Should throw")
        } catch {
            XCTAssertEqual(calls, 1)
        }
    }

    /// I16: a task that outlives the wallet gets an error; upstream crashed the app.
    func testClosedWalletThrows() async throws {
        try await agent.wallet.close()
        do {
            _ = try await agent.connectionRepository.getById("any")
            XCTFail("Should throw")
        } catch {}
        let records = await agent.connectionRepository.getAll()
        XCTAssertTrue(records.isEmpty)
        try await agent.wallet.delete()
    }
}
