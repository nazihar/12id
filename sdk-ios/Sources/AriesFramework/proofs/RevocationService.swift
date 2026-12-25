
import Foundation
import Anoncreds
import CollectionConcurrencyKit

enum RequestReferentType: String {
    case Attribute = "attribute"
    case Predicate = "predicate"
    case SelfAttestedAttribute = "self-attested-attribute"
}

struct ReferentCredential {
    let referent: String
    let credentialInfo: IndyCredentialInfo
    let type: RequestReferentType
}

public class RevocationService {
    let agent: Agent
    let logger = AgentLogger(category: "RevocationService")
    /// 12id fork change (I22): a card's state for one moment is computed once.
    private let states = SharedReads<StateKey, CredentialRevocationState>(maxKept: 32)

    private struct StateKey: Hashable {
        let registryId: String
        let index: UInt32
        let timestamp: Int
    }

    init(agent: Agent) {
        self.agent = agent
    }

    public func getRevocationRegistries(proof: PartialProof) async throws -> String {
        var revocationRegistries = [String: [String: Any]]()
        let lock = NSLock() // 12id fork change (I11)

        try await proof.identifiers.concurrentForEach { [self] (identifier) in
            if let revocationRegistryId = identifier.revocationRegistryId,
               let timestamp = identifier.timestamp {
                let (revocationRegistryJson, _) = try await agent.ledgerService.getRevocationRegistry(id: revocationRegistryId, timestamp: timestamp)
                // swiftlint:disable:next force_cast
                let revocationRegistry = try JSONSerialization.jsonObject(with: revocationRegistryJson.data(using: .utf8)!, options: []) as! [String: Any]
                lock.withLock {
                    revocationRegistries[revocationRegistryId, default: [:]][String(timestamp)] = revocationRegistry
                }
            }
        }

        let revocationStatesJson = try JSONSerialization.data(withJSONObject: revocationRegistries, options: [])
        return String(data: revocationStatesJson, encoding: .utf8)!
    }

    public func getRevocationStatusLists(proof: PartialProof, revocationRegistryDefinitions: [String: RevocationRegistryDefinition]) async throws -> [Anoncreds.RevocationStatusList] {
        var revocationStatusLists = [Anoncreds.RevocationStatusList]()
        let lock = NSLock() // 12id fork change (I11)
        try await proof.identifiers.concurrentForEach { [self] (identifier) in
            if let revocationRegistryId = identifier.revocationRegistryId,
               let timestamp = identifier.timestamp {
                guard let revocationRegistryDefinition = revocationRegistryDefinitions[revocationRegistryId] else {
                    throw AriesFrameworkError.frameworkError("Revocation registry definition not found for id: \(revocationRegistryId)")
                }
                let (revocationRegistryJson, _) = try await agent.ledgerService.getRevocationRegistry(id: revocationRegistryId, timestamp: timestamp)
                let revocationRegistry = try JSONDecoder().decode(RevocationRegistryDelta.self, from: revocationRegistryJson.data(using: .utf8)!)
                let revocationStatusList = RevocationStatusList(
                    issuerId: revocationRegistryDefinition.issuerId(),
                    currentAccumulator: revocationRegistry.accum,
                    revRegDefId: revocationRegistryId,
                    revocationList: [],
                    timestamp: timestamp)
                let statusList = try Anoncreds.RevocationStatusList(json: revocationStatusList.toString())
                lock.withLock {
                    revocationStatusLists.append(statusList)
                }
            }
        }
        return revocationStatusLists
    }

    public func getRevocationStatus(
        credentialRevocationId: String,
        revocationRegistryId: String,
        revocationInterval: RevocationInterval,
        fresh: Bool = false) async throws -> (revoked: Bool, deltaTimestamp: Int) {

        try assertRevocationInterval(revocationInterval)
        let (revocationRegistryDeltaJson, deltaTimestamp) = try await agent.ledgerAnswers.getRevocationRegistryDelta(id: revocationRegistryId, to: revocationInterval.to!, fresh: fresh)
        let revocationRegistryDelta = try JSONDecoder().decode(RevocationRegistryDelta.self, from: revocationRegistryDeltaJson.data(using: .utf8)!)
        guard let credentialRevocationId = Int(credentialRevocationId) else {
            throw AriesFrameworkError.frameworkError("credentialRevocationId conversion to Int failed.")
        }
        let revoked = revocationRegistryDelta.revoked?.contains(credentialRevocationId) ?? false
        return (revoked, deltaTimestamp)
    }

    public func createRevocationState(credential: Credential, timestamp: Int) async throws -> CredentialRevocationState {
        guard let credentialRevocationId = credential.revRegIndex(),
              let revocationRegistryId = credential.revRegId() else {
            throw AriesFrameworkError.frameworkError("Credential does not have revocation information.")
        }

        let key = StateKey(registryId: revocationRegistryId, index: UInt32(credentialRevocationId), timestamp: timestamp)
        return try await states.get(key) { [self] in try await computeRevocationState(key) }
    }

