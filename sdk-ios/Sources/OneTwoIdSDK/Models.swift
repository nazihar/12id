import Foundation

/// Lifecycle of the wallet inside this process.
@frozen
public enum WalletState: Sendable {
    case uninitialized
    case initializing
    case ready
    case failed(OneTwoIdError)
}

/// Whether a connection with an issuer or verifier can carry exchanges yet.
@frozen
public enum ConnectionStatus: Sendable { case pending, connected }

/// A pairwise connection with an organisation.
public struct Connection: Sendable, Equatable, Identifiable {
    public let id: String
    /// The organisation's display name, when it sent one.
    public let label: String?
    public let status: ConnectionStatus
    public let createdAt: Date

    public init(id: String, label: String?, status: ConnectionStatus, createdAt: Date) {
        self.id = id
        self.label = label
        self.status = status
        self.createdAt = createdAt
    }
}

/// A credential stored in the wallet.
public struct Credential: Sendable, Equatable, Identifiable {
    public let id: String
    public let schemaName: String
    public let schemaVersion: String
    public let credentialDefinitionId: String
    public let attributes: [String: String]
    /// The last second (UTC) of the platform's mandatory `expiresOn` date (`YYYYMMDD`): the credential is accepted through
    /// the end of that day. `nil` when the attribute is missing or not a date.
    public let expiresAt: Date?
    /// True when the organisation can revoke or suspend it. Whether it is revoked now is a ledger read:
    /// ``OneTwoId/credentialStatus(_:)``.
    public let revocable: Bool

    public init(
        id: String,
        schemaName: String,
        schemaVersion: String,
        credentialDefinitionId: String,
        attributes: [String: String],
        expiresAt: Date?,
        revocable: Bool = false) {

        self.id = id
        self.schemaName = schemaName
        self.schemaVersion = schemaVersion
        self.credentialDefinitionId = credentialDefinitionId
        self.attributes = attributes
        self.expiresAt = expiresAt
        self.revocable = revocable
    }

    /// True once ``expiresAt`` has passed. Verifiers will then refuse proofs from this credential.
    public func isExpired(at date: Date = Date()) -> Bool {
        return expiresAt.map { $0 < date } ?? false
    }
}

/// Whether verifiers accept a credential now, as far as revocation goes (``OneTwoId/credentialStatus(_:)``). Expiry is
/// separate (``Credential/isExpired(at:)``).
public enum CredentialStatus: Sendable {
    /// Revocable and not revoked.
    case active

    /// Revoked or suspended by the organisation: proof requests no longer accept it. The ledger does not tell the two
    /// apart; a suspended credential can become ``active`` again.
    case revoked

    /// Issued under a definition without revocation; only its expiry ends it.
    case notRevocable

    /// The ledger could not be read (offline); try again later.
    case unknown
}

/// A credential an organisation offers; accept or decline it.
public struct CredentialOffer: Sendable, Equatable, Identifiable {
    public let id: String
    public let connectionId: String
    public let connectionLabel: String?
    public let credentialDefinitionId: String?
    public let attributes: [String: String]
    public let receivedAt: Date
    /// Set when the organisation requires a face check first (``OneTwoId/verifyFace(from:exchangeId:)``); `nil` otherwise,
    /// or when unknown offline.
    public let biometric: BiometricRequirement?

    public init(
        id: String,
        connectionId: String,
        connectionLabel: String?,
        credentialDefinitionId: String?,
        attributes: [String: String],
        receivedAt: Date,
        biometric: BiometricRequirement? = nil) {

        self.id = id
        self.connectionId = connectionId
        self.connectionLabel = connectionLabel
        self.credentialDefinitionId = credentialDefinitionId
        self.attributes = attributes
        self.receivedAt = receivedAt
        self.biometric = biometric
    }
}

/// One group of attributes a verifier asks to see, all from the same credential.
public struct RequestedAttributeGroup: Sendable, Equatable {
    public let key: String
    public let attributeNames: [String]

    public init(key: String, attributeNames: [String]) {
        self.key = key
        self.attributeNames = attributeNames
    }
}

/// A condition a verifier asks to be proven without revealing the value, e.g. `expiresOn >= 20270101`.
public struct RequestedPredicate: Sendable, Equatable {
    public let key: String
    public let attributeName: String
    /// `<`, `<=`, `>` or `>=`.
    public let comparison: String
    public let value: Int

