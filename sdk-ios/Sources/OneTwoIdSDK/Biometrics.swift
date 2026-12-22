import UIKit

/**
 A face-capture add-on. The core SDK has no vendor code: each vendor ships as its own package that implements this protocol,
 and the host app registers the ones it includes with ``OneTwoId/registerCapture(_:)``.

 The add-on only captures. The platform fetches the result from the vendor itself and decides; an add-on cannot report a pass.
*/
public protocol BiometricCapture: AnyObject, Sendable {
    /// Matches the platform provider's capture module, e.g. `aws-rekognition`.
    var provider: String { get }

    /// Increases when the add-on's contract with the platform changes.
    var version: Int { get }

    /// Runs the vendor's capture UI and returns what the vendor SDK produced. Throw ``OneTwoIdError/biometricCancelled``
    /// when the user backs out.
    @MainActor
    func capture(from viewController: UIViewController, session: CaptureSession) async throws -> CaptureOutput
}

/// What the platform prepared for one capture attempt.
public struct CaptureSession: Sendable {
    public let provider: String
    /// Vendor-specific JSON for the add-on only (it may hold short-lived credentials; never log or store it).
    public let clientConfigJson: String
    public let attempt: Int

    public init(provider: String, clientConfigJson: String, attempt: Int) {
        self.provider = provider
        self.clientConfigJson = clientConfigJson
        self.attempt = attempt
    }
}

/// Vendor-specific JSON the add-on returns; sent to the platform as is. `{}` when the vendor keeps the result.
public struct CaptureOutput: Sendable {
    public let clientOutputJson: String

    public init(clientOutputJson: String = "{}") {
        self.clientOutputJson = clientOutputJson
    }
}

public enum BiometricStatus: Sendable { case pending, passed, failed, expired, cancelled }

/// The organisation requires a face check before this offer can be accepted or this proof request answered.
public struct BiometricRequirement: Sendable, Equatable {
    public let status: BiometricStatus
    public let attemptsRemaining: Int
    /// The capture add-on needed, e.g. `aws-rekognition`.
    public let provider: String
    public let expiresAt: Date

    public init(status: BiometricStatus, attemptsRemaining: Int, provider: String, expiresAt: Date) {
        self.status = status
        self.attemptsRemaining = attemptsRemaining
        self.provider = provider
        self.expiresAt = expiresAt
    }
}

/// Result of ``OneTwoId/verifyFace(from:exchangeId:)``.
@frozen
public enum BiometricOutcome: Sendable, Equatable {
    /// The check passed: accept the offer or answer the proof request now.
    case passed

    /// This attempt failed; the user may try again.
    case failed(attemptsRemaining: Int)

    /// No attempts left: the organisation will cancel the exchange.
    case locked
}
