import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import * as module from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { analyzeFunctions } from '../dist/analysis/function-analysis.js'

const options = { skip: !module.registerHooks && 'Requires synchronous Node module hooks' }
const probes = new URL('../dist/backend/backend-probes.js', import.meta.url).href

async function run(t, files, tweak = () => {}) {
  const root = await mkdtemp(join(tmpdir(), 'runfacet-node-probes-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const sources = new Map(Object.entries(files))
  const { functions } = analyzeFunctions(sources, () => {})
  const manifest = []
  for (const [path, text] of sources) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
    manifest.push({
      path, hash: createHash('sha256').update(text).digest('hex'),
      functions: functions.filter(fn => fn.path === path && fn.kind !== 'module')
        .map(fn => ({ id: fn.id, start: fn.startOffset, end: fn.endOffset })),
    })
  }
  tweak(manifest)
  await writeFile(join(root, 'observe.mjs'), `
    import { installProbes } from ${JSON.stringify(probes)}
    const events = []
    globalThis.stopProbes = installProbes(process.cwd(), ${JSON.stringify(manifest)}, (...args) => {
      events.push(args)
      throw new Error('Observer failed')
    })
    process.on('exit', () => console.log(JSON.stringify(events)))
  `)
  const stdout = execFileSync(process.execPath, ['--import', './observe.mjs', Object.keys(files)[0]],
    { cwd: root, encoding: 'utf8', timeout: 15_000 })
  for (const [path, text] of sources) assert.equal(await readFile(join(root, path), 'utf8'), text)
  return JSON.parse(stdout).map(args => {
    assert.equal(args.length, 1)
    return functions.find(fn => fn.id === args[0]).name
  })
}

test('observes a Node TypeScript entry and ESM module without changing receivers, async returns or nested arrows', options, async t => {
  const events = await run(t, {
    'main.mts': `import { Invoice } from './invoice.mjs'
      import assert from 'node:assert/strict'
      const tax = (rate: number) => (amount: number) => amount * rate
      async function checkout(amount: number) {
        return new Invoice(amount).quote(tax(0.25))
      }
      assert.deepEqual(await checkout(32), { due: 40 })
      stopProbes()
      assert.deepEqual(await checkout(16), { due: 20 })
    `,
    'invoice.mjs': `// 🧾
      export class Invoice {
        constructor(amount) { this.amount = amount }
        quote(getTax) {
          const total = () => ({ due: this.amount + getTax(this.amount) })
          return total()
        }
      }
    `,
  })
  assert.deepEqual(events, ['checkout', 'Invoice.constructor', 'tax', 'Invoice.quote', 'total', 'anonymous'])
})

test('observes CommonJS require and keeps strict directives, exception lines and generator semantics', options, async t => {
  const events = await run(t, {
    'main.cjs': `const assert = require('node:assert/strict')
      const { strict, read, fail } = require('./handlers.js')
      assert.equal(strict(), undefined)
      assert.deepEqual([...read()], [42])
      assert.throws(fail, error => /handlers.js:6:/.test(error.stack))
    `,
    'handlers.js': `function strict() {
        "custom"
        "use strict"
        return this
      }
      function fail() { throw new Error('failed') }
      function* read() { yield 42 }
      module.exports = { strict, read, fail }
    `,
  })
  assert.deepEqual(events, ['strict', 'read', 'fail', 'throws callback'])
})

test('skips stale hashes, stale function ranges and dependencies', options, async t => {
  const events = await run(t, {
    'main.cjs': `function start() {
        require('./stale.js')()
        require('./changed.js')()
        require('lib')()
      }
      start()
    `,
    'stale.js': 'module.exports = function stale() {}',
    'changed.js': 'module.exports = function changed() {}',
    'node_modules/lib/index.js': 'module.exports = function dependency() {}',
  }, manifest => {
    manifest[1].hash = '0'.repeat(64)
    manifest[2].functions[0].end--
  })
  assert.deepEqual(events, ['start'])
})
