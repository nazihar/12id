import CryptoKit
import Foundation
import Security

/// Encrypts the wallet key at rest. A protocol so tests can replace the Secure Enclave.
protocol KeyWrapper: Sendable {
    func wrap(_ plain: Data) throws -> Data

    /// Throws when the wrapping key does not work on this phone or the data was not wrapped by it.
    func unwrap(_ wrapped: Data) throws -> Data
}

/**
 Encrypts to a P-256 key that lives in the Secure Enclave and cannot leave it: a throwaway key agrees on an AES-256-GCM key
 with it. What is stored is the Enclave's own encrypted form of its key, the throwaway public key and the ciphertext.
 Only this phone's Enclave can use the first, so nothing goes in the keychain, which would outlive an uninstall.

 No Face ID or passcode prompt, so a push-woken `sync` can open the wallet while the phone is locked.
*/
struct SecureEnclaveKeyWrapper: KeyWrapper {
    private struct Wrapped: Codable {
        var version = 1
        let enclaveKey: Data
        let ephemeralPublicKey: Data
        let ciphertext: Data
    }

    enum Failure: Error {
        case noSecureEnclave
        case accessControl
        case unknownVersion(Int)
    }

    func wrap(_ plain: Data) throws -> Data {
        guard SecureEnclave.isAvailable else {
            throw Failure.noSecureEnclave
        }
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, .privateKeyUsage, nil) else {
            throw Failure.accessControl
        }
        let enclaveKey = try SecureEnclave.P256.KeyAgreement.PrivateKey(compactRepresentable: false, accessControl: access)
        let ephemeral = P256.KeyAgreement.PrivateKey(compactRepresentable: false)
        let publicKey = ephemeral.publicKey.x963Representation
        let secret = try ephemeral.sharedSecretFromKeyAgreement(with: enclaveKey.publicKey)
        let box = try AES.GCM.seal(plain, using: key(secret, publicKey))
        guard let ciphertext = box.combined else {
            throw CryptoKitError.incorrectParameterSize
        }
        return try JSONEncoder().encode(Wrapped(enclaveKey: enclaveKey.dataRepresentation, ephemeralPublicKey: publicKey, ciphertext: ciphertext))
    }

    func unwrap(_ wrapped: Data) throws -> Data {
        let parts = try JSONDecoder().decode(Wrapped.self, from: wrapped)
        guard parts.version == 1 else {
            throw Failure.unknownVersion(parts.version)
        }
        let enclaveKey = try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: parts.enclaveKey)
        let ephemeral = try P256.KeyAgreement.PublicKey(x963Representation: parts.ephemeralPublicKey)
        let secret = try enclaveKey.sharedSecretFromKeyAgreement(with: ephemeral)
        return try AES.GCM.open(AES.GCM.SealedBox(combined: parts.ciphertext), using: key(secret, parts.ephemeralPublicKey))
    }

    private func key(_ secret: SharedSecret, _ ephemeralPublicKey: Data) -> SymmetricKey {
        return secret.hkdfDerivedSymmetricKey(
            using: SHA256.self, salt: ephemeralPublicKey, sharedInfo: Data("com.onetwoid.sdk.wallet-key".utf8), outputByteCount: 32)
    }
}
