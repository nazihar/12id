/**
 * Fails when the server build imports a package the runtime image does not have. Run after `vite build`.
 *
 * The image installs production dependencies only (`npm ci --omit=dev`, Dockerfile) and the server bundle keeps
 * packages external, resolved from the app's own node_modules. A bare import that only a dev dependency happened to
 * satisfy at build time breaks the console at start. That shipped once: Better Auth's dev CLI (`auth`) hoisted an
 * adapter the bundle then imported by name (implement/33, R9). This installs the production dependencies into a
 * scratch directory and checks that every package dist/server imports is at the top of its node_modules.
 *
 *   node scripts/check-server-deps.ts
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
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

/** Package name → the first file that imports it. */
const imported = new Map<string, string>()
for (const file of files(serverDir)) {
  const source = readFileSync(file, 'utf8')
  for (const pattern of IMPORTS) {
    for (const match of source.matchAll(pattern)) {
      const specifier = match[1]!
      if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('#') || specifier.startsWith('node:') || isBuiltin(specifier)) continue
      if (PACKAGE_NAME.test(specifier) && !imported.has(packageOf(specifier))) imported.set(packageOf(specifier), relative(root, file))
    }
  }
}

const scratch = mkdtempSync(join(tmpdir(), 'console-prod-deps-'))
try {
  copyFileSync(join(root, 'package.json'), join(scratch, 'package.json'))
  copyFileSync(join(root, 'package-lock.json'), join(scratch, 'package-lock.json'))
  try {
    execFileSync('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: scratch, stdio: 'pipe', shell: process.platform === 'win32' })
  } catch (error) {
    const output = error as { stdout?: Buffer; stderr?: Buffer }
    console.error(`npm ci --omit=dev failed in ${scratch}:\n${output.stdout?.toString() ?? ''}${output.stderr?.toString() ?? ''}`)
    process.exit(1)
  }
  // The bundle resolves a bare import from /app/node_modules, so only a top-level copy counts; one nested under
  // another package (the case that broke 0.12.0-rc.1) does not.
  const missing = [...imported].filter(([name]) => !existsSync(join(scratch, 'node_modules', name, 'package.json')))
  if (missing.length > 0) {
    for (const [name, file] of missing) console.error(`missing from a production install: ${name} (imported by ${file})`)
    process.exit(1)
  }
  console.log(`every package the server bundle imports is in a production install (${imported.size} packages)`)
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
