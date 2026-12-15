import type { Act } from '../../shared/bridge.js'
import type { Investigation, Message, Prompt } from '../../shared/workspace.js'
import type { ChatActions } from './markdown.js'
import { button, copyButton, el, icon } from '../dom.js'
import { clock } from './chat-controls.js'
import { renderMarkdown } from './markdown.js'
import { activity } from './activity.js'

interface Row {
  element: HTMLElement
  body: HTMLElement
  content: HTMLElement
  key?: string
  contentKey?: string
  log?: ReturnType<typeof activity>
}

export function transcript(act: Act, actions: ChatActions, insert: (text: string) => void, onEdit: (editing: boolean) => void) {
  const thread = el('div', 'thread')
  thread.setAttribute('aria-label', 'Codex conversation')
  thread.setAttribute('role', 'log')
  thread.tabIndex = 0
  const jump = button('Jump to latest', () => { thread.scrollTop = thread.scrollHeight }, { icon: 'jump', only: true, className: 'jump' })
  jump.hidden = true
  const frame = el('div', 'thread-frame', thread, jump)
  const input = el('input')
  input.type = 'search'
  input.placeholder = 'Find in chat'
  input.setAttribute('aria-label', input.placeholder)
  const count = el('small', 'muted')
  let matches: Range[] = [], index = 0, chatId: string
  const rendered = new Map<string, Row>()
  const positions = new Map<string, number>()
  let pendingSearch: { id: string; query: string } | null
  function find(step = 0) {
    if (!step) {
      matches = []
      const query = input.value.trim().toLowerCase()
      if (query) {
        const nodes = document.createTreeWalker(thread, NodeFilter.SHOW_TEXT)
        while (nodes.nextNode()) {
          const node = nodes.currentNode
          if (!(node instanceof Text) || !node.parentElement?.closest('.markdown, .command-row, .message-error')) continue
          const text = node.data.toLowerCase()
          let at = text.indexOf(query)
          while (at !== -1) {
            const range = new Range()
            range.setStart(node, at)
            range.setEnd(node, at + query.length)
            matches.push(range)
            at = text.indexOf(query, at + query.length)
          }
        }
      }
      index = 0
    } else if (matches.length) index = (index + step + matches.length) % matches.length
    const active = matches[index]
    count.textContent = input.value ? (active ? index + 1 + ' / ' + matches.length : 'No matches') : ''
    CSS.highlights.delete('match')
    CSS.highlights.delete('active-match')
    if (active) {
      follow = false
      const all = new Highlight()
      for (const range of matches) all.add(range)
      CSS.highlights.set('match', all)
      CSS.highlights.set('active-match', new Highlight(active))
      const target = active.startContainer.parentElement
      const details = target?.closest('details')
      if (details) details.open = true
      thread.scrollTop += active.getBoundingClientRect().top - thread.getBoundingClientRect().top - thread.clientHeight / 2
      updateFollow()
    }
  }
  function closeFind() {
    finder.hidden = true
    input.value = ''
    find()
  }
  const finder = el('div', 'finder', icon('search'), input, count,
    button('Previous match', () => find(-1), { icon: 'up', only: true }),
    button('Next match', () => find(1), { icon: 'down', only: true }),
    button('Close find', closeFind, { icon: 'cross', only: true }))
  finder.hidden = true
  input.oninput = () => find()
  finder.onkeydown = event => {
    if (event.key === 'Escape') closeFind()
    if (event.key === 'Enter' && event.target === input) find(event.shiftKey ? -1 : 1)
  }
  function locate() {
    if (!pendingSearch || pendingSearch.id !== chatId) return
    const { query } = pendingSearch
    pendingSearch = null
    input.value = query
    find()
    finder.hidden = matches.length === 0
  }
  document.addEventListener('locate-message', event => {
    pendingSearch = event.detail
    if (pendingSearch.id === chatId) requestAnimationFrame(locate)
  })
  document.addEventListener('find-chat', () => {
    if (frame.closest<HTMLElement>('.panel')?.hidden) return
    if (!finder.hidden) return closeFind()
    finder.hidden = false
    input.focus()
    input.select()
  })

  let editor: { element: HTMLElement; close(): void } | null, restoreVersion: string | null
  function editMessage(element: HTMLElement, message: Prompt) {
    if (editor || thread.matches('.busy, .read-only')) return
    const field = el('textarea')
    field.setAttribute('aria-label', 'Edit message')
    field.maxLength = 32000
    field.value = message.text
    const send = button('Save and send', null, { type: 'submit', className: 'primary' })
    const cancel = button('Cancel', () => close(true))
    const form = el('form', 'message-editor', field,
      el('div', '', el('small', 'muted', 'The original stays available in this chat.'), cancel, send))
    function close(refocus = false) {
      form.remove()
      element.classList.remove('editing')
      thread.classList.remove('editing-message')
      if (editor?.element === element) {
        editor = null
        onEdit(false)
      }
      if (refocus) element.querySelector<HTMLElement>('.edit-message')?.focus({ preventScroll: true })
    }
    const validate = () => { send.disabled = !field.value.trim() || field.value.trim() === message.text }
    field.oninput = validate
    validate()
    form.onkeydown = event => {
      if (event.isComposing) return
      if (event.key === 'Escape') {
        event.stopPropagation()
        close(true)
      }
      if (event.target === field && event.key === 'Enter' && !event.shiftKey && !event.altKey) {
        event.preventDefault()
        if (!send.disabled) form.requestSubmit()
      }
    }
    form.onsubmit = async event => {
      event.preventDefault()
      if (send.disabled) return
      send.disabled = cancel.disabled = field.readOnly = true
      const ok = await act('ask', { chatId, editId: message.id, text: field.value })
      if (ok) {
        if (editor?.element === element) {
          follow = true
          close()
        }
      } else send.disabled = cancel.disabled = field.readOnly = false
    }
    editor = { element, close }
    onEdit(true)
    element.classList.add('editing')
    thread.classList.add('editing-message')
    element.append(form)
    field.focus({ preventScroll: true })
    field.setSelectionRange(field.value.length, field.value.length)
    form.scrollIntoView({ block: 'nearest' })
  }

  function versions(messageId: string, { index, count }: { index: number; count: number }) {
    const switchTo = async (version: number) => {
      restoreVersion = messageId
      if (!await act('chat', { op: 'version', id: chatId, messageId, version })) restoreVersion = null
    }
    return el('span', 'versions',
      button('Previous version', () => switchTo(index - 1), { icon: 'left', only: true, disabled: index === 0 }),
      el('span', '', (index + 1) + ' / ' + count),
      button('Next version', () => switchTo(index + 1), { icon: 'right', only: true, disabled: index === count - 1 }))
  }

  function controls(message: Message, state: Investigation, text: string, element: HTMLElement) {
    const user = message.role === 'user'
    const version = state.chatVersions?.[message.id]
    const edit = user ? button('Edit message', () => editMessage(element, message),
      { icon: 'edit', only: true, className: 'edit-message' }) : null
    const fork = button('Fork from here', () =>
      act('chat', { op: 'fork', id: chatId, messageId: message.id }), { icon: 'fork', only: true })
    const time = el('time', '', clock(message.started))
    time.dataset.tooltip = [new Date(message.started).toLocaleString(), ...(user ? [] : [message.model, message.effort])].filter(Boolean).join(' · ')
    const previous = !user && state.messages[state.messages.indexOf(message) - 1]
    const retry = previous && previous.role === 'user' && !user && !message.experiment ?
      button('Ask again in this chat', () => act('ask', { text: previous.text, chatId }), { icon: 'retry', only: true, className: 'retry' }) : null
    const quote = !user && text ? button('Quote in reply', () => {
      const selection = getSelection()
      const selected = selection && element.contains(selection.anchorNode) && element.contains(selection.focusNode) && selection.toString()
      insert((selected || text).split('\n').map(line => '> ' + line).join('\n') + '\n\n')
    }, { icon: 'quote', only: true, className: 'quote' }) : null
    if (quote) quote.onmousedown = event => event.preventDefault()
    return el('footer', 'message-actions', version ? versions(message.id, version) : null,
      text ? copyButton('Copy message as Markdown', text, actions) : null, edit,
      !user && message.finished ? fork : null, quote, retry, el('span', 'spacer'), time)
  }

  function row(message: Message, state: Investigation, active: boolean, animate: boolean) {
    const user = message.role === 'user'
    const reply = user ? undefined : message
    const resources = (reply?.mapIds ?? []).map(id => state.maps.find(map => map.id === id)).filter(map => !!map)
    const key = JSON.stringify([message, state.chatVersions?.[message.id], resources.length, active && state.status])
    let entry = rendered.get(message.id)
    if (entry?.key === key) return entry.element
    if (!entry) {
      const content = el('div', 'message-content')
      const body = el('div', 'message-body', content)
      const element = el('article', 'message ' + message.role, body)
      element.setAttribute('aria-label', user ? 'You' : 'Codex')
      if (animate) element.classList.add('arriving')
      entry = { element, body, content }
      rendered.set(message.id, entry)
    }
    const { element, body, content } = entry
    entry.key = key
    const parts = reply?.parts ?? []
    if (!user && (active || message.finished || message.commands?.length || parts.some(p => p.phase === 'commentary' && p.text))) {
      if (!entry.log) {
        const modelName = state.models.find(item => item.id === message.model)?.name ?? message.model
        entry.log = activity(message.started, actions, modelName)
        body.prepend(entry.log.element)
      }
      entry.log.update(message, active, state.status)
    }
    const answers = [message.text, ...parts.filter(p => p.phase !== 'commentary').map(p => p.text)].filter((answer): answer is string => !!answer)
    const text = answers.join('\n\n')
    const contentKey = JSON.stringify([answers, reply?.error, resources.length, reply?.experiment])
    if (entry.contentKey !== contentKey) {
      entry.contentKey = contentKey
      if (!content.childElementCount && animate && !user && text) content.classList.add('arriving')
      const stopped = reply?.error === 'Investigation stopped.'
      content.replaceChildren(...answers.map(answer => renderMarkdown(answer, actions)))
      if (reply?.error) content.append(el('p', stopped ? 'message-stopped' : 'message-error', reply?.error))
      for (const map of resources) content.append(button('Open map · ' + map.title, () => act('map', { id: map.id }),
        { icon: 'map', className: 'result-map' }))
      if (reply?.experiment) content.append(button('Open experiment', () => act('open-experiment', { id: reply.experiment! }),
        { icon: 'flask', className: 'result-map' }))
    }
    if (!active) {
      element.querySelector('footer')?.remove()
      element.append(controls(message, state, text, element))
    }
    return element
  }

  let ticker: ReturnType<typeof setInterval>, ticking: Row['log']
  const atEnd = () => thread.scrollHeight - thread.clientHeight - thread.scrollTop < 62
  let follow = true
  function updateFollow() {
    if (!thread.clientHeight) return
    follow = atEnd()
    jump.hidden = follow
  }
  thread.onscroll = updateFollow
  new ResizeObserver(() => {
    if (follow) thread.scrollTop = thread.scrollHeight
    updateFollow()
  }).observe(thread)

  function render(state: Investigation) {
    const switched = chatId !== state.chatId
    if (editor && (switched || state.runningChat || state.archived)) editor.close()
    if (switched) {
      if (chatId && !follow) positions.set(chatId, thread.scrollTop)
      else positions.delete(chatId)
      closeFind()
      chatId = state.chatId
      restoreVersion = null
      rendered.clear()
      thread.replaceChildren()
      follow = !positions.has(chatId)
      jump.hidden = follow
    }
    frame.hidden = !state.messages.length
    const rows = []
    const last = state.messages.at(-1)
    const busy = !!state.runningChat && state.runningChat === chatId
    thread.setAttribute('aria-busy', String(busy))
    thread.classList.toggle('read-only', state.archived)
    thread.classList.toggle('busy', !!state.runningChat)
    for (const message of state.messages) {
      rows.push(row(message, state, busy && message === last && message.role === 'assistant', !switched))
    }
    const log = busy && last ? rendered.get(last.id)?.log : undefined
    if (ticking !== log) {
      clearInterval(ticker)
      ticking = log
      if (log) ticker = setInterval(log.tick, 1000)
    }
    rows.forEach((element, i) => {
      if (thread.children[i] !== element) {
        if (thread.children[i]) thread.children[i].replaceWith(element)
        else thread.append(element)
      }
    })
    while (thread.children.length > rows.length) thread.lastChild?.remove()
    if (rendered.size > rows.length) {
      for (const [id, entry] of rendered) if (!entry.element.parentNode) rendered.delete(id)
    }
    if (restoreVersion) {
      const target = rendered.get(restoreVersion)?.element
      target?.scrollIntoView({ block: 'nearest' })
      target?.querySelector<HTMLElement>('.versions button:enabled')?.focus({ preventScroll: true })
      restoreVersion = null
      updateFollow()
    } else if (follow) thread.scrollTop = thread.scrollHeight
    else if (switched) thread.scrollTop = positions.get(chatId) ?? 0
    if (pendingSearch) locate()
    if (input.value && !finder.hidden && !matches.every(range => thread.contains(range.startContainer))) find()
  }
  return { frame, finder, render }
}
