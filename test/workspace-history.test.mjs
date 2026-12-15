import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { localRepository } from '../dist/main/repository.js'
import { WorkspaceHistory, reopenLocal } from '../dist/main/workspace-history.js'

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'runfacet-history-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const open = () => new WorkspaceHistory(root)
  const local = name => ({ kind: 'local', root: join(root, name) })
  return { root, open, local, history: open() }
}

test('recents survive relaunch, distinguish namesakes, and preserve pins and startup choice', async t => {
  const { history, open, local } = await setup(t)
  history.remember(local('team/shop'))
  const first = history.list()[0].id
  history.change(first, 'pin')
  history.change(first, 'startup')
  history.remember(local('other/shop'))
  const second = history.list()[1].id
  history.remember(local('team/shop'))
  history.remember(local('other/shop'))
  const restored = open()
  assert.deepEqual(restored.list().map(item => item.id), [first, second])
  assert.equal(restored.startup.id, first)
  restored.change(second, 'startup')
  assert.equal(open().startup.id, second)
  assert.equal(restored.list().filter(item => item.startup).length, 1)
  restored.change(first, 'pin')
  assert.equal(restored.list()[0].id, second)
  restored.change(second, 'remove')
  assert.equal(open().startup, undefined)
  assert.throws(() => restored.get(second), /no longer/)
  assert.deepEqual(open().list().map(item => item.id), [first])
})

test('recent hosted sources use normalized URLs across revisions and never save temporary roots or credentials', async t => {
  const { history, root, open } = await setup(t)
  history.remember({ kind: 'remote', source: 'git@github.com:shop/inventory.git', root: '/temporary', revision: 'a' })
  history.remember({ kind: 'remote', source: 'ssh://git@github.com/shop/inventory.git', root: '/temporary', revision: 'b' })
  history.remember({ kind: 'pull', source: 'https://github.com/shop/inventory/pull/25/files?token=private' })
  history.remember({ kind: 'experiment', root: '/temporary' })
  assert.throws(() => history.remember({ kind: 'remote', source: 'https://token@github.com/shop/inventory.git' }))
  const restored = open()
  assert.deepEqual(restored.list().map(item => item.location), [
    'https://github.com/shop/inventory/pull/25', 'ssh://git@github.com/shop/inventory.git',
  ])
  assert.throws(() => restored.change(restored.list()[0].id, 'startup'))
  assert.doesNotMatch(await readFile(join(root, 'workspaces.json'), 'utf8'), /temporary|token|private/)
})

test('history retains 20 ordinary workspaces plus favorites and tolerates invalid entries', async t => {
  const { history, local, open, root } = await setup(t)
  history.remember(local('favorite'))
  const favorite = history.list()[0].id
  history.change(favorite, 'pin')
  for (let i = 0; i < 25; i++) history.remember(local('project-' + i))
  const path = join(root, 'workspaces.json')
  const entries = JSON.parse(await readFile(path, 'utf8'))
  await writeFile(path, JSON.stringify([null, { ...entries[0], kind: 'remote', source: 'file:///private' }, ...entries]))
  const restored = open().list()
  assert.equal(restored.length, 21)
  assert.equal(restored[0].id, favorite)
  assert.equal(restored[1].title, 'project-24')
  await writeFile(path, '{')
  assert.deepEqual(open().list(), [])
})

test('reopening requires the same Git root and cannot silently open its parent', async t => {
  const { root } = await setup(t)
  execFileSync('git', ['init', '-q', root])
  await mkdir(join(root, 'nested'))
  const repo = await localRepository(join(root, 'nested'))
  assert.equal((await reopenLocal(repo.root)).id, repo.id)
  await assert.rejects(reopenLocal(join(repo.root, 'nested')), /unavailable/)
  await assert.rejects(reopenLocal(join(repo.root, 'missing')), /unavailable/)
})
