// Runs only in the explicitly launched Node process. Nothing is loaded
// into the user's checkout or written to its files.
import { AsyncLocalStorage } from 'node:async_hooks'
import { Server, type IncomingMessage, type ServerResponse } from 'node:http'
import { Server as SecureServer } from 'node:https'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { getCallSites } from 'node:util'
import { isMainThread } from 'node:worker_threads'
import { installProbes } from './backend-probes.js'
import { installDatabaseObserver } from './backend-database.js'
import { maxSteps, requestHeader, type BackendEvent, type BackendPacket, type Launch } from './backend-protocol.js'

function send(message: BackendPacket) {
  if (process.connected) process.send?.(message, () => {})
}

function monitor(token: string, response: ServerResponse) {
  const start = performance.now()
  const elapsed = () => performance.now() - start
  let finished = false, count = 0, sequence = 0
  let batch: BackendEvent[] = [{ kind: 'receive' }]
  function flush() {
    if (!batch.length) return
    send({ type: 'events', token, batch })
    batch = []
  }
  function push(event: BackendEvent) {
    if (finished) return
    batch.push(event)
    if (batch.length >= 64) flush()
  }
  function admit() {
    if (finished) return false
    if (++count === maxSteps + 1) push({ kind: 'truncated' })
    return count <= maxSteps
  }
  function complete(aborted: boolean) {
    if (finished) return
    push({ kind: 'finish', duration: elapsed(), aborted })
    finished = true
    clearInterval(timer)
    flush()
  }
  const timer = setInterval(flush, 60)
  timer.unref()
  response.once('finish', () => complete(false))
  response.once('close', () => complete(true))
  return {
    enter(id: string) {
      if (admit()) push({ kind: 'enter', id, at: elapsed() })
    },
    query(engine: string, operation: string, caller: () => string | undefined) {
      if (!admit()) return
      const index = ++sequence
      const owner = caller()
      const at = elapsed()
      push({ kind: 'query', engine, operation, at, index, owner })
      return (failed: boolean) => push({ kind: 'settle', index, failed, duration: elapsed() - at })
    },
  }
}

function setup({ root, files }: Launch) {
  const active = new AsyncLocalStorage<ReturnType<typeof monitor>>()
  const locations = new Map<string, Launch['files'][number]['functions']>()
  for (const file of files) {
    const path = join(root, file.path)
    locations.set(path, file.functions)
    locations.set(pathToFileURL(path).href, file.functions)
  }
  function caller() {
    // Only report the unique innermost checkout frame. Never ship a
    // stack, driver arguments or SQL across the process boundary.
    for (const frame of getCallSites(32, { sourceMap: false })) {
      const fns = locations.get(frame.scriptName)
      if (!fns) continue
      const matches = fns.filter(fn => fn.line <= frame.lineNumber && fn.last >= frame.lineNumber)
      const inner = matches.filter(fn => matches.every(other => fn.line >= other.line && fn.last <= other.last))
      if (inner.length === 1) return inner[0].id
      return
    }
  }

  installProbes(root, files, id => active.getStore()?.enter(id))
  installDatabaseObserver((engine, operation) => active.getStore()?.query(engine, operation, caller))

  for (const type of [Server, SecureServer]) {
    const original = type.prototype.emit
    type.prototype.emit = function(this: Server, event: string | symbol, ...args: unknown[]) {
      const dispatch = () => Reflect.apply(original, this, [event, ...args]) as boolean
      if (event === 'listening') {
        const address = this.address()
        if (address && typeof address !== 'string' &&
            ['127.0.0.1', '0.0.0.0', '::', '::1', '::ffff:127.0.0.1'].includes(address.address)) {
          send({ type: 'listen', port: address.port, ipv6: address.address === '::1', secure: type === SecureServer })
        }
      }
      if (event !== 'request') return dispatch()
      const [request, response] = args as [IncomingMessage, ServerResponse]
      const token = request.headers[requestHeader]
      if (typeof token !== 'string' || !/^rf-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(token)) return dispatch()
      delete request.headers[requestHeader]
      for (let i = request.rawHeaders.length - 2; i >= 0; i -= 2) {
        if (request.rawHeaders[i].toLowerCase() === requestHeader) request.rawHeaders.splice(i, 2)
      }
      const scope = monitor(token, response)
      // Body events can be emitted by the socket's context outside of
      // the synchronous request listener, particularly on keep-alive.
      const emit = request.emit
      request.emit = function(this: IncomingMessage, name: string | symbol, ...values: unknown[]) {
        return active.run(scope, () => Reflect.apply(emit, this, [name, ...values]) as boolean)
      } as typeof emit
      return active.run(scope, dispatch)
    } as typeof original
  }
}

if (isMainThread && process.send && process.env.RUNFACET_BOOTSTRAP === '1') {
  delete process.env.RUNFACET_BOOTSTRAP
  // Do not pass our preload to worker processes forked by the app.
  process.execArgv = process.execArgv.filter(arg => arg !== '--import=' + import.meta.url)
  process.once('disconnect', () => process.exit(0))
  const manifest = await new Promise<Launch>(resolve => process.once('message', resolve))
  setup(manifest)
  process.channel?.unref()
}
