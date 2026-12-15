import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Conversations, modelOptions, recentContext } from '../dist/main/chat/conversations.js'
import { createInvestigation } from '../dist/main/runs/investigation.js'
import { Codex } from '../dist/main/chat/codex.js'

const models = [{ id: 'first', defaultEffort: 'low', efforts: [{ id: 'low' }, { id: 'high' }] }]

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'runfacet-chats-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  function open(id = 'inventory') {
    const state = createInvestigation({ id })
    state.models = models
    const chats = new Conversations(state, dir)
    const change = (op, fields) => chats.change({ id: state.chatId, op, ...fields })
    return { state, chats, change }
  }
  return { ...open(), open, dir }
}

test('chats restore messages, settings and drafts locally and isolate different checkouts', async t => {
  const { state, chats, change, open } = await setup(t)
  change('settings', { model: 'first', effort: 'high' })
  const reply = chats.begin('Where is the decision?', state.settings)
  reply.parts.push({ text: 'In the reservation function.' })
  chats.finish(reply)
  change('draft', { text: 'Unsent follow-up' })
  chats.flush()
  const reopened = open()
  assert.equal(reopened.state.chatId, state.chatId)
  assert.equal(reopened.state.draft, 'Unsent follow-up')
  assert.deepEqual(reopened.state.messages, state.messages)
  assert.deepEqual(reopened.state.settings, { model: 'first', effort: 'high' })
  assert.equal(reopened.chats.search('RESERVATION').length, 1)
  assert.equal(open('other').state.chats.length, 0)
})

test('fork, edit, pin, rename, archive, restore and delete keep the original intact', async t => {
  const { state, chats, change, open } = await setup(t)
  const original = state.chatId
  const first = chats.begin('First question', {})
  chats.finish(first)
  chats.finish(chats.begin('Second question', {}))
  const user = state.messages[2]
  change('fork', { messageId: user.id })
  assert.equal(state.draft, user.text)
  assert.equal(state.messages.length, 2)
  const fork = state.chatId
  change('rename', { text: 'A branch' })
  change('pin')
  assert.equal(state.chats[0].title, 'A branch')
  change('archive')
  assert.notEqual(state.chatId, fork)
  assert.equal(chats.search('branch')[0].archived, true)
  change('open', { id: fork })
  assert.throws(() => chats.begin('New question', {}), /Restore/)
  change('archive')
  change('delete')
  assert.throws(() => change('open', { id: fork }))
  assert.equal(open().chats.search('branch').length, 0)
  change('open', { id: original })
  assert.equal(state.messages.length, 4)
  change('fork', { messageId: first.id })
  assert.equal(state.messages.length, 2)
  assert.equal(state.draft, '')
})

test('changing chats during a turn never moves the reply or auto-sends pending work', async t => {
  const { state, chats, change, open } = await setup(t)
  const id = state.chatId
  const reply = chats.begin('One', {})
  change('queue', { text: 'Later' })
  assert.throws(() => change('delete'))
  change('new')
  assert.throws(() => chats.begin('Two', {}))
  reply.parts.push({ text: 'Complete' })
  chats.finish(reply)
  assert.deepEqual(state.messages, [])
  change('open', { id })
  assert.equal(state.queue[0].paused, true)
  assert.equal(state.messages.at(-1).parts[0].text, 'Complete')
  change('unqueue', { messageId: state.queue[0].id })
  chats.begin('Interrupted turn', {})
  change('queue', { text: 'Paused on restart' })
  const reopened = open()
  assert.match(reopened.state.messages.at(-1).error, /session ended/)
  assert.equal(reopened.state.queue[0].paused, true)
  assert.equal(reopened.state.status, 'idle')
})

test('only available models and supported reasoning levels can be sent', () => {
  assert.deepEqual(modelOptions(models, 'first'), { model: 'first', effort: 'low' })
  assert.throws(() => modelOptions(models, 'other', 'high'))
  assert.throws(() => modelOptions(models, 'first', 'max'))
  assert.throws(() => modelOptions(models, undefined, 'low'))
  assert.deepEqual(modelOptions([], undefined), {})
})

test('rehydration excludes command logs, commentary and incomplete answers, and bounds replay', () => {
  const messages = [{ role: 'user', text: 'earlier' },
    { role: 'assistant', commands: [{ command: 'example' }], parts: [{ phase: 'commentary', text: 'note' }, { text: 'answer' }] },
    { role: 'assistant', text: 'partial', error: 'interrupted' }]
  assert.deepEqual(recentContext(messages, 6), [{ role: 'assistant', text: 'answer' }])
})

