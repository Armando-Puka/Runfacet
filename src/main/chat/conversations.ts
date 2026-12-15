import type { Investigation, Message, Model, Queued, Reply, Settings } from '../../shared/workspace.js'
import type { ChatChange } from '../../shared/bridge.js'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

interface Conversation {
  id: string
  title: string
  draft: string
  updated: number
  messages: Message[]
  versions?: Record<string, (Message[] | null)[]>
  settings: Settings
  queue: Queued[]
  pinned?: boolean
  archived?: boolean
}

export function messageText(message: Message) {
  if (message.role === 'user') return message.text
  return [message.text, ...(message.parts ?? []).filter(p => p.phase !== 'commentary').map(p => p.text)]
    .filter(Boolean).join('\n\n')
}

// Only a new ephemeral Codex session needs a transcript. Never replay commands or tool calls.
export function recentContext(messages: Message[], limit = 60_000) {
  const history = []
  for (const message of messages.slice().reverse()) {
    if (limit <= 0) break
    const text = messageText(message)
    if (!text || message.role === 'assistant' && message.error) continue
    history.unshift({ role: message.role, text: text.slice(-limit) })
    limit -= text.length
  }
  return history
}

export function modelOptions(models: Model[], model?: string, effort?: string) {
  if (!model && !effort) return {}
  const entry = models.find(item => item.id === model)
  if (!entry) throw new Error('Choose an available Codex model.')
  if (effort && !entry.efforts.some(item => item.id === effort)) throw new Error('Choose a supported reasoning effort.')
  return { model, effort: effort || entry.defaultEffort }
}

function promptIndex(record: Conversation, messageId: string) {
  const index = record.messages.findIndex(message => message.id === messageId && message.role === 'user')
  if (index < 0) throw new Error('This message is no longer available.')
  return index
}

// Each prompt keeps alternate continuations. The selected slot is null because
// that continuation already lives in messages and can keep growing there.
function changeVersion(record: Conversation, messageId: string, version?: number) {
  const index = promptIndex(record, messageId)
  const versions = record.versions?.[messageId] ?? [null]
  const current = versions.indexOf(null)
  const editing = version === undefined
  const target = editing ? versions.length : version
  if (current < 0 || (!editing && (!Number.isInteger(target) || versions[target]?.[0]?.id !== messageId))) {
    throw new Error('This message version is unavailable.')
  }
  const continuation = editing ? [] : versions[target]!
  versions[current] = record.messages.slice(index)
  versions[target] = null
  record.versions ??= {}
  record.versions[messageId] = versions
  record.messages = record.messages.slice(0, index).concat(continuation)
}

function validMessages(messages: unknown) {
  return Array.isArray(messages) && messages.every(m => m?.role === 'user' ? typeof m.text === 'string' :
    m?.role === 'assistant' && Array.isArray(m.parts) && Array.isArray(m.commands))
}

function validVersions(versions: unknown = {}) {
  return versions && typeof versions === 'object' && !Array.isArray(versions) &&
    Object.entries(versions).every(([id, slots]) => Array.isArray(slots) && slots.filter(slot => slot === null).length === 1 &&
      slots.every(slot => slot === null || validMessages(slot) && slot[0]?.id === id && slot[0].role === 'user'))
}

function blank(settings: Settings): Conversation {
  return { id: randomUUID(), title: '', draft: '', messages: [], queue: [], updated: Date.now(), settings }
}

export class Conversations {
  #records = new Map<string, Conversation>()
  #directory
  #state
  #pending = new Map<string, NodeJS.Timeout>()

