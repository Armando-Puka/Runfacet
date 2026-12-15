import assert from 'node:assert/strict'
import { posix } from 'node:path'
import { test } from 'node:test'
import { analyzeFunctions } from '../dist/analysis/function-analysis.js'

function analyze(files, aliases = {}) {
  const sources = new Map(Object.entries(files))
  const graph = analyzeFunctions(sources, (from, name) => {
    if (Object.hasOwn(aliases, name)) return aliases[name]
    if (!name.startsWith('.')) return
    const path = posix.join(posix.dirname(from), name)
    return [path, path + '.ts', path + '.js'].find(p => sources.has(p))
  })
  const byId = new Map(graph.functions.map(fn => [fn.id, fn]))
  assert.equal(byId.size, graph.functions.length)
  assert.ok(graph.functions.every(fn => fn.id.startsWith('fn-') && fn.end >= fn.line && fn.line > 0))
  const find = (name, path) => {
    const matches = graph.functions.filter(fn => fn.name === name && (!path || fn.path === path))
    assert.equal(matches.length, 1, 'Expected a unique function named ' + name)
    return matches[0]
  }
  const calls = name => graph.calls.filter(link => link.from === find(name).id)
    .map(link => [byId.get(link.to).name, link.lines])
  return { ...graph, find, callsFrom: calls }
}

test('resolves renamed imports, re-exports, namespace and default calls, with all call sites', () => {
  const graph = analyze({
    'src/app.ts': `import { paint as draw } from "@/public"
import * as view from "./view"
import run from "./view"
export async function start(count = 3) {
  draw(1)
  view.paint(2); draw(3)
  run()
  function helper() { draw(4) }
  helper()
  ;[1].map(n => draw(n))
}
start()`,
    'src/public.ts': 'export { paint } from "./view"',
    'src/view.ts': 'export const paint = (n: number) => n\nexport default function run(){ paint(0) }',
  }, { '@/public': 'src/public.ts' })
  const start = graph.find('start')
  assert.equal(start.async, true)
  assert.equal(start.exported, true)
  assert.equal(start.signature, 'async start(count?)')
  assert.deepEqual([start.line, start.end], [4, 11])
  assert.equal(graph.find('helper').exported, false)
  assert.deepEqual(graph.callsFrom('start'), [['paint', [5, 6, 6]], ['run', [7]], ['helper', [9]]])
  assert.deepEqual(graph.callsFrom('helper'), [['paint', [8]]])
  const callback = graph.functions.find(fn => fn.kind === 'callback')
  assert.equal(callback.line, 10)
  assert.deepEqual(graph.callsFrom(callback.name), [['paint', [10]]])
  assert.deepEqual(graph.callsFrom('Module scope'), [['start', [12]]])
  assert.equal(graph.find('Module scope').path, 'src/app.ts')
})

test('constructors, overloads, private methods, recursive arrows and class instances point to actual bodies', () => {
  const graph = analyze({
    'connect.ts': `import {Client} from "./client"
export function connect() {
  const c = new Client("hello")
  return c.send(1)
}`,
    'client.ts': `export class Client {
  constructor(name: string)
  constructor(name = 'test') { this.#touch() }
  #touch() {}
  send(n: number): number
  send(n: number) { this.#touch(); return this.count(n) }
  count = (n: number) => n ? this.count(n - 1) : 0
  static open() { return new Client('world') }
}`,
  })
  assert.equal(graph.functions.length, 6)
  assert.equal(graph.find('Client.constructor').line, 3)
  assert.equal(graph.find('Client.constructor').kind, 'constructor')
  assert.equal(graph.find('Client.#touch').exported, false)
  assert.equal(graph.find('Client.send').line, 6)
  assert.equal(graph.find('Client.count').kind, 'arrow')
  assert.deepEqual(graph.callsFrom('connect'), [['Client.constructor', [3]], ['Client.send', [4]]])
  assert.deepEqual(graph.callsFrom('Client.send'), [['Client.#touch', [6]], ['Client.count', [6]]])
  assert.deepEqual(graph.callsFrom('Client.count'), [['Client.count', [7]]])
  assert.deepEqual(graph.callsFrom('Client.open'), [['Client.constructor', [8]]])
})

