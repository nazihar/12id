import CryptoKit
import Foundation
@testable import OneTwoIdSDK

/// A minisign key pair for tests: signs the way `minisign -S` does.
struct TestMinisign {
    private let key = Curve25519.Signing.PrivateKey()
    private let keyId: [UInt8]

    init(keyId: [UInt8] = [1, 2, 3, 4, 5, 6, 7, 8]) {
        self.keyId = keyId
    }

    /// The base64 line of the `.pub` file.
    var publicKey: String {
        return (Data("Ed".utf8) + keyId + key.publicKey.rawRepresentation).base64EncodedString()
    }

    func sign(_ message: Data, trustedComment: String = "test genesis", prehashed: Bool = true) throws -> String {
        let signature = try key.signature(for: prehashed ? Data(Blake2b512.hash([UInt8](message))) : message)
        let global = try key.signature(for: signature + Data(trustedComment.utf8))
        let line = (Data((prehashed ? "ED" : "Ed").utf8) + keyId + signature).base64EncodedString()
        return "untrusted comment: signature from minisign secret key\n\(line)\ntrusted comment: \(trustedComment)\n\(global.base64EncodedString())\n"
    }
}

enum StagingGenesis {
    static let publicKey = "RWQcw6JLDHFMuOVVvjNl887FZ2kqxSzBxotXAiQmvIYZCqb+10Dvu/s9"

    /// Staging's genesis v2 and its signature as published on 2026-10-04.
    static func file(_ name: String) throws -> Data {
        guard let url = Bundle.module.url(forResource: name, withExtension: nil, subdirectory: "genesis") else {
            throw CocoaError(.fileNoSuchFile)
        }
        return try Data(contentsOf: url)
    }
}
