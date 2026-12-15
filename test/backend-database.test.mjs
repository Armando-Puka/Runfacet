import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import * as modules from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { installDatabaseObserver } from '../dist/backend/backend-database.js'

const needsHooks = { skip: !modules.registerHooks }

test('observes real SQLite execution per request without emitting SQL, values, or errors', needsHooks, async t => {
  const events = []
  const request = new AsyncLocalStorage()
  const stop = installDatabaseObserver((...labels) => {
    const id = request.getStore()
    if (!id) return
    return (...result) => events.push([id, ...labels, ...result])
  })
  t.after(stop)
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec('CREATE TABLE inventory (name TEXT UNIQUE)')
  const insert = db.prepare('/* comment */ INSERT INTO inventory VALUES (?)')
  const read = db.prepare('-- comment\n select * from inventory')
  assert.deepEqual(events, [])
  await request.run('write', async () => {
    await Promise.resolve()
    assert.equal(insert.run('private').changes, 1)
    assert.throws(() => insert.run('private'), /UNIQUE/)
  })
  request.run('read', () => {
    assert.equal(read.get().name, 'private')
    assert.equal(read.all().length, 1)
    assert.equal([...read.iterate()][0].name, 'private')
    assert.throws(() => db.exec('not_a_verb secret'))
  })
  assert.deepEqual(events, [
    ['write', 'SQLite', 'INSERT', false], ['write', 'SQLite', 'INSERT', true],
    ['read', 'SQLite', 'SELECT', false], ['read', 'SQLite', 'SELECT', false],
    ['read', 'SQLite', 'SELECT', false], ['read', 'SQLite', 'EXEC', true],
  ])
  stop()
  request.run('unwatched', () => db.exec('DELETE FROM inventory'))
  assert.equal(events.length, 6)
})

test('SQLite CommonJS, tag stores and observer errors preserve driver behavior', needsHooks, t => {
  const events = []
  const stop = installDatabaseObserver((engine, operation) => {
    events.push([engine, operation])
    if (operation === 'CREATE') throw Error('watcher failed')
    return () => { throw Error('watcher failed') }
  })
  t.after(stop)
  const require = modules.createRequire(import.meta.url)
  const db = new (require('node:sqlite').DatabaseSync)(':memory:')
  t.after(() => db.close())
  db.exec('CREATE TABLE t (n INTEGER)')
  assert.equal(db.prepare('SELECT 1 AS n').get().n, 1)
  assert.throws(() => db.exec('SELECT * FROM nowhere'), /no such table/)
  assert.deepEqual(events, [['SQLite', 'CREATE'], ['SQLite', 'SELECT'], ['SQLite', 'SELECT']])
  if (db.createTagStore) {
    const store = db.createTagStore()
    assert.equal(store.get`SELECT ${23} AS n`.n, 23)
    assert.deepEqual(events.at(3), ['SQLite', 'SELECT'])
  }
})

// Exercise Node's real module-loading events using local driver doubles. No
// third-party native add-on or running PostgreSQL instance is needed.
test('lazy optional driver hooks preserve callback, promise, and statement contracts', {
  skip: Number(process.versions.node.split('.')[0]) < 24,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'runfacet-drivers-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const pg = join(root, 'node_modules/pg/lib')
  const sqlite = join(root, 'node_modules/better-sqlite3')
  await mkdir(pg, { recursive: true })
  await mkdir(sqlite)
  await writeFile(join(pg, 'index.js'), `
    exports.Client = class {
      query(text, cb) {
        if (cb) { queueMicrotask(() => cb.call(this, this.error, this.result)); return }
        if (this.error) throw this.error
        return this.result
      }
    }
  `)
  await writeFile(join(sqlite, 'index.js'), `
    class Statement { get() { return this.source } }
    module.exports = class {
      prepare(source) { return Object.assign(new Statement(), { source }) }
      exec() { return this }
    }
  `)
  const events = []
  const stop = installDatabaseObserver((...labels) => (...outcome) => events.push([...labels, ...outcome]))
  t.after(stop)
  const require = modules.createRequire(join(root, 'app.js'))
  assert.equal(require.cache[require.resolve('better-sqlite3')], undefined)
  const { Client } = (await import(pathToFileURL(join(pg, 'index.js')))).default
  const client = new Client()
  client.result = Promise.resolve('private result')
  assert.equal(client.query({ text: 'SELECT $1', values: ['private'] }), client.result)
  await client.result
  client.result = Promise.reject(Error('private error'))
  await assert.rejects(client.query('DELETE FROM things'), /private error/)
  client.result = 'ok'
  await new Promise(resolve => {
    assert.equal(client.query('INSERT INTO things', function (error, result) {
      assert.equal(this, client)
      assert.equal(error, undefined)
      assert.equal(result, 'ok')
      resolve()
    }), undefined)
  })
  client.error = Error('driver error')
  assert.throws(() => client.query('unknownSecret'), error => error === client.error)
  const db = new (require('better-sqlite3'))()
  const read = db.prepare('SELECT 1')
  assert.equal(read.get(), 'SELECT 1')
  assert.equal(db.exec('BEGIN'), db)
  assert.deepEqual(events, [
    ['PostgreSQL', 'SELECT', false], ['PostgreSQL', 'DELETE', true],
    ['PostgreSQL', 'INSERT', false], ['PostgreSQL', 'QUERY', true],
    ['SQLite', 'SELECT', false], ['SQLite', 'BEGIN', false],
  ])
  stop()
  read.get()
  assert.throws(() => client.query('SELECT 1'), error => error === client.error)
  assert.equal(events.length, 6)
})
