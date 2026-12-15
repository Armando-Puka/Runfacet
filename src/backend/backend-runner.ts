import { fork, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { openWorkspaceFile } from '../main/repository.js'
import type { Diagram } from '../shared/map-types.js'
import type { BackendEvent, Launch, ProbeManifest } from './backend-protocol.js'

type Repo = { kind: string; root: string }

export async function backendManifest(repo: Repo, graph: Diagram, entry: string): Promise<Launch> {
  if (repo.kind !== 'local' || graph?.project?.functionScan !== 'ready') {
    throw new Error('Open a trusted local workspace and wait for function indexing.')
  }
  const files = new Map<string, ProbeManifest>()
  for (const node of graph.nodes) {
    const path = node.source?.path
    if (node.kind !== 'module' || !path || !node.sourceHash || !/\.[cm]?[jt]s$/i.test(path) ||
        /\.d\.[cm]?ts$/i.test(path) || path.split('/').includes('node_modules')) continue
    files.set(path, { path, hash: node.sourceHash, functions: [] })
  }
  const selected = files.get(entry)
  if (!selected) throw new Error('Choose an indexed Node entry file.')
  const source = await openWorkspaceFile(repo, entry, 512_000)
  if (createHash('sha256').update(source).digest('hex') !== selected.hash) {
    throw new Error('The entry file changed. Refresh the project map before starting it.')
  }
  for (const { id, fn, source } of graph.nodes) {
    if (!source || !fn || fn.kind === 'module' || fn.startOffset === undefined || fn.endOffset === undefined) continue
    files.get(source.path)?.functions.push({ id, start: fn.startOffset, end: fn.endOffset, line: source.start, last: fn.end })
  }
  return { root: repo.root, files: [...files.values()].filter(file => file.functions.length) }
}

const exitHint = 'The server exited. Check the entry file, installed dependencies and local configuration.'

export class BackendRunner {
  private child?: ChildProcess
  private cancel?: () => void
  private stopped = false
  private endpoint?: URL

  constructor(
    private receive: (token: string, batch: BackendEvent[]) => void,
    private ended: (error: string) => void,
  ) {}

  accepts(value: string) {
    const url = URL.parse(value)
    const endpoint = this.endpoint
    if (!url || !endpoint || url.username || url.password || url.protocol !== endpoint.protocol || url.port !== endpoint.port) return false
    return url.hostname === endpoint.hostname || url.hostname === 'localhost'
  }

  async start(repo: Repo, graph: Diagram, entry: string): Promise<string> {
    if (this.child || this.stopped) throw new Error('Backend launch canceled.')
    const manifest = await backendManifest(repo, graph, entry)
    if (this.stopped) throw new Error('Backend launch canceled.')
    const env = { ...process.env }
    delete env.NODE_OPTIONS
    delete env.RUNFACET_CODEX
    env.RUNFACET_BOOTSTRAP = '1'
    // Prefer the Node runtime that started Runfacet. In the desktop
    // distribution Electron can also run its built-in Node as a child.
    const node = process.versions.electron ? process.env.npm_node_execpath : undefined
    if (process.versions.electron && !node) env.ELECTRON_RUN_AS_NODE = '1'
    const child = this.child = fork(join(repo.root, entry), [], {
      execPath: node || process.execPath, execArgv: ['--import=' + new URL('backend-preload.js', import.meta.url).href],
      cwd: repo.root, env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    })
    return new Promise<string>((resolve, reject) => {
      let hint = exitHint
      const timeout = setTimeout(() => fail('No local HTTP server was detected in 20 seconds. Choose a Node server entry file.'), 20_000)
      const fail = (message: string) => {
        clearTimeout(timeout)
        if (this.stopped) return
        const running = !!this.endpoint
        this.cancel = undefined
        this.stop()
        if (running) this.ended(message)
        else reject(new Error(message))
      }
      this.cancel = () => { clearTimeout(timeout); reject(new Error('Backend launch canceled.')) }
      // Surface actionable errors without forwarding application output or credentials.
      child.stderr?.on('data', data => {
        if (this.endpoint) return
        const text = String(data)
        if (text.includes('EADDRINUSE')) hint = 'The server port is busy. Stop the existing server, then retry.'
        if (/ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND/.test(text)) hint = 'A module could not be loaded. Check the entry file and installed dependencies.'
        if (/ERR_UNKNOWN_FILE_EXTENSION|ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX|registerHooks/.test(text)) {
          hint = 'Use Node 24 or newer and a script that Node can run directly.'
        }
      })
      child.on('error', () => fail('Could not launch the Node backend. Check your Node installation.'))
      child.once('exit', () => fail(hint))
      child.on('message', value => {
        if (this.stopped || !value || typeof value !== 'object') return
        const packet = value as Record<string, unknown>
        if (!this.endpoint && packet.type === 'listen' && typeof packet.port === 'number' &&
            Number.isInteger(packet.port) && packet.port >= 1 && packet.port <= 65535) {
          clearTimeout(timeout)
          this.cancel = undefined
          const host = packet.ipv6 === true ? '[::1]' : '127.0.0.1'
          this.endpoint = new URL((packet.secure === true ? 'https://' : 'http://') + host + ':' + packet.port)
          resolve(this.endpoint.origin)
        } else if (this.endpoint && packet.type === 'events' && typeof packet.token === 'string' &&
            packet.token.length === 39 && Array.isArray(packet.batch) && packet.batch.length <= 64) {
          this.receive(packet.token, packet.batch)
        }
      })
      child.send(manifest, error => { if (error) fail(exitHint) })
    })
  }

  stop() {
    this.stopped = true
    this.endpoint = undefined
    this.cancel?.()
    this.cancel = undefined
    const child = this.child
    this.child = undefined
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return
    child.kill('SIGTERM')
    const force = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }, 1800)
    force.unref()
    child.once('exit', () => clearTimeout(force))
  }
}
