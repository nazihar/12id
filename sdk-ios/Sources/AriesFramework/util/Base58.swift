import Foundation

/**
 12id fork change (I17): base58 with the Bitcoin alphabet, in place of the `Base58Swift` package. That package decodes a
 leading zero byte as 49 (the character "1"), so every key that starts with a zero was read as another key.
*/
enum Base58 {
    private static let alphabet = [UInt8]("123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz".utf8)
    private static let digits: [UInt8: Int] = Dictionary(uniqueKeysWithValues: alphabet.enumerated().map { ($1, $0) })

    static func base58Encode(_ bytes: [UInt8]) -> String {
        let zeros = bytes.prefix { $0 == 0 }.count
        let encoded = convert(bytes.dropFirst(zeros).map { Int($0) }, from: 256, to: 58)
        return String(repeating: "1", count: zeros) + String(decoding: encoded.map { alphabet[$0] }, as: UTF8.self)
    }

    /// Nil when the string has a character outside the alphabet.
    static func base58Decode(_ string: String) -> [UInt8]? {
        var values = [Int]()
        for character in string.utf8 {
            guard let value = digits[character] else {
                return nil
            }
            values.append(value)
        }
        let zeros = values.prefix { $0 == 0 }.count
        let decoded = convert(Array(values.dropFirst(zeros)), from: 58, to: 256)
        return [UInt8](repeating: 0, count: zeros) + decoded.map { UInt8($0) }
    }

    /// The same number in another base, most significant digit first and without leading zeros.
    private static func convert(_ number: [Int], from: Int, to: Int) -> [Int] {
        var result = [Int]() // least significant digit first
        for digit in number {
            var carry = digit
            for index in result.indices {
                carry += result[index] * from
                result[index] = carry % to
                carry /= to
            }
            while carry > 0 {
                result.append(carry % to)
                carry /= to
            }
        }
        return result.reversed()
    }
}
