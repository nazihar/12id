import Foundation
internal import AriesFramework

/// Framework records to SDK models. Kept free of `Agent` calls so unit tests can cover them.
enum Mappers {
    /// The platform's mandatory expiry attribute: the expiry date as `YYYYMMDD`, UTC.
    static let expiresOn = "expiresOn"

    /// The last second (UTC) of the `expiresOn` day: the credential is accepted through the end of that day. Nil when the
    /// attribute is missing or not a calendar date.
    static func expiresAt(_ attributes: [String: String]) -> Date? {
        guard let value = attributes[expiresOn]?.trimmingCharacters(in: .whitespaces),
              value.utf8.count == 8, value.utf8.allSatisfy({ (UInt8(ascii: "0")...UInt8(ascii: "9")).contains($0) }),
              let number = Int(value), number >= 10_000_000 else {
            return nil
        }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        let date = DateComponents(year: number / 10_000, month: number / 100 % 100, day: number % 100)
        guard date.isValidDate(in: calendar), let start = calendar.date(from: date) else {
            return nil
        }
        return start.addingTimeInterval(86_400 - 1)
    }

    /// Raw values of an AnonCreds credential: `{"values": {"name": {"raw": "…", "encoded": "…"}}}`.
    static func credentialValues(_ credentialJson: String) throws -> [String: String] {
        struct AnonCredential: Decodable {
            struct Value: Decodable {
                let raw: String?
            }

            let values: [String: Value]?
        }
        let credential = try JSONDecoder().decode(AnonCredential.self, from: Data(credentialJson.utf8))
        return (credential.values ?? [:]).mapValues { $0.raw ?? "" }
    }

    /// `cred_def_id` of an Indy credential offer attachment.
    static func credentialDefinitionId(fromOffer offerJson: String) -> String? {
        let offer = try? JSONSerialization.jsonObject(with: Data(offerJson.utf8)) as? [String: Any]
        return offer?["cred_def_id"] as? String
    }

    static func credential(_ record: CredentialRecord) throws -> Credential {
        let attributes = try credentialValues(record.credential)
        return Credential(
            id: record.credentialId,
            schemaName: record.schemaName,
            schemaVersion: record.schemaVersion,
            credentialDefinitionId: record.credentialDefinitionId,
            attributes: attributes,
            expiresAt: expiresAt(attributes),
            revocable: record.revocationRegistryId != nil)
    }

    static func connection(_ record: ConnectionRecord) -> Connection {
        return Connection(
            id: record.id,
            label: record.theirLabel,
            status: record.state == .Complete ? .connected : .pending,
            createdAt: record.createdAt)
    }

    static func proofRequest(
        id: String,
        connectionId: String,
        connectionLabel: String?,
        receivedAt: Date,
        request: AriesFramework.ProofRequest,
        biometric: BiometricRequirement? = nil) -> ProofRequest {

        return ProofRequest(
            id: id,
            connectionId: connectionId,
            connectionLabel: connectionLabel,
            name: request.name,
            attributeGroups: request.requestedAttributes.sorted { $0.key < $1.key }.map { key, info in
                RequestedAttributeGroup(key: key, attributeNames: info.names ?? [info.name].compactMap { $0 })
            },
            predicates: request.requestedPredicates.sorted { $0.key < $1.key }.map { key, info in
                RequestedPredicate(key: key, attributeName: info.name, comparison: info.predicateType.rawValue, value: info.predicateValue)
            },
            receivedAt: receivedAt,
            biometric: biometric)
    }

    static func proofRequestOptions(_ requestId: String, _ retrieved: RetrievedCredentials) -> ProofRequestOptions {
        return ProofRequestOptions(
            requestId: requestId,
            attributeGroups: retrieved.requestedAttributes.mapValues { candidates in
                candidates.filter { $0.revoked != true }.compactMap { candidate($0.credentialId, $0.credentialInfo) }
            },
            predicates: retrieved.requestedPredicates.mapValues { candidates in
                candidates.filter { $0.revoked != true }.compactMap { candidate($0.credentialId, $0.credentialInfo) }
            })
    }

    private static func candidate(_ credentialId: String, _ info: IndyCredentialInfo?) -> CredentialCandidate? {
        return info.map {
            CredentialCandidate(credentialId: credentialId, credentialDefinitionId: $0.credentialDefinitionId, attributes: $0.attributes)
        }
    }

    /// The framework's presentation input for `selection`; every group and predicate must be answered by one of its candidates.
    static func requestedCredentials(_ retrieved: RetrievedCredentials, _ selection: ProofSelection) throws -> RequestedCredentials {
        let unknown = Set(selection.attributeGroups.keys).subtracting(retrieved.requestedAttributes.keys)
            .union(Set(selection.predicates.keys).subtracting(retrieved.requestedPredicates.keys))
        if !unknown.isEmpty {
            throw OneTwoIdError.invalidSelection(detail: "keys not in the request: \(unknown.sorted())")
        }
        var requested = RequestedCredentials()
        for (key, candidates) in retrieved.requestedAttributes {
            guard let chosen = selection.attributeGroups[key] else {
                throw OneTwoIdError.invalidSelection(detail: "no credential chosen for group '\(key)'")
            }
            // Candidates are listed as revealed, which is what the groups of a request ask for.
            guard let candidate = candidates.first(where: { $0.credentialId == chosen && $0.revoked != true }) else {
                throw OneTwoIdError.invalidSelection(detail: "credential \(chosen) cannot answer group '\(key)'")
            }
            requested.requestedAttributes[key] = candidate
        }
        for (key, candidates) in retrieved.requestedPredicates {
            guard let chosen = selection.predicates[key] else {
                throw OneTwoIdError.invalidSelection(detail: "no credential chosen for predicate '\(key)'")
            }
            guard let candidate = candidates.first(where: { $0.credentialId == chosen && $0.revoked != true }) else {
                throw OneTwoIdError.invalidSelection(detail: "credential \(chosen) cannot answer predicate '\(key)'")
            }
            requested.requestedPredicates[key] = candidate
        }
        return requested
    }
}
