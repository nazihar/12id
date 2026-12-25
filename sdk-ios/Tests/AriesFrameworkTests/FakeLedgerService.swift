import Foundation
import Anoncreds
@testable import AriesFramework

/// What the test agents have "written to the ledger". Shared, like a real one.
final class FakeLedger {
    struct RegistryEntry {
        let timestamp: Int
        let accumulator: String
        let revoked: [Int]
    }

    static let shared = FakeLedger()

    private let lock = NSLock()
    private var schemas = [String: (json: String, seqNo: Int)]()
    private var credentialDefinitions = [String: String]()
    private var registryDefinitions = [String: String]()
    private var registryEntries = [String: [RegistryEntry]]()

    private func locked<T>(_ body: () throws -> T) rethrows -> T {
        lock.lock()
        defer { lock.unlock() }
        return try body()
    }

    func add(schema json: String, id: String) {
        locked { schemas[id] = (json, schemas.count + 1) }
    }

    func add(credentialDefinition json: String, id: String) {
        locked { credentialDefinitions[id] = json }
    }

    func add(registryDefinition json: String, id: String) {
        locked { registryDefinitions[id] = json }
    }

    func add(entry: RegistryEntry, registryId: String) {
        locked { registryEntries[registryId, default: []].append(entry) }
    }

    func schema(_ id: String) throws -> (String, Int) {
        return try locked { try found(schemas[id].map { ($0.json, $0.seqNo) }, id) }
    }

    func credentialDefinition(_ id: String) throws -> String {
        return try locked { try found(credentialDefinitions[id], id) }
    }

    func registryDefinition(_ id: String) throws -> String {
        return try locked { try found(registryDefinitions[id], id) }
    }

    func entry(registryId: String, at timestamp: Int) throws -> RegistryEntry {
        return try locked { try found(registryEntries[registryId]?.last { $0.timestamp <= timestamp }, registryId) }
    }

    private func found<T>(_ value: T?, _ id: String) throws -> T {
        guard let value = value else {
            throw AriesFrameworkError.frameworkError("Not on the test ledger: \(id)")
        }
        return value
    }
}

/// The ledger service of `IndyLedgerService` with memory in place of the Indy pool; the AnonCreds objects are real.
class FakeLedgerService: LedgerService {
    let agent: Agent
    /// Set to make reads fail as they do without a connection.
    var isOffline = false
    /// Set to make credential definitions unusable.
    var isGarbled = false
    private let ledger = FakeLedger.shared
    private let issuer = Issuer()

    init(agent: Agent) {
        self.agent = agent
    }

    func initialize() async throws {}
    func close() async throws {}

    private func assertOnline() throws {
        if isOffline {
            throw AriesFrameworkError.frameworkError("The test ledger is offline")
        }
    }

    func registerSchema(did: DidInfo, schemaTemplate: SchemaTemplate) async throws -> String {
        let schema = try issuer.createSchema(
            schemaName: schemaTemplate.name,
            schemaVersion: schemaTemplate.version,
            issuerId: did.did,
            attrNames: schemaTemplate.attributes)
        ledger.add(schema: schema.toJson(), id: schema.schemaId())
        return schema.schemaId()
    }

    func getSchema(schemaId: String) async throws -> (String, Int) {
        try assertOnline()
        return try ledger.schema(schemaId)
    }

    func registerCredentialDefinition(did: DidInfo, credentialDefinitionTemplate: CredentialDefinitionTemplate) async throws -> String {
        let schema = try Schema(json: credentialDefinitionTemplate.schema)
        let created = try issuer.createCredentialDefinition(
            schemaId: schema.schemaId(),
            schema: schema,
            tag: credentialDefinitionTemplate.tag,
            issuerId: did.did,
            supportRevocation: credentialDefinitionTemplate.supportRevocation)
        let id = "\(did.did):3:CL:\(credentialDefinitionTemplate.seqNo):\(credentialDefinitionTemplate.tag)"

        // Indy returns the schema's sequence number in place of its id.
        // swiftlint:disable:next force_cast
        var onLedger = try JSONSerialization.jsonObject(with: Data(created.credDef.toJson().utf8)) as! [String: Any]
        onLedger["schemaId"] = String(credentialDefinitionTemplate.seqNo)
        ledger.add(credentialDefinition: String(decoding: try JSONSerialization.data(withJSONObject: onLedger), as: UTF8.self), id: id)

        try await agent.credentialDefinitionRepository.save(CredentialDefinitionRecord(
            schemaId: schema.schemaId(),
            credDefId: id,
            credDef: created.credDef.toJson(),
            credDefPriv: created.credDefPriv.toJson(),
            keyCorrectnessProof: created.keyCorrectnessProof.toJson()))
        return id
    }

