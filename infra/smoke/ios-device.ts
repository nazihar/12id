/**
 * How smoke:sdk-ios reaches the sample app: in a Simulator, whose files are on this Mac, or on an iPhone connected to it.
 * The iPhone must be paired, in Developer Mode, unlocked, and set never to lock itself during the run.
 */
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'

export interface IosDevice {
  /** Installs the app without the data of an earlier one. */
  freshInstall(): Promise<void>
  launch(): Promise<unknown>
  terminate(): Promise<unknown>
  /** Another app in front puts ours in the background; iOS suspends it some seconds later. */
  toBackground(): Promise<unknown>
  /** Posts a Darwin notification. */
  notify(name: string): Promise<unknown>
  /** Files in the app's `Documents/smoke`. `read` answers undefined when there is no such file. */
  read(name: string): Promise<string | undefined>
  write(name: string, content: string): Promise<void>
}

const SETTINGS = 'com.apple.Preferences'
// Asynchronous on purpose: the smoke's process also serves the webhook receiver and the stand-in customer backend.
const execFileAsync = promisify(execFile)
const xcrun = async (...args: string[]) => (await execFileAsync('xcrun', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })).stdout.trim()

export function simulator(device: string, app: string, appPath: string): IosDevice {
  const simctl = (...args: string[]) => xcrun('simctl', ...args)
  let folder = ''
  return {
    async freshInstall() {
      await simctl('uninstall', device, app).catch(() => undefined)
      await simctl('install', device, appPath)
      folder = `${await simctl('get_app_container', device, app, 'data')}/Documents/smoke`
      mkdirSync(folder, { recursive: true })
    },
    launch: () => simctl('launch', device, app),
    terminate: () => simctl('terminate', device, app).catch(() => undefined),
    toBackground: () => simctl('launch', device, SETTINGS),
    notify: (name) => simctl('spawn', device, 'notifyutil', '-p', name),
    async read(name) {
      return existsSync(`${folder}/${name}`) ? readFileSync(`${folder}/${name}`, 'utf8') : undefined
    },
    async write(name, content) {
      writeFileSync(`${folder}/${name}.tmp`, content)
      renameSync(`${folder}/${name}.tmp`, `${folder}/${name}`)
    },
  }
}

export function iPhone(device: string, app: string, appPath: string): IosDevice {
  const scratch = mkdtempSync(`${tmpdir()}/sdk-ios-smoke-`)
  process.on('exit', () => rmSync(scratch, { recursive: true, force: true }))
  let files = 0
  /** Runs devicectl and returns the `result` of its JSON answer; what it prints is meant for people. */
  const devicectl = async (...args: string[]) => {
    const answer = `${scratch}/${++files}.json`
    try {
      // The options come before the app's id: `process launch` hands everything after it to the app.
      const options = ['--device', device, '--timeout', '60', '--json-output', answer]
      await xcrun('devicectl', 'device', ...args.slice(0, 2), ...options, ...args.slice(2))
      return (JSON.parse(readFileSync(answer, 'utf8')) as { result?: Record<string, unknown> }).result ?? {}
    } finally {
      rmSync(answer, { force: true })
    }
  }
  const container = ['--domain-type', 'appDataContainer', '--domain-identifier', app]
  const start = async (id: string, ...options: string[]) => (await devicectl('process', 'launch', ...options, id)).process as { processIdentifier: number }
  let pid: number | undefined
  let fresh = false
  return {
    async freshInstall() {
      // Not uninstalled: with the last app of a free Apple ID, iOS also forgets that the user trusted its developer. The app
      // deletes its data at the next start instead (DebugCommands.swift).
      await devicectl('install', 'app', appPath)
      fresh = true
    },
    async launch() {
      const options = fresh ? ['--terminate-existing', '--environment-variables', JSON.stringify({ SMOKE_FRESH_INSTALL: '1' })] : []
      pid = (await start(app, ...options)).processIdentifier
      fresh = false
    },
    async terminate() {
      if (pid !== undefined) await devicectl('process', 'terminate', '--pid', String(pid)).catch(() => undefined)
    },
    toBackground: () => start(SETTINGS),
    notify: (name) => devicectl('notification', 'post', '--name', name),
    async read(name) {
      const copy = `${scratch}/${++files}`
      try {
        await devicectl('copy', 'from', ...container, '--source', `Documents/smoke/${name}`, '--destination', copy)
        return readFileSync(copy, 'utf8')
      } catch {
        return undefined
      } finally {
        rmSync(copy, { force: true })
      }
    },
    async write(name, content) {
      const copy = `${scratch}/${++files}`
      writeFileSync(copy, content)
      try {
        const send = () => devicectl('copy', 'to', ...container, '--source', copy, '--destination', `Documents/smoke/${name}`)
        // The app makes the folder when it first starts, which can be a moment after the launch command returns.
        await send().catch(() => new Promise((resolve) => setTimeout(resolve, 3_000)).then(send))
      } finally {
        rmSync(copy, { force: true })
      }
    },
  }
}
