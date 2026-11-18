// `npm audit --omit=dev` for what ships (review L12), failing on high and critical advisories, except those listed
// in audit-allowlist.json with the reason they cannot reach us. Each entry has a review date: past it, the check
// fails again, so an exception is looked at instead of kept forever. Run from this package: `node audit-check.mjs` (the same script in services/ and console/).
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const allowlist = JSON.parse(readFileSync(new URL('./audit-allowlist.json', import.meta.url), 'utf8'))
const today = new Date().toISOString().slice(0, 10)

let raw
try {
  raw = execFileSync('npm', ['audit', '--omit=dev', '--json'], { encoding: 'utf8', shell: process.platform === 'win32' })
} catch (error) {
  // npm audit exits non-zero when it finds anything; the report is still on stdout.
  raw = error.stdout
}
const report = JSON.parse(raw)

const blocking = new Map()
for (const vulnerability of Object.values(report.vulnerabilities ?? {})) {
  for (const via of vulnerability.via) {
    if (typeof via !== 'object' || !['high', 'critical'].includes(via.severity)) continue
    const id = via.url.split('/').pop()
    const allowed = allowlist[id]
    if (allowed && allowed.reviewBy >= today) continue
    blocking.set(id, `${via.severity} ${via.name} ${via.range}: ${via.title}${allowed ? ` (allowlist entry expired ${allowed.reviewBy})` : ''}`)
  }
}

for (const [id, entry] of Object.entries(allowlist)) {
  const stillFound = Object.values(report.vulnerabilities ?? {}).some((v) => v.via.some((x) => typeof x === 'object' && x.url.endsWith(id)))
  if (!stillFound) console.log(`note: ${id} is no longer reported; remove it from audit-allowlist.json (${entry.package})`)
}

if (blocking.size > 0) {
  for (const [id, line] of blocking) console.error(`${id} ${line}`)
  process.exit(1)
}
console.log(`no blocking advisories (${Object.keys(allowlist).length} allowlisted)`)
