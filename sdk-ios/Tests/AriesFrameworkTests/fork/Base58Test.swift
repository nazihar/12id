import XCTest
@testable import AriesFramework

/// I17
class Base58Test: XCTestCase {
    /// From the Bitcoin and IETF base58 test vectors.
    func testKnownValues() {
        let vectors: [(hex: String, base58: String)] = [
            ("", ""),
            ("61", "2g"),
            ("73696d706c792061206c6f6e6720737472696e67", "2cFupjhnEsSn59qHXstmK2ffpLv2"),
            ("00eb15231dfceb60925886b67d065299925915aeb172c06647", "1NS17iag9jJgTHD1VXjvLCEnZuQ3rJDE9L"),
            ("00000000000000000000", "1111111111"),
            ("0000287fb4cd", "11233QC4")
        ]
        for (hex, base58) in vectors {
            let bytes = stride(from: 0, to: hex.count, by: 2).map { offset -> UInt8 in
                let start = hex.index(hex.startIndex, offsetBy: offset)
                return UInt8(hex[start..<hex.index(start, offsetBy: 2)], radix: 16)!
            }
            XCTAssertEqual(Base58.base58Encode(bytes), base58)
            XCTAssertEqual(Base58.base58Decode(base58), bytes)
        }
    }

    func testRandomKeysWithLeadingZeros() {
        for zeros in 0...3 {
            for _ in 0..<500 {
                let key = [UInt8](repeating: 0, count: zeros) + (zeros..<32).map { _ in UInt8.random(in: 0...255) }
                XCTAssertEqual(Base58.base58Decode(Base58.base58Encode(key)), key)
            }
        }
    }

    func testOtherCharactersAreRefused() {
        for string in ["0", "O", "I", "l", "a b", "é"] {
            XCTAssertNil(Base58.base58Decode(string))
        }
    }

    /// Both directions with wallet keys that start with a zero byte: as the receiver and as the sender.
    func testMessagesForKeysThatStartWithZero() async throws {
        let agent = Agent(agentConfig: try TestHelper.getBaseConfig(name: "base58"), agentDelegate: nil)
        try await agent.wallet.initialize()
        var verkey = ""
        for _ in 0..<20_000 where !verkey.hasPrefix("1") {
            let key = try agent.wallet.keyFactory.generate(alg: .ed25519, ephemeral: true)
            if try key.toPublicBytes().first == 0 {
                verkey = Base58.base58Encode([UInt8](try key.toPublicBytes()))
                try await agent.wallet.openSession().insertKey(name: verkey, key: key, metadata: nil, tags: nil, expiryMs: nil)
            }
        }
        XCTAssertTrue(verkey.hasPrefix("1"))

        let packed = try await agent.wallet.pack(message: TrustPingMessage(comment: "ping"), recipientKeys: [verkey], senderVerkey: verkey)
        let unpacked = try await agent.wallet.unpack(encryptedMessage: packed)
        XCTAssertEqual(unpacked.senderKey, verkey)
        XCTAssertEqual(try DIDParser.ConvertDidKeyToVerkey(did: DIDParser.ConvertVerkeyToDidKey(verkey: verkey)), verkey)
        try await agent.wallet.delete()
    }
}
