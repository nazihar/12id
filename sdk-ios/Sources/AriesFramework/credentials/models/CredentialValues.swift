
import Foundation
import CryptoKit

struct CredentialValues {
    static func convertAttributesToValues(attributes: [CredentialPreviewAttribute]) throws -> String {
        let values = attributes.reduce("") { (result, attribute) -> String in
            return result + "\"\(attribute.name)\": \(["raw": attribute.value, "encoded": encode(attribute.value)].toString()),"
        }

        return "{ \(values.dropLast()) }"
    }

    static func encode(_ value: String) -> String {
        if isInt32(value) {
            return value
        }

        // The SHA-256 as a decimal number.
        let digits = Base58.convert(SHA256.hash(data: Data(value.utf8)).map { Int($0) }, from: 256, to: 10)
        return digits.map(String.init).joined()
    }

    static func isInt32(_ value: String) -> Bool {
        if let intValue = Int(value) {
            return intValue >= -2147483648 && intValue <= 2147483647
        }
        return false
    }

    static func checkValidEncoding(raw: String, encoded: String) -> Bool {
        return encoded == encode(raw)
    }
}
