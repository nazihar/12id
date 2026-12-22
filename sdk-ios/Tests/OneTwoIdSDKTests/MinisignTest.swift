import XCTest
@testable import OneTwoIdSDK

final class MinisignTest: XCTestCase {
    private func hex(_ bytes: [UInt8]) -> String {
        return bytes.map { String(format: "%02x", $0) }.joined()
    }

    /// `(i * 7 + 3) & 0xff` per byte; the digests come from Node's `createHash('blake2b512')`.
    private func pattern(_ size: Int) -> [UInt8] {
        return (0..<size).map { UInt8(($0 * 7 + 3) & 0xff) }
    }

    private var genesis: Data!
    private var signature: String!
    private var stagingKey: MinisignPublicKey!

    override func setUpWithError() throws {
        genesis = try StagingGenesis.file("staging-v2.txn")
        signature = String(decoding: try StagingGenesis.file("staging-v2.txn.minisig"), as: UTF8.self)
        stagingKey = try XCTUnwrap(MinisignPublicKey(StagingGenesis.publicKey))
    }

    func testBlake2bMatchesTheRfc7693Vectors() {
        XCTAssertEqual(hex(Blake2b512.hash([])),
            "786a02f742015903c6c6fd852552d272912f4740e15847618a86e217f71f5419d25e1031afee585313896444934eb04b903a685b1448b755d56f701afe9be2ce")
        XCTAssertEqual(hex(Blake2b512.hash(Array("abc".utf8))),
            "ba80a53f981c4d0d6a2797b69f12f6e94c212f14685ac4b74b12bb6fdbffa2d17d87c5392aab792dc252d5de4533cc9518d38aa8dbf1925ab92386edd4009923")
    }

    func testBlake2bIsRightOnBothSidesOfEveryBlockBoundary() {
        let expected = [
            127: "71546bbf9110ad184cc60f2eb120fcfd9b4dbbca7a7f1270045b8a23a6a4f4330f65c1f030dd2f5fabc6c57617242c37cf427bd90407fac5b9deffd3ae888c39",
            128: "2d9e329f42afa3601d646692b81c13e87fcaff5bf15972e9813d7373cb6d181f9599f4d513d4af4fd6ebd37497aceb29aba5ee23ed764d8510b552bd088814fb",
            129: "47889df9eb4d717afc5019df5c6a83df00a0b8677395e078cd5778ace0f338a618e68b7d9afb065d9e6a01ccd31d109447e7fae771c3ee3e105709194122ba2b",
            255: "1a5199ac66a00e8a87ad1c7fbad30b33137dd8312bf6d98602dacf8f40ea2cb623a7fbc63e5a6bfa434d337ae7da5ca1a52502a215a3fe0297a151be85d88789",
            256: "91019c558584980249ca43eceed27e19f1c3c24161b93eed1eee2a6a774f60bf8a81b43750870bee1698feac9c5336ae4d5c842e7ead159bf3916387e8ded9ae",
            257: "9f1975efca45e7b74b020975d4d2c22802906ed8bfefca51ac497bd23147fc8f303890d8e5471ab6caaa02362e831a9e8d3435279912ccd4842c7806b096c348",
            1000: "4bdd2c9cf31d797a81d245c989ffb7515143ca345c66f73087dd5c58bf642bf083ba16894eab79e3b08d5126404d833e7510271b50be36a7b7cbbb46f5c89fac"
        ]
        for (size, digest) in expected {
            XCTAssertEqual(hex(Blake2b512.hash(pattern(size))), digest, "size \(size)")
        }
    }

    func testTheSignatureMinisignWroteForStagingsGenesisVerifies() {
        XCTAssertTrue(Minisign.verify(genesis, signatureFile: signature, trustedKeys: [stagingKey]))
    }

    func testAChangedGenesisFileIsRefused() {
        var tampered = genesis!
        tampered[100] ^= 1
        XCTAssertFalse(Minisign.verify(tampered, signatureFile: signature, trustedKeys: [stagingKey]))
    }

    func testAChangedTrustedCommentIsRefused() {
        let tampered = signature.replacingOccurrences(of: "12id genesis v2", with: "12id genesis v3")
        XCTAssertNotEqual(tampered, signature)
        XCTAssertFalse(Minisign.verify(genesis, signatureFile: tampered, trustedKeys: [stagingKey]))
    }

    func testASignatureFromAKeyThatIsNotTrustedIsRefused() throws {
        let other = try XCTUnwrap(MinisignPublicKey(TestMinisign().publicKey))
        XCTAssertFalse(Minisign.verify(genesis, signatureFile: signature, trustedKeys: [other]))
        XCTAssertFalse(Minisign.verify(genesis, signatureFile: signature, trustedKeys: []))
    }

    func testAnotherKeyThatClaimsTheTrustedKeysIdIsRefused() throws {
        let trusted = TestMinisign()
        let impostor = TestMinisign() // same default key id, different key
        let message = Data("genesis".utf8)
        let keys = [try XCTUnwrap(MinisignPublicKey(trusted.publicKey))]
        XCTAssertTrue(Minisign.verify(message, signatureFile: try trusted.sign(message), trustedKeys: keys))
        XCTAssertFalse(Minisign.verify(message, signatureFile: try impostor.sign(message), trustedKeys: keys))
    }

    func testAnyOneOfSeveralTrustedKeysIsEnough() throws {
        let backup = TestMinisign(keyId: [9, 9, 9, 9, 9, 9, 9, 9])
        let message = Data("genesis".utf8)
        let keys: [MinisignPublicKey] = [stagingKey, try XCTUnwrap(MinisignPublicKey(backup.publicKey))]
        XCTAssertTrue(Minisign.verify(message, signatureFile: try backup.sign(message), trustedKeys: keys))
        XCTAssertTrue(Minisign.verify(genesis, signatureFile: signature, trustedKeys: keys))
    }

    func testTheLegacyFormatSignsTheFileItself() throws {
        let signer = TestMinisign()
        let message = Data(pattern(300))
        let keys = [try XCTUnwrap(MinisignPublicKey(signer.publicKey))]
        let file = try signer.sign(message, prehashed: false)
        XCTAssertTrue(Minisign.verify(message, signatureFile: file, trustedKeys: keys))
        XCTAssertFalse(Minisign.verify(Data(pattern(301)), signatureFile: file, trustedKeys: keys))
    }

    func testAMalformedSignatureFileIsRefused() {
        let lines = signature.split(separator: "\n").map(String.init)
        let malformed = [
            [],
            ["not a signature"],
            Array(lines.prefix(2)),
            Array(lines.prefix(3)),
            lines.prefix(3) + ["!!!not base64!!!"],
            [lines[0], "AAAA", lines[2], lines[3]],
            [lines[0], lines[1], "untrusted comment: x", lines[3]]
        ]
        for file in malformed.map({ $0.joined(separator: "\n") }) {
            XCTAssertFalse(Minisign.verify(genesis, signatureFile: file, trustedKeys: [stagingKey]), "accepted: \(file)")
        }
    }

    func testAPublicKeyIsTheBase64LineOrTheWholePubFile() {
        let line = StagingGenesis.publicKey
        XCTAssertNotNil(MinisignPublicKey(line))
        XCTAssertNotNil(MinisignPublicKey("untrusted comment: minisign public key B84C710C4BA2C31C\n\(line)\n"))
        for bad in ["", "RWQcw6JL", "not base64 at all", "QU" + line.dropFirst(2)] {
            XCTAssertNil(MinisignPublicKey(bad), "accepted: \(bad)")
        }
    }
}
