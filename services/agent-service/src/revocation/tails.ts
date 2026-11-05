/**
 * Tails files of our revocation registries (implement/32). anoncreds writes a new file into `<dir>/.incoming`; it is
 * then moved into `<dir>` under its hash, which the edge serves read-only as `${baseUrl}/<hash>`. That URL goes
 * into the registry definition on the ledger and can never change.
 *
 * The issuer only ever reads its own files: nothing is downloaded here, so a missing file is an error (restore it
 * from the backup), never a fetch from our own public URL.
 */
import { existsSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'

import type { AnonCredsRevocationRegistryDefinition, TailsFileService } from '@credo-ts/anoncreds'
import type { AgentContext } from '@credo-ts/core'

const TAILS_HASH = /^[1-9A-HJ-NP-Za-km-z]{32,64}$/

export class PlatformTailsFileService implements TailsFileService {
  private readonly dir: string
  private readonly baseUrl: string | undefined

  public constructor(options: { dir: string; baseUrl?: string }) {
    this.dir = options.dir
    this.baseUrl = options.baseUrl
  }

  /** Where anoncreds writes new tails files; not served. */
  public async getTailsBasePath(): Promise<string> {
    const incoming = join(this.dir, '.incoming')
    mkdirSync(incoming, { recursive: true })
    return incoming
  }

  public async uploadTailsFile(_agentContext: AgentContext, options: { revocationRegistryDefinition: AnonCredsRevocationRegistryDefinition }) {
    if (!this.baseUrl) throw new Error('TAILS_BASE_URL is not set: revocation registries cannot be published')
    const { tailsLocation, tailsHash } = options.revocationRegistryDefinition.value
    if (!TAILS_HASH.test(tailsHash)) throw new Error(`unexpected tails hash ${tailsHash}`)
    const target = join(this.dir, tailsHash)
    if (tailsLocation !== target) renameSync(tailsLocation, target)
    return { tailsFileUrl: `${this.baseUrl}/${tailsHash}` }
  }

  public async getTailsFile(_agentContext: AgentContext, options: { revocationRegistryDefinition: AnonCredsRevocationRegistryDefinition }) {
    const { tailsHash } = options.revocationRegistryDefinition.value
    if (!TAILS_HASH.test(tailsHash)) throw new Error(`unexpected tails hash ${tailsHash}`)
    const path = join(this.dir, tailsHash)
    if (!existsSync(path)) throw new Error(`tails file ${tailsHash} is missing from ${this.dir}; restore it from the backup`)
    return { tailsFilePath: path }
  }
}
