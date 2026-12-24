/**
 * What the platform wrote against what the customer's backend received (implement/54 S1 and S4), and what
 * the containers used. Reads only, over SSH: agent-service's outbox and platform-api's deliveries on the VM.
 *
 * The webhook event id is derived from the outbox row id (outboxEventId in platform-api's
 * webhooks/events.ts), so every row can be matched with exactly one event: nothing is estimated.
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { promisify } from 'node:util'

import { env, type ReceivedEvent, sleep } from '../smoke/platform-common.ts'
import { percentiles } from './wallets.ts'

const run = promisify(execFile)
const AGENT_POSTGRES = env('AGENT_POSTGRES_CONTAINER', 'agent-agent-postgres-1')

async function vm(command: string): Promise<string> {
  const key = env('VM_SSH_KEY', `${homedir()}/.ssh/12id_staging_ed25519`)
  const { stdout } = await run('ssh', ['-i', key, '-o', 'BatchMode=yes', '-n', env('VM_SSH', 'ubuntu@123.176.58.72'), command], { maxBuffer: 256 * 1024 * 1024 })
  return stdout
}

/** One read-only query, as JSON rows. The text must hold no single or double quote: it is quoted for two shells. */
async function select<T>(database: string, query: string): Promise<T[]> {
  if (/["'\\$`]/.test(query)) throw new Error('query needs quoting')
  const out = await vm(`docker exec -e PGOPTIONS='-c default_transaction_read_only=on' ${AGENT_POSTGRES} psql -U postgres -d ${database} -Atc "select row_to_json(q) from (${query}) q"`)
  return out.split('\n').filter(Boolean).map((line) => JSON.parse(line) as T)
}

/** Same derivation as platform-api's `outboxEventId`. */
export function outboxEventId(outboxRowId: number): string {
  const hash = createHash('sha1').update(`12id:outbox:${outboxRowId}`).digest()
  hash[6] = (hash[6]! & 0x0f) | 0x50
  hash[8] = (hash[8]! & 0x3f) | 0x80
  const hex = hash.subarray(0, 16).toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export const lastOutboxId = async () => (await select<{ id: number }>('agent_service', 'select coalesce(max(id), 0) as id from outbox'))[0]!.id

interface Row { id: number; tenant_id: string; record_type: string; record_id: string; state: string; previous_state: string | null; created: number }
interface Delivery { event_id: string; status: string; attempts: number; delivered: number | null }

/** Compares the outbox rows written after `afterId` for this tenant with the events the receiver got. */
export async function checkCompleteness(tenantId: string, afterId: number, events: ReceivedEvent[], waitMs = 90_000) {
  if (!/^[0-9a-f-]{36}$/.test(tenantId)) throw new Error('tenant id is not a uuid')
  const agentTenant = (await select<{ id: string; agent: string }>('platform_api', 'select id, agent_tenant_id as agent from tenants')).find((t) => t.id === tenantId)?.agent
  if (!agentTenant) throw new Error(`no tenant ${tenantId}`)
  const all = await select<Row>('agent_service', `select id, tenant_id, record_type, record_id, state, previous_state, extract(epoch from created_at) * 1000 as created from outbox where id > ${afterId} order by id`)
  // A credential's first revocation row only says that it is revocable: no event is sent for it.
  const rows = all.filter((r) => r.tenant_id === agentTenant && !(r.record_type === 'revocation' && r.previous_state === null))

  const deadline = Date.now() + waitMs
  const missingNow = () => {
    const got = new Set(events.map((e) => e.event.id))
    return rows.filter((r) => !got.has(outboxEventId(r.id)))
  }
  while (missingNow().length > 0 && Date.now() < deadline) await sleep(1_000)

  const deliveries = new Map((await select<Delivery>('platform_api', `select event_id, status, attempts, extract(epoch from delivered_at) * 1000 as delivered from webhook_deliveries where created_at > now() - make_interval(hours => 2)`)).map((d) => [d.event_id, d]))
  const waits: Record<string, number[]> = {}
  let retried = 0
  for (const r of rows) {
    const d = deliveries.get(outboxEventId(r.id))
    if (!d?.delivered) continue
    if (d.attempts > 1) {
      retried += 1
      continue
    }
    const key = `${r.record_type} ${r.state}`
    ;(waits[key] ??= []).push(Math.round(d.delivered - r.created))
  }

  // How often a record's events reached the receiver in another order than they were written.
  const order = new Map(rows.map((r) => [outboxEventId(r.id), r]))
  const newest = new Map<string, number>()
  let outOfOrder = 0
  for (const e of events) {
    const r = order.get(e.event.id)
    if (!r) continue
    if (r.id < (newest.get(r.record_id) ?? 0)) outOfOrder += 1
    else newest.set(r.record_id, r.id)
  }
  const counts = new Map<string, number>()
  for (const e of events) counts.set(e.event.id, (counts.get(e.event.id) ?? 0) + 1)
  // New exchanges whose first event lacks what the platform's own record adds (plan 54, risk B).
  const incomplete = events.filter((e) => {
    const r = order.get(e.event.id)
    if (!r) return false
    if (r.record_type === 'proof' && r.state === 'request-sent') return e.event.data.templateId == null
    return r.record_type === 'credential' && r.state === 'offer-sent' && e.event.data.credentialDefinitionId == null
  }).length

  return {
    rowsWritten: rows.length,
    missing: missingNow().map((r) => ({ id: r.id, type: r.record_type, state: r.state, delivery: deliveries.get(outboxEventId(r.id))?.status ?? 'none' })),
    receivedTwice: [...counts.values()].filter((n) => n > 1).length,
    badSignatures: events.filter((e) => !e.signatureValid).length,
    outOfOrder,
    incomplete,
    retried,
    writtenToDeliveredMs: Object.fromEntries(Object.entries(waits).sort().map(([key, samples]) => [key, percentiles(samples)])),
  }
}

export interface Usage { at: number; containers: Record<string, { cpuUs: number; memoryBytes: number }> }

/** CPU time and memory of every container, from the kernel's counters. */
export async function usage(): Promise<Usage> {
  const out = await vm(
    'date +%s%3N; docker ps --no-trunc --format "{{.ID}} {{.Names}}" | while read -r id name; do d=/sys/fs/cgroup/system.slice/docker-$id.scope; echo "$name $(sed -n "s/^usage_usec //p" $d/cpu.stat) $(cat $d/memory.current)"; done'
  )
  const [at, ...lines] = out.trim().split('\n')
  const containers: Usage['containers'] = {}
  for (const line of lines) {
    const [name, cpu, memory] = line.split(' ')
    containers[name!] = { cpuUs: Number(cpu), memoryBytes: Number(memory) }
  }
  return { at: Number(at), containers }
}

/** Average cores between two readings, and the memory at the second one. */
export function usedBetween(a: Usage, b: Usage) {
  return Object.fromEntries(
    Object.entries(b.containers)
      .filter(([name]) => a.containers[name])
      .map(([name, now]) => [name, { cores: +((now.cpuUs - a.containers[name]!.cpuUs) / 1000 / (b.at - a.at)).toFixed(3), memoryMiB: Math.round(now.memoryBytes / 1048576) }])
      .sort(([, x], [, y]) => (y as { cores: number }).cores - (x as { cores: number }).cores)
  ) as Record<string, { cores: number; memoryMiB: number }>
}
