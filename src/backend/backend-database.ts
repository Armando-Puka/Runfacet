import { tracingChannel } from 'node:diagnostics_channel'
import * as modules from 'node:module'
import { isPromise } from 'node:util/types'

export const databaseEngines = ['SQLite', 'PostgreSQL'] as const
export const databaseOperations = [
  'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'BEGIN', 'COMMIT', 'ROLLBACK',
  'CREATE', 'ALTER', 'DROP', 'PRAGMA', 'WITH', 'QUERY', 'EXEC',
] as const

type Complete = (failed: boolean) => void
type Begin = (engine: string, operation: string) => Complete | undefined
type DriverMethod = (this: unknown, ...args: unknown[]) => unknown
type Intercept = (method: DriverMethod, receiver: unknown, args: unknown[]) => unknown

// Only classify a bounded prefix. Never keep statements, parameters, or results.
function operation(sql: unknown, fallback = 'QUERY') {
  if (typeof sql !== 'string') return fallback
  let rest = sql.slice(0, 512).trimStart()
  while (rest.startsWith('--') || rest.startsWith('/*')) {
    const delimiter = rest.startsWith('--') ? '\n' : '*/'
    const end = rest.indexOf(delimiter, 2)
    if (end < 0) return fallback
    rest = rest.slice(end + delimiter.length).trimStart()
  }
  const verb = /^[a-z]+\b/i.exec(rest)?.[0].toUpperCase()
  return databaseOperations.find(candidate => candidate === verb) ?? fallback
}

// Called only in the launched Node child, before the application imports its
// drivers. All interception is local to this process and reversible.
export function installDatabaseObserver(begin: Begin) {
  let active = true
  const restore: (() => void)[] = []
  const installed = new WeakSet<DriverMethod>()

  function start(engine: typeof databaseEngines[number], verb: string) {
    if (!active) return
    const end = begin(engine, verb)
    if (!end) return
    let completed = false
    return (failed: boolean) => {
      if (completed || !active) return
      completed = true
      try { end(failed) } catch { /* Observation cannot change a driver outcome. */ }
    }
  }

  function patch(prototype: unknown, key: string, apply: Intercept) {
    if (!active || !prototype) return
    const descriptor = Object.getOwnPropertyDescriptor(prototype, key)
    const original = descriptor?.value
    if (!descriptor?.writable || typeof original !== 'function' || installed.has(original)) return
    const wrapped = new Proxy<DriverMethod>(original, { apply })
    if (!Reflect.defineProperty(prototype, key, { ...descriptor, value: wrapped })) return
    installed.add(wrapped)
    restore.push(() => {
      if (Object.getOwnPropertyDescriptor(prototype, key)?.value === wrapped) {
        Reflect.defineProperty(prototype, key, descriptor)
      }
    })
  }

  function sqlite(kind: 'statement' | 'exec' | 'tag'): Intercept {
    return (method, receiver, args) => {
      let finish: Complete | undefined
      try {
        // Prepared statements expose the original template. Deliberately avoid
        // expandedSQL, which would include bound values.
        const statement = receiver as { sourceSQL?: string; source?: string }
        const sql = kind === 'exec' ? args[0] : kind === 'tag' ? (args[0] as string[])[0] :
          statement.sourceSQL ?? statement.source
        finish = start('SQLite', operation(sql, kind === 'exec' ? 'EXEC' : 'QUERY'))
      } catch { /* Defer e.g. invalid receiver errors to the driver itself. */ }
      try {
        const result = Reflect.apply(method, receiver, args)
        finish?.(false)
        return result
      } catch (error) {
        finish?.(true)
        throw error
      }
    }
  }

  function statements(prototype: unknown, kind: 'statement' | 'tag' = 'statement') {
    for (const key of ['get', 'all', 'run', 'iterate']) patch(prototype, key, sqlite(kind))
  }

  function database(prototype: unknown, factory: 'prepare' | 'createTagStore') {
    patch(prototype, 'exec', sqlite('exec'))
    patch(prototype, factory, (method, self, args) => {
      const statement = Reflect.apply(method, self, args)
      try { statements(Object.getPrototypeOf(statement), factory === 'prepare' ? 'statement' : 'tag') }
      catch { /* Unsupported statement type. */ }
      return statement
    })
  }

  function postgres(method: DriverMethod, receiver: unknown, args: unknown[]) {
    let finish: Complete | undefined
    try {
      const query = args[0]
      // Skip custom Query/stream instances and accessors.
      const sql = typeof query === 'string' ? query : query &&
        Object.getPrototypeOf(query) === Object.prototype && Object.getOwnPropertyDescriptor(query, 'text')?.value
      if (typeof sql === 'string') finish = start('PostgreSQL', operation(sql))
    } catch { /* Ignore unsupported configurations. */ }
    if (!finish) return Reflect.apply(method, receiver, args)
    const done = finish
    const callback = args.at(-1)
    if (typeof callback === 'function') {
      args[args.length - 1] = function (this: unknown, ...values: unknown[]) {
        done(values[0] != null)
        return Reflect.apply(callback, this, values)
      }
    }
    try {
      const result = Reflect.apply(method, receiver, args)
      if (isPromise(result)) result.then(() => done(false), () => done(true))
      else if (typeof callback !== 'function') done(false)
      return result
    } catch (error) {
      done(true)
      throw error
    }
  }

  // The built-in is resolved lazily so apps that don't use SQLite never
  // load it. Match only the exact built-in, including static ESM imports.
  const hooks = modules.registerHooks?.({
    load(url, context, nextLoad) {
      const loaded = nextLoad(url, context)
      if (url === 'node:sqlite' && loaded.format === 'builtin') {
        try {
          const driver = process.getBuiltinModule('node:sqlite')
          database(driver.DatabaseSync.prototype, 'createTagStore')
          statements(driver.StatementSync.prototype)
        } catch { /* An unavailable or frozen driver is left alone. */ }
      }
      return loaded
    },
  })

  // Node publishes CommonJS exports when the app loads them, including the
  // CommonJS implementations behind these packages' ESM entry points.
  const requires = tracingChannel('module.require').end
  function loaded(message: unknown) {
    try {
      const { id, result } = message as { id: string; result?: unknown }
      if (typeof id !== 'string') return
      if (id === 'pg' || /[/\\]node_modules[/\\]pg[/\\]lib[/\\]index\.js$/.test(id)) {
        // pg.Pool.query delegates to Client.query, so patch only the latter.
        patch((result as { Client?: { prototype: object } })?.Client?.prototype, 'query', postgres)
      } else if (id === 'better-sqlite3' || /[/\\]node_modules[/\\]better-sqlite3[/\\]lib[/\\]index\.js$/.test(id)) {
        database((result as { prototype?: object })?.prototype, 'prepare')
      }
    } catch { /* A diagnostics listener must never throw into the application. */ }
  }
  requires.subscribe(loaded)
  return () => {
    if (!active) return
    active = false
    requires.unsubscribe(loaded)
    hooks?.deregister()
    for (const undo of restore.splice(0)) undo()
  }
}