test('Codex catalog follows pagination, filters hidden models and forwards options per chat', { skip: process.platform === 'win32' }, async t => {
  const { dir } = await setup(t)
  const executable = join(dir, 'server.cjs')
  const log = join(dir, 'turns')
  await writeFile(executable, '#!/usr/bin/env node\n' + String.raw`
    let n = 0
    const send = m => console.log(JSON.stringify(m))
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method, params } = JSON.parse(line)
      if (id === undefined) return
      if (method === 'model/list') {
        const model = params.cursor || 'first'
        return send({ id, result: { data: [{ model, defaultReasoningEffort: 'high', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] },
          { model: 'hidden', hidden: true }], nextCursor: params.cursor ? null : 'second' } })
      }
      if (method === 'thread/start') n++
      send({ id, result: { thread: { id: String(n) }, turn: { id: 'turn' }, account: { type: 'chatgpt' } } })
      if (method !== 'turn/start') return
      require('node:fs').appendFileSync(__dirname + '/turns', JSON.stringify(params) + '\n')
      send({ method: 'item/started', params: { threadId: params.threadId, item: {
        type: 'commandExecution', id: 'cmd', command: 'cat inventory.mjs', status: 'inProgress',
        commandActions: [{ type: 'read', name: 'inventory.mjs' }],
      } } })
      send({ method: 'turn/completed', params: { threadId: params.threadId, turn: { status: 'completed' } } })
    })
  `, { mode: 0o700 })
  const previous = process.env.RUNFACET_CODEX
  process.env.RUNFACET_CODEX = executable
  const codex = new Codex()
  t.after(() => {
    codex.close()
    if (previous) process.env.RUNFACET_CODEX = previous
    else delete process.env.RUNFACET_CODEX
  })
  const list = await codex.models()
  assert.deepEqual(list.map(m => m.id), ['first', 'second'])
  const updates = []
  const ask = (chatId, model) => codex.ask({ root: dir, kind: 'local' }, 'Question', {}, event => updates.push(event), () => {}, {
    chatId, model, effort: 'high', history: [{ role: 'user', text: 'Previous question' }],
  })
  await ask('a', 'first')
  assert.equal(updates.find(event => event.type === 'command')?.kind, 'read')
  await ask('b', 'first')
  await ask('a', 'second')
  const turns = (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse)
  assert.deepEqual(turns.map(t => t.threadId), ['1', '2', '1'])
  assert.equal(turns[2].model, 'second')
  assert.equal(turns[2].effort, 'high')
  assert.match(turns[0].input[0].text, /Previous question/)
  assert.doesNotMatch(turns[2].input[0].text, /Previous question/)
  assert.deepEqual(turns[2].sandboxPolicy, { type: 'readOnly', networkAccess: false })
})

test('archived and oversized drafts keep their queued text until a successful move', async t => {
  const { state, chats, change, open } = await setup(t)
  const id = state.chatId
  const reply = chats.begin('Question', {})
  change('queue', { text: 'Check the result' })
  reply.error = 'Investigation stopped.'
  chats.finish(reply)
  const messageId = state.queue[0].id
  change('archive')
  change('open', { id })
  assert.throws(() => change('move-to-draft', { messageId }), /restore/)
  assert.throws(() => change('unqueue', { messageId }), /restore/)
  change('archive')
  change('draft', { text: 'a'.repeat(32000) })
  assert.throws(() => change('move-to-draft', { messageId }), /Clear some/)
  assert.equal(state.queue.length, 1)
  change('draft', { text: 'First' })
  change('move-to-draft', { messageId })
  assert.throws(() => change('move-to-draft', { messageId }), /already left/)
  const reopened = open()
  assert.equal(reopened.state.draft, 'First\n\nCheck the result')
  assert.deepEqual(reopened.state.queue, [])
})

test('reopening restores the last viewed conversation even when a newer reply exists', async t => {
  const { state, chats, change, open } = await setup(t)
  chats.finish(chats.begin('Older conversation', {}))
  const older = state.chatId
  change('new')
  const newer = state.chatId
  const reply = chats.begin('Newer conversation', {})
  change('open', { id: older })
  chats.finish(reply)
  change('draft', { text: 'Unsent question' })
  chats.flush()
  const resumed = open()
  assert.equal(resumed.state.chatId, older)
  assert.equal(resumed.state.draft, 'Unsent question')
  resumed.change('archive')
  resumed.chats.flush()
  assert.equal(open().state.chatId, newer)
})

test('inline edits keep the chat and draft, with alternate continuations after restart', async t => {
  const { state, chats, change, open } = await setup(t)
  const id = state.chatId
  const ask = (text, editId) => {
    const reply = chats.begin(text, {}, editId)
    reply.parts.push({ text: 'Answer to ' + text })
    chats.finish(reply)
  }
  ask('First')
  ask('Second')
  const second = state.messages[2].id
  ask('Third')
  change('draft', { text: 'Correction' })
  ask('Correction', second)
  assert.equal(state.chatId, id)
  assert.equal(state.chats.length, 1)
  assert.equal(state.draft, 'Correction')
  assert.deepEqual(state.chatVersions[second], { index: 1, count: 2 })
  assert.deepEqual(recentContext(state.messages).map(m => m.text), ['First', 'Answer to First', 'Correction', 'Answer to Correction'])
  change('version', { messageId: second, version: 0 })
  assert.equal(state.messages[4].text, 'Third')
  ask('Another correction', second)
  const resumed = open()
  assert.equal(resumed.state.chatId, id)
  assert.deepEqual(resumed.state.chatVersions[second], { index: 2, count: 3 })
  resumed.change('version', { messageId: second, version: 1 })
  assert.equal(resumed.state.messages[2].text, 'Correction')
  assert.equal(resumed.state.draft, 'Correction')
  assert.throws(() => resumed.change('version', { messageId: second, version: 20 }))
  assert.throws(() => resumed.chats.begin('Invalid', {}, resumed.state.messages[1].id))
  const reply = resumed.chats.begin('New turn', {})
  assert.throws(() => resumed.change('version', { messageId: second, version: 0 }))
  assert.throws(() => resumed.chats.begin('Busy', {}, second))
  resumed.chats.finish(reply)
  resumed.change('archive')
  resumed.change('open', { id })
  assert.throws(() => resumed.chats.begin('Archived', {}, second))
})