    func getCredentialDefinition(id: String) async throws -> String {
        try assertOnline()
        return isGarbled ? "{}" : try ledger.credentialDefinition(id)
    }

    func registerRevocationRegistryDefinition(did: DidInfo, revRegDefTemplate: RevocationRegistryDefinitionTemplate) async throws -> String {
        let definition = try await agent.credentialDefinitionRepository.getByCredDefId(revRegDefTemplate.credDefId)
        let credDef = try CredentialDefinition(json: definition.credDef)
        let created = try issuer.createRevocationRegistryDef(
            credDef: credDef,
            credDefId: revRegDefTemplate.credDefId,
            tag: revRegDefTemplate.tag,
            maxCredNum: UInt32(revRegDefTemplate.maxCredNum),
            tailsDirPath: revRegDefTemplate.tailsDirPath)
        let id = created.revRegDef.revRegId()
        let statusList = try issuer.createRevocationStatusList(
            credDef: credDef,
            revRegDefId: id,
            revRegDef: created.revRegDef,
            revRegPriv: created.revRegDefPriv,
            timestamp: UInt64(Date().timeIntervalSince1970),
            issuanceByDefault: true)
        ledger.add(registryDefinition: created.revRegDef.toJson(), id: id)
        try addEntry(registryId: id, statusList: statusList, revoked: [])

        try await agent.revocationRegistryRepository.save(RevocationRegistryRecord(
            credDefId: revRegDefTemplate.credDefId,
            revocRegId: id,
            revocRegDef: created.revRegDef.toJson(),
            revocRegPrivate: created.revRegDefPriv.toJson(),
            revocStatusList: statusList.toJson()))
        return id
    }

    private func addEntry(registryId: String, statusList: Anoncreds.RevocationStatusList, revoked: [Int]) throws {
        let list = try JSONDecoder().decode(AriesFramework.RevocationStatusList.self, from: Data(statusList.toJson().utf8))
        ledger.add(
            entry: FakeLedger.RegistryEntry(timestamp: Int(Date().timeIntervalSince1970), accumulator: list.currentAccumulator, revoked: revoked),
            registryId: registryId)
    }

    func getRevocationRegistryDefinition(id: String) async throws -> String {
        try assertOnline()
        return try ledger.registryDefinition(id)
    }

    func getRevocationRegistryDelta(id: String, to: Int, from: Int) async throws -> (String, Int) {
        try assertOnline()
        let entry = try ledger.entry(registryId: id, at: to)
        let delta = AriesFramework.RevocationRegistryDelta(prevAccum: nil, accum: entry.accumulator, issued: [], revoked: entry.revoked)
        return (delta.toJsonString(), entry.timestamp)
    }

    func getRevocationRegistry(id: String, timestamp: Int) async throws -> (String, Int) {
        try assertOnline()
        let entry = try ledger.entry(registryId: id, at: timestamp)
        let json = try JSONSerialization.data(withJSONObject: ["accum": entry.accumulator])
        return (String(decoding: json, as: UTF8.self), entry.timestamp)
    }

    func revokeCredential(did: DidInfo, credDefId: String, revocationIndex: Int) async throws {
        let definition = try await agent.credentialDefinitionRepository.getByCredDefId(credDefId)
        guard var registry = try await agent.revocationRegistryRepository.findByCredDefId(credDefId) else {
            throw AriesFrameworkError.frameworkError("No revocation registry for \(credDefId)")
        }
        let statusList = try issuer.updateRevocationStatusList(
            credDef: try CredentialDefinition(json: definition.credDef),
            timestamp: UInt64(Date().timeIntervalSince1970),
            issued: nil,
            revoked: [UInt32(revocationIndex)],
            revRegDef: try RevocationRegistryDefinition(json: registry.revocRegDef),
            revRegPriv: try RevocationRegistryDefinitionPrivate(json: registry.revocRegPrivate),
            currentList: try Anoncreds.RevocationStatusList(json: registry.revocStatusList))
        try addEntry(registryId: registry.revocRegId, statusList: statusList, revoked: [revocationIndex])
        registry.revocStatusList = statusList.toJson()
        try await agent.revocationRegistryRepository.update(registry)
    }
}