    /// 12id fork change (I22): the next proof computes its states again.
    func forgetStates() {
        states.forget()
    }

    private func computeRevocationState(_ key: StateKey) async throws -> CredentialRevocationState {
        let revocationRegistryDefinition = try RevocationRegistryDefinition(json: try await agent.ledgerAnswers.getRevocationRegistryDefinition(id: key.registryId))
        let (revocationRegistryDelta, deltaTimestamp) = try await agent.ledgerAnswers.getRevocationRegistryDelta(id: key.registryId, to: key.timestamp)
        let tailsFile = try await downloadTails(revocationRegistryDefinition: revocationRegistryDefinition)

        let revocationState = try Prover().createRevocationState(
            revRegDef: revocationRegistryDefinition,
            revRegDelta: Anoncreds.RevocationRegistryDelta(json: revocationRegistryDelta),
            timestamp: UInt64(deltaTimestamp),
            revRegIdx: key.index,
            tailsPath: tailsFile.path)
        return revocationState
    }

    public func createRevocationStates(proofRequestJson: String, requestedCredentials: RequestedCredentials) async throws -> String {
        var revocationStates = [String: [String: Any]]()
        let lock = NSLock() // 12id fork change (I11)
        var referentCredentials = [ReferentCredential]()

        for (k, v) in requestedCredentials.requestedAttributes {
            referentCredentials.append(ReferentCredential(referent: k, credentialInfo: v.credentialInfo!, type: .Attribute))
        }
        for (k, v) in requestedCredentials.requestedPredicates {
            referentCredentials.append(ReferentCredential(referent: k, credentialInfo: v.credentialInfo!, type: .Predicate))
        }

        let proofRequest = try JSONDecoder().decode(ProofRequest.self, from: proofRequestJson.data(using: .utf8)!)
        try await referentCredentials.concurrentForEach { [self] (credential) in
            let referentRevocationInterval = credential.type == .Attribute
                ? proofRequest.requestedAttributes[credential.referent]?.nonRevoked
                : proofRequest.requestedPredicates[credential.referent]?.nonRevoked
            if let requestRevocationInterval = referentRevocationInterval ?? proofRequest.nonRevoked,
               let credentialRevocationId = credential.credentialInfo.credentialRevocationId,
               let revocationRegistryId = credential.credentialInfo.revocationRegistryId {

                try assertRevocationInterval(requestRevocationInterval)

                let revocationRegistryDefinition = try RevocationRegistryDefinition(json: try await agent.ledgerAnswers.getRevocationRegistryDefinition(id: revocationRegistryId))
                let (revocationRegistryDelta, deltaTimestamp) = try await agent.ledgerAnswers.getRevocationRegistryDelta(id: revocationRegistryId, to: requestRevocationInterval.to!)
                let tailsFile = try await downloadTails(revocationRegistryDefinition: revocationRegistryDefinition)

                let revocationState = try Prover().createRevocationState(
                    revRegDef: revocationRegistryDefinition,
                    revRegDelta: Anoncreds.RevocationRegistryDelta(json: revocationRegistryDelta),
                    timestamp: UInt64(deltaTimestamp),
                    revRegIdx: UInt32(credentialRevocationId)!,
                    tailsPath: tailsFile.path)
                // swiftlint:disable:next force_cast
                let revocationStateObj = try JSONSerialization.jsonObject(with: revocationState.toJson().data(using: .utf8)!, options: []) as! [String: Any]

                lock.withLock {
                    revocationStates[revocationRegistryId, default: [:]][String(deltaTimestamp)] = revocationStateObj
                }
            }
        }

        let revocationStatesJson = try JSONSerialization.data(withJSONObject: revocationStates, options: [])
        return String(data: revocationStatesJson, encoding: .utf8)!
    }

    func assertRevocationInterval(_ requestRevocationInterval: RevocationInterval) throws {
        if requestRevocationInterval.to == nil {
            throw AriesFrameworkError.frameworkError("Presentation requests proof of non-revocation with no 'to' value specified")
        }

        if requestRevocationInterval.from != nil && requestRevocationInterval.to != requestRevocationInterval.from {
            throw AriesFrameworkError.frameworkError("Presentation requests proof of non-revocation with an interval from: '\(requestRevocationInterval.from!)' that does not match the interval to: '\(requestRevocationInterval.to!)', as specified in Aries RFC 0441")
        }
    }

    /// 12id fork change (I6): the tails file, checked against the registry's hash and kept outside `Documents`.
    func downloadTails(revocationRegistryDefinition: RevocationRegistryDefinition) async throws -> URL {
        let tailsHash = revocationRegistryDefinition.tailsHash()
        return try await TailsFile.fetch(
            client: agent.httpClient,
            location: revocationRegistryDefinition.tailsLocation(),
            tailsHash: tailsHash,
            target: agent.agentConfig.resolvedStorageDirectory.appendingPathComponent("tails").appendingPathComponent(tailsHash))
    }
}
