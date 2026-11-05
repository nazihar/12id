// Which registry indexes can a credential use, and which can a status-list update revoke? (implement/33)
import { anoncreds } from './bindings.ts'
import { Credential, CredentialDefinition, CredentialOffer, CredentialRequest, CredentialRevocationConfig, LinkSecret, RevocationRegistryDefinition, RevocationStatusList, Schema } from '@hyperledger/anoncreds-shared'
void anoncreds
const dir = process.argv[2]!
const issuerId = 'mock:uri'
const schema = Schema.create({ name: 's', version: '1.0', issuerId, attributeNames: ['name'] })
const { credentialDefinition, credentialDefinitionPrivate, keyCorrectnessProof } = CredentialDefinition.create({ schemaId: 'mock:s', issuerId, schema, signatureType: 'CL', supportRevocation: true, tag: 't' })
const size = 10
const { revocationRegistryDefinition, revocationRegistryDefinitionPrivate } = RevocationRegistryDefinition.create({ credentialDefinitionId: 'mock:cd', credentialDefinition, issuerId, tag: 'r', revocationRegistryType: 'CL_ACCUM', maximumCredentialNumber: size, tailsDirectoryPath: dir })
const list = RevocationStatusList.create({ credentialDefinition, revocationRegistryDefinitionId: 'mock:rr', revocationRegistryDefinition, revocationRegistryDefinitionPrivate, issuerId, issuanceByDefault: true, timestamp: 1 })
console.log('status list length:', (list.toJson() as any).revocationList.length)
const linkSecret = LinkSecret.create()
for (const index of [0, 1, size - 1, size, size + 1]) {
  try {
    const offer = CredentialOffer.create({ schemaId: 'mock:s', credentialDefinitionId: 'mock:cd', keyCorrectnessProof })
    const { credentialRequest } = CredentialRequest.create({ entropy: 'e', credentialDefinition, linkSecret, linkSecretId: 'l', credentialOffer: offer })
    const credential = Credential.create({ credentialDefinition, credentialDefinitionPrivate, credentialOffer: offer, credentialRequest, attributeRawValues: { name: 'x' }, revocationRegistryId: 'mock:rr', revocationStatusList: list, revocationConfiguration: new CredentialRevocationConfig({ registryDefinition: revocationRegistryDefinition, registryDefinitionPrivate: revocationRegistryDefinitionPrivate, statusList: list, registryIndex: index }) })
    console.log(`issue at ${index}: ok, credential index ${credential.revocationRegistryIndex}`)
  } catch (e) { console.log(`issue at ${index}: refused (${(e as Error).message})`) }
}
for (const index of [0, 1, size - 1, size]) {
  try {
    const updated = list.update ? undefined : undefined
    void updated
    const next = RevocationStatusList.fromJson(list.toJson())
    next.update({ credentialDefinition, revocationRegistryDefinition, revocationRegistryDefinitionPrivate, revoked: [index], timestamp: 2 })
    const l = (next.toJson() as any).revocationList as number[]
    console.log(`revoke ${index}: ok, revoked positions ${l.map((v, i) => (v ? i : -1)).filter((i) => i >= 0)}`)
  } catch (e) { console.log(`revoke ${index}: refused (${(e as Error).message})`) }
}
