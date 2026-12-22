import Foundation
import CryptoKit
import Base58Swift

/**
 12id fork change (I6): a revocation registry's tails file, fetched and checked before use.

 Upstream read it with a blocking call, without a size limit, and never compared it with the registry's `tailsHash`.
 AnonCreds does not check it either: a corrupted file makes every proof fail at the verifier. Here a file is used only when
 the base58 SHA-256 of its content is `tailsHash`; a cached file that does not match is fetched again.
*/
enum TailsFile {
    /// A registry of 100,000 is 24.4 MiB.
    static let maxBytes = 50 * 1024 * 1024

    static func fetch(client: AgentHttpClient, location: String, tailsHash: String, target: URL, maxBytes: Int = TailsFile.maxBytes) async throws -> URL {
        let files = FileManager.default
        if files.fileExists(atPath: target.path) {
            if try hash(of: target) == tailsHash {
                return target
            }
            try files.removeItem(at: target)
        }
        try files.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)

        // A name of its own, so two proofs that need the same file cannot write into each other's copy.
        let partial = target.appendingPathExtension("\(UUID().uuidString).part")
        defer { try? files.removeItem(at: partial) }
        if location.hasPrefix("http://") || location.hasPrefix("https://") {
            let (downloaded, _) = try await client.download(for: URLRequest(url: try AgentHttpClient.url(location)))
            try files.moveItem(at: downloaded, to: partial)
        } else {
            try files.copyItem(at: URL(fileURLWithPath: location), to: partial)
        }

        let size = (try files.attributesOfItem(atPath: partial.path)[.size] as? Int) ?? 0
        if size > maxBytes {
            throw AriesFrameworkError.frameworkError("The tails file from \(location) is \(size) bytes, over the \(maxBytes) limit")
        }
        let actual = try hash(of: partial)
        if actual != tailsHash {
            throw AriesFrameworkError.frameworkError("The tails file from \(location) does not match its hash (expected \(tailsHash), got \(actual))")
        }
        do {
            try files.moveItem(at: partial, to: target)
        } catch {
            // Another fetch of the same file may have finished first.
            guard files.fileExists(atPath: target.path), try hash(of: target) == tailsHash else {
                throw error
            }
        }
        return target
    }

    static func hash(of file: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        var hasher = SHA256()
        while let chunk = try handle.read(upToCount: 256 * 1024), !chunk.isEmpty {
            hasher.update(data: chunk)
        }
        return Base58.base58Encode([UInt8](hasher.finalize()))
    }
}
