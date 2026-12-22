import XCTest
@testable import OneTwoIdSDK

final class SdkStoreTest: XCTestCase {
    private var directory: URL!

    override func setUp() {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("store-\(UUID().uuidString)")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: directory)
    }

    func testAnEmptyDirectoryReadsAsTheDefaultState() throws {
        XCTAssertEqual(try SdkStore(directory: directory).read(), SdkState())
    }

    func testUpdatePersistsAcrossInstances() throws {
        try SdkStore(directory: directory).update {
            $0.label = "wallet"
            $0.mediatorInvitationUrl = "https://m/invitation"
        }
        try SdkStore(directory: directory).update { $0.genesisSha256 = "abc" }
        XCTAssertEqual(
            try SdkStore(directory: directory).read(),
            SdkState(label: "wallet", mediatorInvitationUrl: "https://m/invitation", genesisSha256: "abc"))
    }

    func testUnknownKeysFromANewerSdkAreIgnored() throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try Data(#"{"label":"w","somethingNew":1}"#.utf8).write(to: directory.appendingPathComponent("state.json"))
        XCTAssertEqual(try SdkStore(directory: directory).read(), SdkState(label: "w"))
    }

    /// Reading it as "no wallet yet" would delete the wallet.
    func testAnUnreadableStateIsAnErrorAndNotANewWallet() throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try Data("{".utf8).write(to: directory.appendingPathComponent("state.json"))
        XCTAssertThrowsError(try SdkStore(directory: directory).read())
    }

    func testClearRemovesTheDirectory() throws {
        let store = SdkStore(directory: directory)
        try store.write(SdkState(label: "w"))
        try store.clear()
        XCTAssertFalse(FileManager.default.fileExists(atPath: directory.path))
        try store.clear()
    }

    func testTheFolderIsLeftOutOfBackups() throws {
        try SdkStore(directory: directory).write(SdkState(label: "w"))
        XCTAssertEqual(try directory.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, true)
    }
}
