import type { Act, Bridge, ChatChange, Report, Reveal } from '../../shared/bridge.js'
import type { ChatSummary, Investigation } from '../../shared/workspace.js'
import type { Option } from '../menu.js'
import { popup } from '../menu.js'
import { button, el, icon } from '../dom.js'

const mod = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl+'
const date = (timestamp: number) => new Date(timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
export const clock = (timestamp: number) => new Date(timestamp).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })

function modal(title: string) {
  const dialog = el('dialog', 'chat-dialog')
  dialog.setAttribute('aria-label', title)
  dialog.setAttribute('closedby', 'any')
  dialog.append(el('header', '', el('strong', '', title), el('span', 'spacer'),
    button('Close', () => dialog.close(), { icon: 'cross', only: true })))
  dialog.onclose = () => dialog.remove()
  document.body.append(dialog)
  return dialog
}

export function chatNavigation(api: Bridge, act: Act, navigate: Reveal, report: Report) {
  let state: Investigation, key: string
  const list = el('section', 'chats')
  const start = button('New chat', () => change('new'), { icon: 'newChat', className: 'nav-item quick' })
  const find = button('Search chats', () => search(), { icon: 'search', className: 'nav-item quick' })
  start.append(el('kbd', '', mod + ' N'))
  find.append(el('kbd', '', mod + ' K'))
  const title = button('', () => search(), { className: 'chat-title' })
  const more = button('Chat actions', () => menu(more, state.chats.find(chat => chat.id === state.chatId)), { icon: 'more', only: true })
  more.setAttribute('aria-haspopup', 'menu')
  more.setAttribute('aria-expanded', 'false')
  const bar = el('div', 'chat-crumb', el('span', '', '/'), title)
  const findHere = button('Find in chat', () => document.dispatchEvent(new Event('find-chat')), { icon: 'search', only: true })
  findHere.dataset.shortcut = mod + 'F'
  const tools = el('div', 'chat-tools', findHere, more)

  function change(op: ChatChange['op'], id = state.chatId, extra: Partial<ChatChange> = {}) {
    if (['new', 'open', 'fork'].includes(op)) navigate('chat')
    return act('chat', { op, id, ...extra })
  }

  function confirm(chat: ChatSummary, op: 'rename' | 'delete') {
    const rename = op === 'rename'
    const dialog = modal(rename ? 'Rename chat' : 'Delete chat?')
    const field = el('input')
    field.value = chat.title
    field.setAttribute('aria-label', 'Chat title')
    field.maxLength = 100
    field.required = true
    const form = el('form', '', rename ? field : el('p', '', '“' + chat.title + '” and its messages will be deleted from this workspace. This cannot be undone.'),
      el('footer', '', button('Cancel', () => dialog.close()),
        button(rename ? 'Save' : 'Delete', null, { type: 'submit', className: rename ? 'primary' : 'danger' })))
    form.querySelector('button')!.type = 'button'
    form.onsubmit = event => {
      event.preventDefault()
      if (rename && !field.value.trim()) return
      void change(op, chat.id, { text: field.value })
      dialog.close()
    }
    dialog.append(form)
    dialog.showModal()
    if (rename) field.select()
  }

  function menu(anchor: HTMLElement, chat?: ChatSummary) {
    const commands: Option[] = [
      { label: 'New chat', glyph: 'newChat', run: () => change('new') },
      { label: 'Search chats', glyph: 'search', run: () => search() },
    ]
    if (chat) {
      const { id, pinned, archived } = chat
      const running = state.runningChat === id
      if (state.chatId === id && state.messages.length) {
        const last = state.messages.at(-1)!
        commands.push(
          { label: 'Fork chat', glyph: 'fork', disabled: running, run: () => change('fork', id, { messageId: last.id }) },
          { label: 'Copy chat as Markdown', glyph: 'copy', run: () => {
            const transcript = state.messages.map(m => '## ' + (m.role === 'user' ? 'You' : 'Codex') + '\n\n' +
              (m.role === 'user' ? m.text : m.text ?? m.parts.filter(p => p.phase !== 'commentary').map(p => p.text).join('\n\n'))).join('\n\n')
            api.copyText(transcript).catch(report)
          } })
      }
      commands.push(
        { label: 'Rename', glyph: 'edit', run: () => confirm(chat, 'rename') },
        { label: pinned ? 'Unpin' : 'Pin', glyph: pinned ? 'unpin' : 'pin', run: () => change('pin', id) },
        { label: archived ? 'Restore' : 'Archive', glyph: archived ? 'unarchive' : 'archive', disabled: running, run: () => change('archive', id) },
        { label: 'Delete', glyph: 'trash', disabled: running, danger: true, run: () => confirm(chat, 'delete') })
    }
    popup(anchor, commands, 'Chat actions')
  }

  function search(archived = false) {
    const dialog = modal('Search chats')
    const field = el('input')
    field.type = 'search'
    field.placeholder = 'Search titles and messages in ' + state.repo.title
    field.setAttribute('aria-label', 'Search titles and messages')
    const results = el('div', 'search-results')
    const tabs = el('div', 'chat-tabs')
    const filters = ['Chats', 'Archived'].map((name, i) => button(name, () => {
      archived = !!i
      field.focus()
      void update()
    }))
    tabs.append(...filters)
    dialog.append(field, tabs, results)
    let sequence = 0
    async function update() {
      filters.forEach((tab, i) => tab.setAttribute('aria-pressed', String(!!i === archived)))
      const current = ++sequence
      try {
        const rows = await api.searchChats(field.value.trim())
        if (current !== sequence) return
        results.replaceChildren(...rows.filter(row => !!row.archived === archived).map(chat => {
          const item = button('', () => {
            dialog.close()
            if (chat.snippet && field.value.trim()) {
              document.dispatchEvent(new CustomEvent('locate-message', {
                detail: { id: chat.id, query: field.value.trim() },
              }))
            }
            void change('open', chat.id)
          }, { icon: chat.pinned ? 'pin' : 'chat' })
          item.append(el('span', '', chat.title, chat.snippet ? el('small', '', chat.snippet) : null), el('time', '', date(chat.updated)))
          return item
        }))
        if (!results.children.length) results.append(el('p', 'muted', field.value ? 'No matching chats' : archived ? 'No archived chats' : 'No chats yet'))
      } catch (error) { results.textContent = error instanceof Error ? error.message : String(error) }
    }
    field.oninput = update
    dialog.onkeydown = event => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        dialog.close()
        return
      }
      const rows = [...results.querySelectorAll('button')]
      const i = rows.findIndex(row => row === document.activeElement)
      if (event.key === 'Enter' && document.activeElement === field) rows[0]?.click()
      if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
        event.preventDefault()
        if (event.key === 'ArrowDown') rows[i + 1]?.focus()
        else (rows[i - 1] ?? field).focus()
      }
    }
    dialog.showModal()
    field.focus()
    void update()
  }

  function render(next: Investigation) {
    state = next
    const signature = JSON.stringify([next.chatId, next.chats, next.runningChat])
    if (key === signature) return
    key = signature
    const current = state.chats.find(chat => chat.id === state.chatId)
    title.replaceChildren(el('span', '', current?.title ?? 'New chat'), icon('down'))
    title.dataset.tooltip = 'Switch chat'
    title.dataset.shortcut = mod + 'K'
    const chats = state.chats.filter(chat => !chat.archived)
    const shown = chats.slice(0, 12)
    if (current && !current.archived && !shown.includes(current)) shown.push(current)
    const heading = el('h2', '', 'Chats', button('Archived chats', () => search(true), { icon: 'archive', only: true }))
    list.replaceChildren(heading)
    for (const chat of shown) {
      const selected = chat.id === state.chatId
      const item = button('', () => change('open', chat.id), { icon: chat.pinned ? 'pin' : 'chat' })
      item.append(el('span', '', chat.title))
      item.dataset.tooltip = chat.title
      item.setAttribute('aria-current', String(selected))
      const extra = button('Actions for ' + chat.title, () => menu(extra, chat), { icon: 'more', only: true, tooltip: 'Chat actions' })
      extra.setAttribute('aria-haspopup', 'menu')
      extra.setAttribute('aria-expanded', 'false')
      const time = state.runningChat === chat.id ? 'Working' : chat.hasDraft ? 'Draft' :
        date(chat.updated) === date(Date.now()) ? clock(chat.updated) : date(chat.updated)
      list.append(el('div', 'chat-item', item, el('time', '', time), extra))
    }
    if (chats.length > 12) list.append(button('View all chats', () => search()))
    if (!chats.length) list.append(el('p', 'muted', 'No chats yet'))
  }

  document.addEventListener('search-chats', () => search())
  document.addEventListener('keydown', event => {
    if (document.querySelector('.detached') && !document.querySelector('.panel.chat')) return
    if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || document.querySelector('dialog[open]')) return
    const action = { n: () => change('new'), k: () => search(), f: () => { navigate('chat'); findHere.click() } }[event.key.toLowerCase()]
    if (action) { event.preventDefault(); action() }
  })
  return { start, find, list, bar, tools, render }
}
