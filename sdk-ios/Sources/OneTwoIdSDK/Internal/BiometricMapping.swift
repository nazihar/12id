import Foundation

/// Pure mapping and decisions for the face check, kept out of `WalletCore` for unit tests.
enum BiometricMapping {
    /// How often and how long `verifyFace` waits for the vendor's result.
    static let resultPolls = 15
    static let resultPollDelay: TimeInterval = 1

    static func requirement(_ dto: BiometricRequirementDto) -> BiometricRequirement {
        let status: BiometricStatus
        switch dto.status {
        case "passed": status = .passed
        case "failed": status = .failed
        case "expired": status = .expired
        case "cancelled": status = .cancelled
        default: status = .pending
        }
        return BiometricRequirement(
            status: status,
            attemptsRemaining: dto.attemptsRemaining,
            provider: dto.captureProvider,
            expiresAt: date(dto.expiresAt) ?? Date(timeIntervalSince1970: 0))
    }

    static func outcome(_ dto: SessionOutcomeDto) -> BiometricOutcome {
        switch dto.outcome {
        case "passed": return .passed
        case "locked": return .locked
        default: return .failed(attemptsRemaining: dto.attemptsRemaining)
        }
    }

    /// The client-side guard before accept/respond. It only improves the user experience: the platform holds the exchange
    /// regardless. Unknown (offline) requirements do not block.
    static func check(_ exchangeId: String, _ requirement: BiometricRequirement?) throws {
        switch requirement?.status {
        case nil, .passed: return
        case .pending: throw OneTwoIdError.biometricRequired(exchangeId: exchangeId)
        default: throw OneTwoIdError.biometricFailed(attemptsRemaining: 0)
        }
    }

    /// ISO 8601, with or without fractions of a second.
    private static func date(_ text: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = formatter.date(from: text) {
            return date
        }
        formatter.formatOptions = .withInternetDateTime
        return formatter.date(from: text)
    }
}
