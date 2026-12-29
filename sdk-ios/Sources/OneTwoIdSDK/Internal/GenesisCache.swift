import CryptoKit
import Foundation

/// The genesis file the framework opens, the checksum it was verified against, and where the ledger is read over HTTPS (nil:
/// its own ports).
struct ResolvedGenesis: Equatable {
    let file: URL
    let sha256: String
    var readUrl: String?
}

/**
 Fetches the genesis file named by `GET /v1/ledger` and caches it as `genesis-<sha256>.txn` with its minisign signature next
 to it. When the platform is unreachable, the cached file is used.

 The file is trusted only when its signature verifies against one of `trustedKeys`, which come from the app's configuration,
 not from the platform. The checksum and the signature URL in `/v1/ledger` are hints: they arrive over the same connection as
 the file, so a compromised platform could replace all of them together. The signature is checked on every start, cached
 file included.
*/
struct GenesisCache {
    private static let prefix = "genesis-"

    let directory: URL
    let client: PlatformClient
    let trustedKeys: [MinisignPublicKey]

    init(directory: URL, client: PlatformClient, trustedKeys: [String]) throws {
        self.directory = directory
        self.client = client
        self.trustedKeys = try trustedKeys.map { text in
            guard let key = MinisignPublicKey(text) else {
                throw OneTwoIdError.invalidConfiguration(detail: "genesisPublicKeys: not a minisign public key: \(text)")
            }
            return key
        }
    }

    static func sha256(_ data: Data) -> String {
        return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    /// `knownSha256` and `knownReadUrl` are what the last start resolved, for a start without a network.
    func resolve(knownSha256: String?, knownReadUrl: String? = nil) async throws -> ResolvedGenesis {
        let config: LedgerConfig
        do {
            config = try await client.ledgerConfig()
        } catch let error as OneTwoIdError {
            guard case .networkUnavailable = error else {
                throw error
            }
            guard let cached = cached(knownSha256, readUrl: knownReadUrl) else {
                throw OneTwoIdError.ledgerUnavailable(detail: "no cached genesis and the platform is unreachable", underlying: error)
            }
            return cached
        }

        let expected = config.genesis.sha256.lowercased()
        let readUrl = try config.readUrl()
        if let cached = cached(expected, readUrl: readUrl) {
            return cached
        }

        let genesis = try await client.download(config.genesis.url)
        let actual = GenesisCache.sha256(genesis)
        guard actual == expected else {
            throw OneTwoIdError.ledgerUnavailable(detail: "genesis checksum mismatch (expected \(expected), got \(actual))", underlying: nil)
        }
        guard let signatureUrl = config.genesis.signatureUrl else {
            throw OneTwoIdError.ledgerUnavailable(detail: "the platform publishes no genesis signature", underlying: nil)
        }
        let signature = try await client.download(signatureUrl)
        guard signedByTrustedKey(genesis, signature) else {
            throw OneTwoIdError.ledgerUnavailable(detail: "the genesis signature is not from a trusted key", underlying: nil)
        }

        let files = FileManager.default
        try files.createDirectory(at: directory, withIntermediateDirectories: true)
        let target = file(expected)
        try signature.write(to: signatureFile(expected), options: .atomic)
        try genesis.write(to: target, options: .atomic)
        // Keep only the genesis in use; a rotated genesis leaves the old files behind otherwise.
        for old in (try? files.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        where old.lastPathComponent.hasPrefix(GenesisCache.prefix) && !old.lastPathComponent.hasPrefix(target.lastPathComponent) {
            try? files.removeItem(at: old)
        }
        return ResolvedGenesis(file: target, sha256: expected, readUrl: readUrl)
    }

    /// The cached file for `sha256`, only if its content still matches and its stored signature verifies.
    private func cached(_ sha256: String?, readUrl: String?) -> ResolvedGenesis? {
        guard let sha256 = sha256,
              let genesis = try? Data(contentsOf: file(sha256)),
              let signature = try? Data(contentsOf: signatureFile(sha256)),
              GenesisCache.sha256(genesis) == sha256, signedByTrustedKey(genesis, signature) else {
            return nil
        }
        return ResolvedGenesis(file: file(sha256), sha256: sha256, readUrl: readUrl)
    }

    private func signedByTrustedKey(_ genesis: Data, _ signature: Data) -> Bool {
        return Minisign.verify(genesis, signatureFile: String(decoding: signature, as: UTF8.self), trustedKeys: trustedKeys)
    }

    private func file(_ sha256: String) -> URL {
        return directory.appendingPathComponent("\(GenesisCache.prefix)\(sha256).txn")
    }

    private func signatureFile(_ sha256: String) -> URL {
        return directory.appendingPathComponent("\(GenesisCache.prefix)\(sha256).txn.minisig")
    }
}
