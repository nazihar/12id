import Foundation

/// Every error the SDK reports. Check the case to decide how to recover.
public enum OneTwoIdError: Error {
    /// A call was made before ``OneTwoId/initialize(_:)`` completed.
    case notInitialized

    /// The platform rejected the wallet token, also after asking the token provider again. Get a new token from your backend.
    case walletTokenRejected

    /// The platform, ledger, mediator or an organisation could not be reached, or refused the message. Retry later:
    /// an offer or proof request whose answer was not sent is still pending.
    case networkUnavailable(underlying: Error?)

    /// The platform answered with an unexpected status.
    case platformError(statusCode: Int, detail: String)

    /// The URL is not a connection invitation this wallet can accept.
    case invalidInvitation(underlying: Error?)

    /// The mediator did not answer. Messages keep queueing there; retry with ``OneTwoId/initialize(_:)`` or
    /// ``OneTwoId/sync(timeout:)``.
    case mediatorUnavailable(underlying: Error?)

    /// The ledger configuration or genesis file could not be obtained, or was not signed by a trusted key.
    case ledgerUnavailable(detail: String, underlying: Error?)

    /// No offer, proof request, credential or connection with that id.
    case notFound(id: String)

    /// The selection does not cover every group of the request, or names a credential that cannot answer it.
    case invalidSelection(detail: String)

    /// The wallet exists but its key can no longer be read, e.g. files restored onto another phone.
    /// The wallet cannot be recovered: call ``OneTwoId/reset()`` and let issuers re-issue credentials.
    case walletKeyLost(underlying: Error?)

    /// The organisation requires a face check that has not passed yet. Call ``OneTwoId/verifyFace(from:exchangeId:)`` first.
    case biometricRequired(exchangeId: String)

    /// The face check failed and no attempts are left (or it expired); the organisation cancels the exchange.
    case biometricFailed(attemptsRemaining: Int)

    /// The app does not include the capture add-on this organisation's provider needs.
    case biometricCaptureUnavailable(provider: String)

    /// The user left the capture screen. The attempt may still count.
    case biometricCancelled

    /// The ``OneTwoIdConfig`` cannot be used, e.g. an `apiBaseUrl` that is not https.
    case invalidConfiguration(detail: String)

    /// An unexpected failure.
    case internalError(detail: String, underlying: Error?)
}

extension OneTwoIdError: LocalizedError {
    public var errorDescription: String? {
        switch self {
        case .notInitialized: return "OneTwoId.initialize() has not completed"
        case .walletTokenRejected: return "the platform rejected the wallet token"
        case .networkUnavailable: return "network unavailable"
        case .platformError(let statusCode, let detail): return "platform error \(statusCode): \(detail)"
        case .invalidInvitation: return "invalid invitation"
        case .mediatorUnavailable: return "the mediator did not answer"
        case .ledgerUnavailable(let detail, _): return "ledger unavailable: \(detail)"
        case .notFound(let id): return "not found: \(id)"
        case .invalidSelection(let detail): return "invalid selection: \(detail)"
        case .walletKeyLost: return "the wallet key cannot be read"
        case .biometricRequired(let exchangeId): return "a biometric check is required for \(exchangeId)"
        case .biometricFailed: return "the biometric check failed"
        case .biometricCaptureUnavailable(let provider): return "no capture add-on registered for \(provider)"
        case .biometricCancelled: return "the face capture was cancelled"
        case .invalidConfiguration(let detail): return "invalid configuration: \(detail)"
        case .internalError(let detail, _): return detail
        }
    }
}