test('CommonJS exports, JSX and explicit calls inside event callbacks bind without executing the source', () => {
  const graph = analyze({
    'api.cjs': 'throw new Error("never execute"); exports.read = function() { return 1 }',
    'server.cjs': 'const {read: fetch} = require("./api.cjs"); exports.start = () => fetch()',
    'card.tsx': `export function Card(){ return <div onClick={() => toggle()}/> }
const toggle: () => void = () => {}
export const Dashboard = () => <Card />`,
  })
  assert.equal(graph.find('read').exported, true)
  assert.deepEqual(graph.callsFrom('start'), [['read', [1]]])
  assert.deepEqual(graph.callsFrom('Dashboard'), [['Card', [3]]])
  assert.deepEqual(graph.callsFrom('Card'), [])
  assert.deepEqual(graph.callsFrom('onClick callback'), [['toggle', [1]]])
  assert.ok(graph.functions.every(fn => fn.kind !== 'module'))
})

test('no links through shadowed names, unresolved packages, callback references or ambiguous dispatch', () => {
  const graph = analyze({
    'main.ts': `import { start } from "./other"
import { log } from "external-library"
const local = () => 1
function guarded(start: typeof local, flag: boolean) {
  start(); log(local)
  const selected = flag ? start : local
  selected()
  ;(flag ? local : start)()
  let current = local
  current = start
  current()
}
function wrapper() {
  function start() {}
  start()
}`,
    'other.ts': 'export function start() {}',
    'log.js': 'function log() {}',
    'no-import.js': 'log()',
  })
  assert.deepEqual(graph.callsFrom('guarded'), [])
  assert.deepEqual(graph.calls, [{ from: graph.find('wrapper').id, to: graph.find('start', 'main.ts').id, lines: [15] }])
})

test('retains long declaration extents and ignores declarations without bodies', () => {
  const graph = analyze({
    'x.ts': 'declare function missing(): void\nfunction long() {\n' + '\n'.repeat(150) + '  missing()\n}',
    'empty.ts': '',
  })
  assert.equal(graph.functions.length, 1)
  assert.deepEqual([graph.find('long').line, graph.find('long').end], [2, 154])
  assert.deepEqual(graph.calls, [])
  assert.deepEqual(analyzeFunctions(new Map(), () => undefined), { functions: [], calls: [] })
})

test('shorthand CommonJS exports retain bindings and each step of a chained call cites its method', () => {
  const graph = analyze({
    'client.cjs': `class Client {
  open() { return this }
}
const create = () => new Client()
function start() { return create() }
module.exports = { start, build: create }`,
    'index.mjs': `import {start} from "./client.cjs"
start()
  .open()
  .open()`,
  })
  assert.equal(graph.find('create').exported, true)
  assert.equal(graph.find('start').exported, true)
  const links = new Map(graph.callsFrom('Module scope'))
  assert.deepEqual(links.get('start'), [2])
  assert.deepEqual(links.get('Client.open'), [3, 4])
})

test('labels anonymous DOM listeners with their control and event without exposing arbitrary argument text', () => {
  const graph = analyze({ 'page.ts': `
    const buyButton = document.querySelector('button')
    buyButton.addEventListener('click', () => pay())
    document.querySelector('#checkout-form')?.addEventListener('submit', () => pay())
    document.addEventListener(eventName, function named() {})
    function pay() {}
  ` })
  assert.deepEqual(graph.callsFrom('buyButton › click handler'), [['pay', [3]]])
  assert.deepEqual(graph.callsFrom('checkout-form › submit handler'), [['pay', [4]]])
  assert.equal(graph.find('named').kind, 'callback')
})
