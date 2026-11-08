/**
 * Fails when the server build imports a package the runtime image does not have. Run after `vite build`.
 *
 * The image installs production dependencies only (`npm ci --omit=dev`, Dockerfile) and the server bundle keeps
 * packages external, so a bare import that only a dev dependency happened to satisfy at build time breaks the
 * console at start. That shipped once: Better Auth's dev CLI (`auth`) hoisted an adapter the bundle then imported
 * by name (implement/33, R9). This installs the production dependencies into a scratch directory and resolves
 * every bare import of dist/server from there.
 *
 *   node scripts/check-server-deps.ts
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { createRequire, isBuiltin } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const serverDir = join(root, 'dist', 'server')

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? files(path) : /\.(m?js)$/.test(name) ? [path] : []
  })
}

// Static `import … from "x"` / `export … from "x"`, side-effect `import "x"`, and `import("x")`.
const IMPORTS = [
  /(?:^|[;\n}])\s*(?:import|export)\s[^'";]*?\bfrom\s*["']([^"']+)["']/g,
  /(?:^|[;\n}])\s*import\s*["']([^"']+)["']/g,
  /\bimport\(\s*["']([^"']+)["']\s*\)/g,
]
const PACKAGE_NAME = /^(@[a-z0-9._-]+\/)?[a-z0-9._-]+(\/[^\s]*)?$/i
const packageOf = (specifier: string) => (specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]!)

const specifiers = new Set<string>()
for (const file of files(serverDir)) {
  const source = readFileSync(file, 'utf8')
  for (const pattern of IMPORTS) {
    for (const match of source.matchAll(pattern)) {
      const specifier = match[1]!
      if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('#') || specifier.startsWith('node:') || isBuiltin(specifier)) continue
      if (PACKAGE_NAME.test(specifier)) specifiers.add(specifier)
    }
  }
}

const scratch = mkdtempSync(join(tmpdir(), 'console-prod-deps-'))
try {
  copyFileSync(join(root, 'package.json'), join(scratch, 'package.json'))
  copyFileSync(join(root, 'package-lock.json'), join(scratch, 'package-lock.json'))
  execFileSync('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: scratch, stdio: 'ignore', shell: process.platform === 'win32' })
  const requireFromApp = createRequire(join(scratch, 'index.js'))
  const missing = [...specifiers].filter((specifier) => {
    try {
      requireFromApp.resolve(join(packageOf(specifier), 'package.json'))
      return false
    } catch {
      return true
    }
  })
  if (missing.length > 0) {
    console.error(`dist/server imports packages a production install does not have: ${missing.map(packageOf).join(', ')}`)
    process.exit(1)
  }
  console.log(`server imports resolve from a production install (${specifiers.size} specifiers)`)
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
