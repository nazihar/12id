import Foundation
internal import AriesFramework

/// What the SDK must remember between launches.
struct SdkState: Codable, Equatable {
    /// The wallet key, wrapped by this phone's Secure Enclave.
    var wrappedWalletKey: Data?
    /// The label the wallet was onboarded with.
    var label: String?
    /// The single-use mediator invitation this wallet mediated through; passed unchanged on every launch.
    var mediatorInvitationUrl: String?
    /// sha256 of the cached genesis file in use.
    var genesisSha256: String?
    /// Where the ledger is read over HTTPS; nil: its own ports.
    var ledgerReadUrl: String?
}

/**
 The SDK's folder and its state file. Everything the wallet has is under this folder, so an uninstall removes all of it.

 The folder stays out of iCloud and computer backups: the wallet key works on this phone only. Its files can be read once the
 phone has been unlocked after a restart, also while it is locked again, so a push can open the wallet.
*/
final class SdkStore: Sendable {
    let directory: URL

    private var file: URL { directory.appendingPathComponent("state.json") }

    init(directory: URL) {
        self.directory = directory
    }

    static var defaultDirectory: URL {
        return FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("OneTwoId")
    }

    /// Throws when the file exists and cannot be read, e.g. before the first unlock after a restart: taking that for a new
    /// wallet would delete the old one.
    func read() throws -> SdkState {
        guard FileManager.default.fileExists(atPath: file.path) else {
            return SdkState()
        }
        let data: Data
        do {
            data = try Data(contentsOf: file)
        } catch let error as CocoaError where error.code == .fileReadNoPermission {
            throw OneTwoIdError.internalError(detail: "the phone has not been unlocked since it was restarted; try again after that", underlying: error)
        }
        return try JSONDecoder().decode(SdkState.self, from: data)
    }

    func write(_ state: SdkState) throws {
        try prepareDirectory()
        try JSONEncoder().encode(state).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    @discardableResult
    func update(_ change: (inout SdkState) -> Void) throws -> SdkState {
        var state = try read()
        change(&state)
        try write(state)
        return state
    }

    func clear() throws {
        try Wallet.removeFolder(directory)
    }

    private func prepareDirectory() throws {
        // New files take the folder's protection, the wallet database included.
        let protection = [FileAttributeKey.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: protection)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var directory = directory
        try directory.setResourceValues(values)
    }
}
