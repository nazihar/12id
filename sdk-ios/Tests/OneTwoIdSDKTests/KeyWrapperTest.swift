import XCTest
@testable import OneTwoIdSDK

final class KeyWrapperTest: XCTestCase {
    private let wrapper = SecureEnclaveKeyWrapper()
    private let key = Data("HfyxAyKK8Z2xVzWbXXy2erY32B9Bnr8WFgR5HfzjAnGx".utf8)

    func testAWrappedKeyComesBackAndIsNotReadableAtRest() throws {
        let wrapped = try wrapper.wrap(key)
        XCTAssertNil(wrapped.range(of: key))
        XCTAssertNil(wrapped.range(of: Data(key.base64EncodedString().utf8)))
        XCTAssertEqual(try SecureEnclaveKeyWrapper().unwrap(wrapped), key)
    }

    func testTheSameKeyIsWrappedDifferentlyEachTime() throws {
        XCTAssertNotEqual(try wrapper.wrap(key), try wrapper.wrap(key))
    }

    func testAChangedOrForeignValueIsRefused() throws {
        let first = try XCTUnwrap(JSONSerialization.jsonObject(with: try wrapper.wrap(key)) as? [String: Any])
        let second = try XCTUnwrap(JSONSerialization.jsonObject(with: try wrapper.wrap(key)) as? [String: Any])
        // One field of another wallet's value in this one's.
        for field in ["enclaveKey", "ephemeralPublicKey", "ciphertext"] {
            var mixed = first
            mixed[field] = second[field]
            XCTAssertThrowsError(try wrapper.unwrap(JSONSerialization.data(withJSONObject: mixed)), field)
        }
        XCTAssertThrowsError(try wrapper.unwrap(Data()))
    }
}
