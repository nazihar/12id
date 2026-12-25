import Foundation

/**
 12id fork change (I22): the answers of the agent's ledger service, each asked for once.

 A published schema, credential definition or registry definition does not change, so it is kept while the app runs. What a
 registry said about revocation is kept for the moment it was asked about: a proof request names that moment
 (`non_revoked.to`), and the verifier checks the proof against the same one, whenever it arrives.
*/
class LedgerAnswers {
    private struct Period: Hashable {
        let registryId: String
        let to: Int
    }

    private static let maxKept = 64

    let agent: Agent
    private let schemas = SharedReads<String, (String, Int)>(maxKept: LedgerAnswers.maxKept)
    /// Of credentials and of revocation registries; their ids differ in form.
    private let definitions = SharedReads<String, String>(maxKept: LedgerAnswers.maxKept)
    private let deltas = SharedReads<Period, (String, Int)>(maxKept: LedgerAnswers.maxKept)

    init(agent: Agent) {
        self.agent = agent
    }

    func getSchema(schemaId: String) async throws -> (String, Int) {
        return try await schemas.get(schemaId) { [agent] in try await agent.ledgerService.getSchema(schemaId: schemaId) }
    }

    func getCredentialDefinition(id: String) async throws -> String {
        return try await definitions.get(id) { [agent] in try await agent.ledgerService.getCredentialDefinition(id: id) }
    }

    func getRevocationRegistryDefinition(id: String) async throws -> String {
        return try await definitions.get(id) { [agent] in try await agent.ledgerService.getRevocationRegistryDefinition(id: id) }
    }

    /// The delta from the beginning, and the time of its last entry. `fresh` always reads, for the status now.
    func getRevocationRegistryDelta(id: String, to: Int, fresh: Bool = false) async throws -> (String, Int) {
        if fresh {
            return try await agent.ledgerService.getRevocationRegistryDelta(id: id, to: to, from: 0)
        }
        return try await deltas.get(Period(registryId: id, to: to)) { [agent, deltas] in
            let answer = try await agent.ledgerService.getRevocationRegistryDelta(id: id, to: to, from: 0)
            // The proof is built for the time of the last entry, and up to there the registry says the same.
            deltas.put(Period(registryId: id, to: answer.1), answer)
            return answer
        }
    }

    /// The next question for anything reads the ledger again.
    func forget() {
        schemas.forget()
        definitions.forget()
        deltas.forget()
    }
}
