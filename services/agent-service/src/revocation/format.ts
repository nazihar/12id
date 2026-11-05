/**
 * Revocable credentials over the legacy `indy` format (implement/32 gap 1, 33 R0).
 *
 * Credo 0.7's `LegacyIndyDidCommCredentialFormatService.acceptRequest` never hands a registry to `createCredential`,
 * so it only issues non-revocable credentials. This subclass asks the allocator for a slot when the cred def is
 * revocable, then runs Credo's own `acceptRequest` with the registry input in an async context; the wrapped issuer
 * service adds it to `createCredential`. Credo's attribute encoding (not exported) is reused and the wire format is
 * unchanged: the credential just carries `rev_reg_id` and a witness.
 */
import { AsyncLocalStorage } from 'node:async_hooks'

import {
  AnonCredsCredentialMetadataKey,
  AnonCredsIssuerServiceSymbol,
  type AnonCredsRevocationStatusList,
  type CreateCredentialOptions,
  LegacyIndyDidCommCredentialFormatService,
  dateToTimestamp,
  fetchRevocationStatusList,
} from '@credo-ts/anoncreds'
import type { AgentContext, DependencyManager } from '@credo-ts/core'

/** Where a credential sits in a registry: the unqualified registry id (the legacy wire form) and its index. */
export interface RevocationSlot {
  revocationRegistryId: string
  index: number
}

/**
 * Returns the slot for this exchange (the same one when asked again), or null when the cred def is not revocable.
 * Throws when a revocable cred def has no registry with room: issuing it without one would make it unrevocable.
 */
export type AllocateSlot = (input: { tenantId: string; credentialDefinitionId: string; credentialExchangeId: string }) => Promise<RevocationSlot | null>

interface RevocationInput {
  revocationRegistryDefinitionId: string
  revocationRegistryIndex: number
  revocationStatusList: AnonCredsRevocationStatusList
}

const revocationInput = new AsyncLocalStorage<RevocationInput>()

const TENANT_CONTEXT_PREFIX = 'tenant-'

type AcceptRequestOptions = Parameters<LegacyIndyDidCommCredentialFormatService['acceptRequest']>[1]

export class RevocableLegacyIndyCredentialFormatService extends LegacyIndyDidCommCredentialFormatService {
  private readonly allocate: AllocateSlot | undefined

  /** Without an allocator (provisioning, dev scripts) a revocable cred def is refused at issue time. */
  public constructor(allocate?: AllocateSlot) {
    super()
    this.allocate = allocate
  }

  public override async acceptRequest(agentContext: AgentContext, options: AcceptRequestOptions) {
    const request = options.requestAttachment.getDataAsJson<{ cred_def_id: string }>()
    const context = agentContext.contextCorrelationId
    const tenantId = context.startsWith(TENANT_CONTEXT_PREFIX) ? context.slice(TENANT_CONTEXT_PREFIX.length) : null
    if (!tenantId) return super.acceptRequest(agentContext, options)
    if (!this.allocate) throw new Error('revocation is not wired into this agent; cannot issue')

    const slot = await this.allocate({ tenantId, credentialDefinitionId: request.cred_def_id, credentialExchangeId: options.credentialExchangeRecord.id })
    if (!slot) return super.acceptRequest(agentContext, options)

    const { revocationStatusList } = await fetchRevocationStatusList(agentContext, slot.revocationRegistryId, dateToTimestamp(new Date()))
    const result = await revocationInput.run(
      { revocationRegistryDefinitionId: slot.revocationRegistryId, revocationRegistryIndex: slot.index, revocationStatusList },
      () => super.acceptRequest(agentContext, options)
    )
    const credential = result.attachment.getDataAsJson<{ rev_reg_id?: string | null }>()
    if (credential.rev_reg_id !== slot.revocationRegistryId) {
      throw new Error(`issued credential is not in registry ${slot.revocationRegistryId}; is the issuer service wrapped?`)
    }
    options.credentialExchangeRecord.metadata.add(AnonCredsCredentialMetadataKey, {
      revocationRegistryId: slot.revocationRegistryId,
      credentialRevocationId: String(slot.index),
    })
    options.credentialExchangeRecord.setTags({ anonCredsRevocationRegistryId: slot.revocationRegistryId, anonCredsCredentialRevocationId: String(slot.index) })
    return result
  }
}

/**
 * Wraps the root agent's issuer service (a singleton shared with every tenant agent, 33 R0) so `createCredential`
 * takes the registry input of the current async context. Call once, after the agent is built.
 */
export function wrapIssuerService(dependencyManager: DependencyManager) {
  const issuer = dependencyManager.resolve<{ createCredential(ctx: AgentContext, options: CreateCredentialOptions): Promise<unknown> }>(AnonCredsIssuerServiceSymbol)
  const original = issuer.createCredential.bind(issuer)
  issuer.createCredential = (ctx, options) => {
    const input = revocationInput.getStore()
    return original(ctx, input ? { ...options, ...input } : options)
  }
}
