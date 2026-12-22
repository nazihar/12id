import Foundation
import Anoncreds

public struct AnoncredsService {
    let agent: Agent
    let logger = AgentLogger(category: "AnoncredsService")
    let secretCategory = "link-secret-category"

    init(agent: Agent) {
        self.agent = agent
    }

    public func createLinkSecret() async throws -> String {
        let linkSecretId = UUID().uuidString
        let linkSecret = try Anoncreds.createLinkSecret()
        try await agent.wallet.openSession().update(operation: .insert, category: secretCategory, name: linkSecretId, value: linkSecret.data(using: .utf8)!, tags: nil, expiryMs: nil)

        return linkSecretId
    }

    public func getLinkSecret(id: String) async throws -> String {
        guard let linkSecret = try await agent.wallet.openSession().fetch(category: secretCategory, name: id, forUpdate: false) else {
            throw AriesFrameworkError.recordNotFoundError("Link secret not found for id \(id)")
        }
        return String(data: linkSecret.value(), encoding: .utf8)!
    }

    func getCredentialsForProofRequest(_ proofRequest: ProofRequest, referent: String) async throws -> [IndyCredentialInfo] {
        guard let requestedAttribute = proofRequest.requestedAttributes[referent] ?? proofRequest.requestedPredicates[referent]?.asProofAttributeInfo() else {
            throw AriesFrameworkError.frameworkError("Referent not found in proof request")
        }

        if requestedAttribute.names == nil && requestedAttribute.name == nil {
            throw AriesFrameworkError.frameworkError("Proof request attribute must have either name or names")
        }
        if requestedAttribute.names != nil && requestedAttribute.name != nil {
            throw AriesFrameworkError.frameworkError("Proof request attribute cannot have both name and names")
        }
        let attributes = requestedAttribute.names ?? [requestedAttribute.name!]
        let query = try AnoncredsService.credentialQuery(attributes: attributes, restrictions: requestedAttribute.restrictions ?? [])
        let credentials = await agent.credentialRepository.findByQuery(query)
        return credentials.map { credentialRecord -> IndyCredentialInfo in
            return IndyCredentialInfo(
                referent: credentialRecord.credentialId,
                attributes: [:], // We don't use attrs.
                schemaId: credentialRecord.schemaId,
                credentialDefinitionId: credentialRecord.credentialDefinitionId,
                revocationRegistryId: credentialRecord.revocationRegistryId,
                credentialRevocationId: credentialRecord.credentialRevocationId
            )}

    }

    /**
     12id fork change (I5): the wallet query for credentials that hold every attribute and meet at least one restriction.
     Upstream wrote all restrictions into one tag map, so each overwrote the one before and only the last counted.
    */
    static func credentialQuery(attributes: [String], restrictions: [AttributeFilter]) throws -> String {
        var query: [String: Any] = [:]
        for attribute in attributes {
            query["attr::\(attribute)::marker"] = "1"
        }

        let clauses = restrictions.map { tags(for: $0) }
        // An empty restriction allows any credential.
        if !clauses.isEmpty && !clauses.contains(where: { $0.isEmpty }) {
            if clauses.count == 1 {
                query.merge(clauses[0]) { (_, new) in new }
            } else {
                query["$or"] = clauses
            }
        }
        let data = try JSONSerialization.data(withJSONObject: query, options: [.sortedKeys])
        return String(decoding: data, as: UTF8.self)
    }

    private static func tags(for restriction: AttributeFilter) -> Tags {
        var tags = Tags()
        tags["schemaId"] = restriction.schemaId
        tags["schemaName"] = restriction.schemaName
        tags["schemaVersion"] = restriction.schemaVersion
        tags["schemaIssuerId"] = restriction.schemaIssuerDid
        tags["issuerId"] = restriction.issuerDid
        tags["credentialDefinitionId"] = restriction.credentialDefinitionId
        return tags
    }
}