  constructor(state: Investigation, directory: string) {
    this.#state = state
    this.#directory = join(directory, state.repo.id)
    try {
      for (const file of readdirSync(this.#directory)) {
        if (!/^[a-f0-9-]{36}\.json$/.test(file)) continue
        try {
          const record: Conversation = JSON.parse(readFileSync(join(this.#directory, file), 'utf8'))
          if (record.id + '.json' !== file || !validMessages(record.messages) || !Array.isArray(record.queue) ||
              typeof record.draft !== 'string' || typeof record.title !== 'string' || !record.settings ||
              !validVersions(record.versions)) throw new Error()
          for (const queued of record.queue) queued.paused = true
          const last = record.messages.at(-1)
          if (last?.role === 'assistant' && !last.finished) last.error = 'The previous session ended before this reply finished.'
          this.#records.set(record.id, record)
        } catch { state.chatWarning = 'A damaged chat could not be loaded.' }
      }
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) state.chatWarning = 'Could not read chat history.'
    }
    const latest = [...this.#records.values()].filter(item => !item.archived && (item.messages.length || item.title || item.draft || item.settings.model)).sort((a, b) => b.updated - a.updated)[0]
    let lastViewed
    try {
      lastViewed = this.#records.get(readFileSync(join(this.#directory, 'active-chat'), 'utf8'))
    } catch { /* Older workspaces only have the conversation files. */ }
    this.select(lastViewed && !lastViewed.archived ? lastViewed : latest ?? blank({}))
  }

  get(id = this.#state.chatId) {
    const item = this.#records.get(id)
    if (!item) throw new Error('This chat is no longer available.')
    return item
  }

  #sync() {
    const state = this.#state
    const { messages, settings, draft, queue, archived, versions = {} } = this.get()
    state.chatVersions = Object.fromEntries(messages.filter(m => versions[m.id]).map(({ id }) =>
      [id, { index: versions[id].indexOf(null), count: versions[id].length }]))
    Object.assign(state, { messages, settings, draft, queue, archived: !!archived })
    state.chats = [...this.#records.values()].filter(item => item.messages.length || item.draft || item.title)
      .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.updated - a.updated)
      .map(item => ({ id: item.id, title: item.title || 'Draft', updated: item.updated, pinned: item.pinned,
        archived: item.archived, hasDraft: !!item.draft, queued: item.queue.length }))
  }

  select(record: Conversation) {
    this.#records.set(record.id, record)
    this.#state.chatId = record.id
    this.#sync()
  }

  save(record: Conversation, delay = false) {
    this.#sync()
    clearTimeout(this.#pending.get(record.id))
    if (delay) {
      this.#pending.set(record.id, setTimeout(() => this.save(record), 300))
      return
    }
    this.#pending.delete(record.id)
    const path = join(this.#directory, record.id + '.json')
    try {
      mkdirSync(this.#directory, { recursive: true, mode: 0o700 })
      writeFileSync(path + '.tmp', JSON.stringify(record), { mode: 0o600 })
      renameSync(path + '.tmp', path)
    } catch { this.#state.chatWarning = 'Could not save chat history. Check disk space and permissions.' }
  }

  flush() {
    for (const id of this.#pending.keys()) this.save(this.get(id))
    if (this.#state.runningChat) this.save(this.get(this.#state.runningChat))
    const active = this.get()
    if (active.archived || !(active.messages.length || active.title || active.draft)) return
    const file = join(this.#directory, 'active-chat')
    try {
      writeFileSync(file + '.tmp', active.id, { mode: 0o600 })
      renameSync(file + '.tmp', file)
    } catch { this.#state.chatWarning = 'Could not save the last open chat.' }
  }

  begin(text: string, settings: Settings, editId?: string) {
    const record = this.get()
    if (record.archived) throw new Error('Restore this chat before sending a message.')
    if (this.#state.runningChat) throw new Error('Another investigation is running.')
    if (editId !== undefined) {
      if (typeof text !== 'string' || !text.trim() || text.length > 32000) throw new Error('Enter a message of up to 32,000 characters.')
      changeVersion(record, editId)
    }
    const started = Date.now()
    const reply: Reply = { id: randomUUID(), role: 'assistant', started, parts: [], commands: [], mapIds: [], ...settings }
    if (!record.title) record.title = text.replace(/\s+/g, ' ').slice(0, 82)
    record.updated = started
    if (editId === undefined && record.draft.trim() === text) record.draft = ''
    record.settings = settings
    record.messages.push({ id: editId ?? randomUUID(), role: 'user', text, started }, reply)
    this.#state.runningChat = record.id
    this.save(record)
    return reply
  }

  finish(reply: Reply) {
    if (!this.#state.runningChat) throw new Error('No investigation is running.')
    const record = this.get(this.#state.runningChat)
    reply.finished = Date.now()
    record.updated = reply.finished
    if (reply.error || record.id !== this.#state.chatId) {
      for (const task of record.queue) task.paused = true
    }
    this.#state.runningChat = null
    this.#state.status = 'idle'
    this.save(record)
    return record
  }

  search(query: string) {
    const needle = String(query).toLowerCase()
    return this.#state.chats.flatMap(chat => {
      const record = this.get(chat.id)
      const found = [chat.title, record.draft, ...record.messages.map(messageText)].find(text => text.toLowerCase().includes(needle))
      if (!found) return []
      const offset = Math.max(0, found.toLowerCase().indexOf(needle) - 38)
      return [{ ...chat, snippet: found === chat.title ? '' : found.slice(offset, offset + 130) }]
    })
  }

  change({ op, id, text, messageId, model, effort, version }: ChatChange) {
    const state = this.#state
    const item = this.get(id)
    if (id === state.runningChat && ['archive', 'delete'].includes(op)) throw new Error('Stop the investigation first.')
    switch (op) {
      case 'new':
        if (item.messages.length || item.draft || item.title) this.select(blank(item.settings))
        return
      case 'open': return this.select(item)
      case 'pin': item.pinned = !item.pinned; break
      case 'archive': item.archived = !item.archived; break
      case 'delete':
        try { unlinkSync(join(this.#directory, item.id + '.json')) }
        catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error }
        clearTimeout(this.#pending.get(item.id))
        this.#pending.delete(item.id)
        this.#records.delete(item.id)
        if (state.chatId === id) this.select(blank(item.settings))
        else this.#sync()
        return
      case 'rename':
        if (typeof text !== 'string' || !text.trim() || text.length > 100) throw new Error('Enter a chat title of 1–100 characters.')
        item.title = text.trim()
        break
      case 'draft':
        if (typeof text !== 'string' || text.length > 32000 || item.archived) throw new Error('Invalid draft.')
        if (!item.messages.length && !item.draft.trim()) item.updated = Date.now()
        item.draft = text
        return this.save(item, true)
      case 'settings': item.settings = modelOptions(state.models, model, effort); break
      case 'version':
        if (id !== state.chatId || state.runningChat || !messageId || !Number.isInteger(version)) throw new Error('Cannot switch versions right now.')
        changeVersion(item, messageId, version)
        break
      case 'fork': {
        const index = item.messages.findIndex(m => m.id === messageId)
        const target = item.messages[index]
        if (!target || (target.role === 'assistant' && !target.finished)) throw new Error('Choose a completed message.')
        const fork = blank(item.settings)
        fork.title = ('Fork · ' + item.title).slice(0, 100)
        const edit = target.role === 'user'
        fork.messages = structuredClone(item.messages.slice(0, index + (edit ? 0 : 1)))
        if (edit) fork.draft = target.text
        this.select(fork)
        return this.save(fork)
      }
      case 'queue':
        if (state.runningChat !== id || item.queue.length >= 10 || typeof text !== 'string' || !text.trim() || text.length > 32000) {
          throw new Error('Queue up to ten follow-ups while Codex is working.')
        }
        item.queue.push({ id: randomUUID(), text: text.trim(), settings: item.settings })
        if (item.draft === text) item.draft = ''
        break
      case 'move-to-draft':
      case 'unqueue': {
        if (item.archived || state.chatId !== id) throw new Error('Open and restore this chat before editing its queue.')
        const task = item.queue.find(task => task.id === messageId)
        if (!task) throw new Error('This follow-up has already left the queue.')
        if (op === 'move-to-draft') {
          const draft = item.draft ? item.draft + '\n\n' + task.text : task.text
          if (draft.length > 32000) throw new Error('Clear some draft text first.')
          item.draft = draft
        }
        item.queue = item.queue.filter(task => task.id !== messageId)
        break
      }
      default: throw new Error('Unknown chat action.')
    }
    this.save(item)
    if (op === 'archive' && item.archived && state.chatId === id) this.select(blank(item.settings))
  }
}
