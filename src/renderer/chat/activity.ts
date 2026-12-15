import type { Command, Reply } from '../../shared/workspace.js'
import type { ChatActions } from './markdown.js'
import { el, icon } from '../dom.js'
import { renderMarkdown } from './markdown.js'

function duration(ms: number) {
  const seconds = Math.floor(ms / 1000)
  if (!seconds) return 'less than 1s'
  return seconds < 60 ? seconds + 's' : Math.floor(seconds / 60) + 'm ' + seconds % 60 + 's'
}

const commandKinds: Record<string, [string, string]> = {
  read: ['Reading file', 'book'],
  search: ['Searching files', 'search'],
  listFiles: ['Listing files', 'folder'],
}

function commandRow(command: Command, active: boolean) {
  const running = command.status === 'inProgress'
  const exit = command.exitCode
  const result = Number.isInteger(exit) ? 'Exit ' + exit : running ? (active ? 'Running' : 'Stopped') : command.status
  return el('div', 'command-row', icon(commandKinds[command.kind ?? '']?.[1] ?? 'terminal'), el('code', '', command.command),
    el('span', exit === 0 ? 'success' : exit || command.status === 'failed' ? 'failure' : '', result))
}

// Keep the disclosure, focus and animation timeline alive across streamed deltas.
export function activity(started: number, actions: ChatActions, modelName?: string) {
  const label = el('span', 'activity-label')
  const count = el('span', 'activity-count')
  const elapsed = el('time')
  elapsed.setAttribute('aria-hidden', 'true')
  const symbol = el('span', 'activity-icon')
  const summary = el('summary', '', symbol, label, count, elapsed, icon('right'))
  const feed = el('div', 'activity-feed')
  const element = el('details', 'message-activity', summary, feed)
  let feedKey: string

  function tick() {
    const seconds = Math.max(0, Math.floor((Date.now() - started) / 1000))
    const time = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
    if (elapsed.textContent !== time) elapsed.textContent = time
  }

  function update(message: Reply, active: boolean, status: string) {
    const parts = message.parts ?? []
    const comments = parts.filter(part => part.phase === 'commentary' && part.text)
    const commands = message.commands ?? []
    const running = commands.findLast(command => command.status === 'inProgress')
    const writing = parts.some(part => part.text && part.phase !== 'commentary')
    const [action, glyph] = commandKinds[running?.kind ?? ''] ?? ['Running command', 'terminal']
    const stage = status === 'preparing' ? 'Preparing checkout' : running ? action :
      writing ? 'Writing reply' : status === 'working' || comments.length || commands.length ? 'Working' : 'Thinking'
    const result = message.finished ? 'Worked for ' + duration(message.finished - started) : 'Activity'
    const title = active ? stage : result
    if (label.textContent !== title) {
      label.textContent = title
      symbol.replaceChildren()
      if (active && running) symbol.append(icon(glyph))
    }
    element.classList.toggle('live', active)
    elapsed.hidden = !active
    if (active) tick()

    const key = JSON.stringify([active, comments, commands])
    if (feedKey === key) return
    feedKey = key
    count.textContent = commands.length ? commands.length + (commands.length === 1 ? ' command' : ' commands') : ''
    const entries = [...comments, ...commands].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    const effort = message.effort === 'xhigh' ? 'extra high' : message.effort
    const metadata = [modelName, effort && effort[0].toUpperCase() + effort.slice(1)].filter(Boolean).join(' · ')
    feed.replaceChildren(...entries.map(entry => 'text' in entry
      ? renderMarkdown(entry.text, actions) : commandRow(entry, active)))
    if (!entries.length && active) feed.append(el('span', '', 'Waiting for activity…'))
    if (!entries.length && !active && !metadata) feed.append(el('span', '', new Date(started).toLocaleString()))
    if (metadata) feed.append(el('small', '', metadata))
  }
  return { element, update, tick }
}
