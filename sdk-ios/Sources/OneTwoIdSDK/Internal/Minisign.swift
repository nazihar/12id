import CryptoKit
import Foundation

/// A minisign public key: the base64 line of a `.pub` file (`Ed`, an 8-byte key id, the Ed25519 key).
struct MinisignPublicKey {
    let keyId: Data
    let key: Curve25519.Signing.PublicKey

    /// Accepts the bare base64 line or a whole `.pub` file; `nil` when it is not a minisign key.
    init?(_ text: String) {
        let lines = text.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }
        guard let line = lines.last(where: { !$0.isEmpty }), let data = Data(base64Encoded: line) else {
            return nil
        }
        let bytes = [UInt8](data)
        guard bytes.count == 42, bytes.starts(with: Array("Ed".utf8)),
              let key = try? Curve25519.Signing.PublicKey(rawRepresentation: Data(bytes[10...])) else {
            return nil
        }
        self.keyId = Data(bytes[2..<10])
        self.key = key
    }
}

/**
 Verifies a minisign signature (https://jedisct1.github.io/minisign/): Ed25519 over the file's BLAKE2b-512 hash (`ED`, what
 minisign writes) or over the file itself (`Ed`, the legacy format), and a second signature over the first one plus the
 trusted comment.
*/
enum Minisign {
    private static let trustedComment = "trusted comment: "

    /// True when `signatureFile` is a valid signature of `message` by one of `trustedKeys`.
    static func verify(_ message: Data, signatureFile: String, trustedKeys: [MinisignPublicKey]) -> Bool {
        let lines = signatureFile.split(whereSeparator: \.isNewline).map(String.init)
        guard lines.count == 4, lines[2].hasPrefix(trustedComment),
              let signatureData = Data(base64Encoded: lines[1].trimmingCharacters(in: .whitespaces)),
              let globalSignature = Data(base64Encoded: lines[3].trimmingCharacters(in: .whitespaces)),
              signatureData.count == 74, globalSignature.count == 64 else {
            return false
        }
        let bytes = [UInt8](signatureData)
        let signed: Data
        switch bytes[0..<2] {
        case [UInt8(ascii: "E"), UInt8(ascii: "D")]: signed = Data(Blake2b512.hash([UInt8](message)))
        case [UInt8(ascii: "E"), UInt8(ascii: "d")]: signed = message
        default: return false
        }
        let keyId = Data(bytes[2..<10])
        let signature = Data(bytes[10...])
        let comment = Data(lines[2].dropFirst(trustedComment.count).utf8)
        return trustedKeys.contains { trusted in
            trusted.keyId == keyId
                && trusted.key.isValidSignature(signature, for: signed)
                && trusted.key.isValidSignature(globalSignature, for: signature + comment)
        }
    }
}

/// BLAKE2b with a 64-byte digest and no key (RFC 7693). CryptoKit has none, and minisign needs it.
enum Blake2b512 {
    private static let blockSize = 128

    private static let initial: [UInt64] = [
        0x6a09e667f3bcc908, 0xbb67ae8584caa73b, 0x3c6ef372fe94f82b, 0xa54ff53a5f1d36f1,
        0x510e527fade682d1, 0x9b05688c2b3e6c1f, 0x1f83d9abfb41bd6b, 0x5be0cd19137e2179
    ]

    private static let sigma: [[Int]] = [
        [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
        [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
        [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
        [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
        [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13],
        [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
        [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11],
        [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
        [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
        [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0]
    ]

    static func hash(_ input: [UInt8]) -> [UInt8] {
        var h = initial
        h[0] ^= 0x01010040 // digest length 64, no key, fanout 1, depth 1

        // Every block but the last; the last one is compressed with the final flag even when it is full.
        var offset = 0
        while input.count - offset > blockSize {
            compress(&h, input[offset..<(offset + blockSize)], counter: UInt64(offset + blockSize), last: false)
            offset += blockSize
        }
        var tail = Array(input[offset...])
        tail += [UInt8](repeating: 0, count: blockSize - tail.count)
        compress(&h, tail[...], counter: UInt64(input.count), last: true)

        return h.flatMap { word in (0..<8).map { UInt8(truncatingIfNeeded: word >> (8 * UInt64($0))) } }
    }

    private static func compress(_ h: inout [UInt64], _ block: ArraySlice<UInt8>, counter: UInt64, last: Bool) {
        let m = (0..<16).map { word -> UInt64 in
            (0..<8).reversed().reduce(0) { ($0 << 8) | UInt64(block[block.startIndex + word * 8 + $1]) }
        }
        var v = h + initial
        v[12] ^= counter // inputs here are far below 2^64 bytes, so the counter's high word stays 0
        if last {
            v[14] = ~v[14]
        }
        for round in 0..<12 {
            let s = sigma[round % 10]
            mix(&v, 0, 4, 8, 12, m[s[0]], m[s[1]])
            mix(&v, 1, 5, 9, 13, m[s[2]], m[s[3]])
            mix(&v, 2, 6, 10, 14, m[s[4]], m[s[5]])
            mix(&v, 3, 7, 11, 15, m[s[6]], m[s[7]])
            mix(&v, 0, 5, 10, 15, m[s[8]], m[s[9]])
            mix(&v, 1, 6, 11, 12, m[s[10]], m[s[11]])
            mix(&v, 2, 7, 8, 13, m[s[12]], m[s[13]])
            mix(&v, 3, 4, 9, 14, m[s[14]], m[s[15]])
        }
        for i in 0..<8 {
            h[i] ^= v[i] ^ v[i + 8]
        }
    }

    // swiftlint:disable:next function_parameter_count
    private static func mix(_ v: inout [UInt64], _ a: Int, _ b: Int, _ c: Int, _ d: Int, _ x: UInt64, _ y: UInt64) {
        v[a] = v[a] &+ v[b] &+ x
        v[d] = rotate(v[d] ^ v[a], 32)
        v[c] = v[c] &+ v[d]
        v[b] = rotate(v[b] ^ v[c], 24)
        v[a] = v[a] &+ v[b] &+ y
        v[d] = rotate(v[d] ^ v[a], 16)
        v[c] = v[c] &+ v[d]
        v[b] = rotate(v[b] ^ v[c], 63)
    }

    private static func rotate(_ value: UInt64, _ bits: UInt64) -> UInt64 {
        return (value >> bits) | (value << (64 - bits))
    }
}