    public init(key: String, attributeName: String, comparison: String, value: Int) {
        self.key = key
        self.attributeName = attributeName
        self.comparison = comparison
        self.value = value
    }
}

/// A proof request from a verifier; respond with a ``ProofSelection`` or decline it.
public struct ProofRequest: Sendable, Equatable, Identifiable {
    public let id: String
    public let connectionId: String
    public let connectionLabel: String?
    public let name: String
    /// Sorted by key.
    public let attributeGroups: [RequestedAttributeGroup]
    /// Sorted by key.
    public let predicates: [RequestedPredicate]
    public let receivedAt: Date
    /// Set when the verifier requires a face check first (``OneTwoId/verifyFace(from:exchangeId:)``); `nil` otherwise, or
    /// when unknown offline.
    public let biometric: BiometricRequirement?

    public init(
        id: String,
        connectionId: String,
        connectionLabel: String?,
        name: String,
        attributeGroups: [RequestedAttributeGroup],
        predicates: [RequestedPredicate],
        receivedAt: Date,
        biometric: BiometricRequirement? = nil) {

        self.id = id
        self.connectionId = connectionId
        self.connectionLabel = connectionLabel
        self.name = name
        self.attributeGroups = attributeGroups
        self.predicates = predicates
        self.receivedAt = receivedAt
        self.biometric = biometric
    }
}

/// A stored credential that can answer one group or predicate of a proof request.
public struct CredentialCandidate: Sendable, Equatable {
    public let credentialId: String
    public let credentialDefinitionId: String
    public let attributes: [String: String]

    public init(credentialId: String, credentialDefinitionId: String, attributes: [String: String]) {
        self.credentialId = credentialId
        self.credentialDefinitionId = credentialDefinitionId
        self.attributes = attributes
    }
}

/// Candidates per group key. An empty list means the wallet cannot answer that group, so the request cannot be satisfied.
public struct ProofRequestOptions: Sendable, Equatable {
    public let requestId: String
    public let attributeGroups: [String: [CredentialCandidate]]
    public let predicates: [String: [CredentialCandidate]]

    public init(requestId: String, attributeGroups: [String: [CredentialCandidate]], predicates: [String: [CredentialCandidate]]) {
        self.requestId = requestId
        self.attributeGroups = attributeGroups
        self.predicates = predicates
    }

    /// True when every group and predicate has at least one candidate.
    public var isSatisfiable: Bool {
        return attributeGroups.values.allSatisfy { !$0.isEmpty } && predicates.values.allSatisfy { !$0.isEmpty }
    }

    /// A selection using the first candidate everywhere, or `nil` when the request is not satisfiable.
    public func defaultSelection() -> ProofSelection? {
        guard isSatisfiable else {
            return nil
        }
        return ProofSelection(
            attributeGroups: attributeGroups.compactMapValues { $0.first?.credentialId },
            predicates: predicates.compactMapValues { $0.first?.credentialId })
    }
}

/// The credential chosen for each group key and predicate key of a proof request.
public struct ProofSelection: Sendable, Equatable {
    public var attributeGroups: [String: String]
    public var predicates: [String: String]

    public init(attributeGroups: [String: String], predicates: [String: String]) {
        self.attributeGroups = attributeGroups
        self.predicates = predicates
    }
}

/// What one ``OneTwoId/sync(timeout:)`` collected.
public struct SyncResult: Sendable, Equatable {
    public let offersReceived: Int
    public let proofRequestsReceived: Int
    public let credentialsStored: Int
    /// False when the timeout ended the sync before the mediator reported an empty queue.
    public let drained: Bool

    public init(offersReceived: Int, proofRequestsReceived: Int, credentialsStored: Int, drained: Bool) {
        self.offersReceived = offersReceived
        self.proofRequestsReceived = proofRequestsReceived
        self.credentialsStored = credentialsStored
        self.drained = drained
    }
}

/// Changes the host app may want to react to. Load details with the matching query function.
public enum WalletEvent: Sendable, Equatable {
    case connectionCompleted(connectionId: String)
    case offerReceived(offerId: String)
    case credentialStored(offerId: String, credentialId: String)
    case proofRequested(requestId: String)
    case proofSent(requestId: String)
    /// An exchange ended without success, e.g. the organisation sent a problem report.
    case exchangeFailed(exchangeId: String?, reason: String)
}

/// Receives ``WalletEvent``s for callers that do not read ``OneTwoId/events``.
public protocol WalletListener: AnyObject {
    /// Called on a background thread.
    func onEvent(_ event: WalletEvent)
}
