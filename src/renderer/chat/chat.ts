import type { Investigation, Queued, Reply } from '../../shared/workspace.js'
import type { Act, ChatChange } from '../../shared/bridge.js'
import type { ChatActions } from './markdown.js'
import type { Option } from '../menu.js'
import { button, el, icon } from '../dom.js'
import { renderMarkdown } from './markdown.js'
import { picker, popup } from '../menu.js'
import { transcript } from './transcript.js'

const effortName = (id: string) => id === 'xhigh' ? 'Extra high' : id[0].toUpperCase() + id.slice(1)

export function chatDock(body: HTMLElement, act: Act, actions: ChatActions) {
  let state: Investigation, previewing = false, mode = 'explore', submitting = false, queueKey: string
  let cursor = 0, generation = 0, recall = -1, fileTimer: ReturnType<typeof setTimeout>
  let editingMessage = false
  const chat = transcript(act, actions, text => replace(text), editing => {
    editingMessage = editing
    refresh()
  })
  const welcome = el('div', 'welcome', icon('logo'), el('h1', '', 'What do you want to trace?'))
  const activity = el('div', 'chat-activity')
  activity.setAttribute('role', 'status')
  const status = el('div', 'chat-status')
  const queue = el('div', 'queued')
  const suggestions = el('nav', 'chat-suggestions')
  suggestions.setAttribute('aria-label', 'Suggested questions')
  const preview = el('div', 'prompt-preview')
  const input = el('textarea', 'prompt')
  input.setAttribute('aria-label', 'Ask Codex')
  input.maxLength = 32000
  input.rows = 1
  const send = button('Send question', null, { icon: 'send', only: true, className: 'primary', type: 'submit' })
  const stop = button('Stop investigation', () => act('stop'), { icon: 'stop', only: true, className: 'stop' })
  const plus = button('Add context and tools', tools, { icon: 'plus', only: true })
  const explore = picker('Execution mode', [
    ['explore', 'Explore', 'explore', 'Read the current checkout without changing files.'],
    ['experiment', 'New experiment', 'flask', 'Edit and test in a separate checkout.'],
  ], mode, value => { mode = value; refresh(); input.focus() }, 'mode')
  const folder = button('Show experiment folder', () => act('reveal-experiment'), { icon: 'open', className: 'mode-chip' })
  const usage = el('span', 'context-usage')
  const model = button('', models, { className: 'option-picker model' })
  const effort = button('', efforts, { className: 'option-picker effort' })
  const shortcut = /Mac/.test(navigator.platform) ? '⇧⌘' : 'Ctrl+Shift+'
  model.dataset.shortcut = shortcut + 'M'
  effort.dataset.shortcut = shortcut + 'E'
  send.dataset.shortcut = 'Enter'
  for (const anchor of [model, effort, plus]) {
    anchor.setAttribute('aria-haspopup', 'menu')
    anchor.setAttribute('aria-expanded', 'false')
  }
  model.setAttribute('aria-label', 'Codex model')
  effort.setAttribute('aria-label', 'Reasoning effort')
  const destination = el('small', 'composer-destination', 'Codex can edit and run tests in a separate checkout of the committed revision.')
  const edit = button('Edit Markdown', togglePreview, { icon: 'edit', className: 'edit-preview' })
  const footer = el('div', 'composer-tools', plus, explore, folder, el('span', 'spacer'), usage, model, effort, stop, send)
  const form = el('form', 'composer', input, edit, preview, footer, destination)
  const restore = button('Restore chat to reply', () => change('archive'), { icon: 'unarchive', className: 'button restore-chat' })
  const list = el('div', 'glass-menu completion')
  list.popover = 'manual'
  list.id = 'chat-completion'
  list.setAttribute('role', 'listbox')
  input.setAttribute('aria-controls', list.id)
  input.setAttribute('aria-autocomplete', 'list')
  body.append(welcome, chat.finder, chat.frame, activity, queue, suggestions, form, restore, status, list)

  function change(op: ChatChange['op'], data: Partial<ChatChange> = {}) {
    return act('chat', { op, id: state.chatId, ...data })
  }

  function current() {
    return state.models.find(item => item.id === state.settings.model) ??
      (!state.settings.model ? state.models.find(item => item.isDefault) : undefined)
  }

  function models() {
    popup(model, [...state.models.map(entry => ({
      label: entry.name, description: entry.description, selected: entry.id === current()?.id,
      run: () => change('settings', { model: entry.id, effort: entry.efforts.some(e => e.id === state.settings.effort) ? state.settings.effort : entry.defaultEffort }),
    })), { label: 'Refresh models', glyph: 'reload', run: () => act('codex-status') }], 'Codex model')
  }

  function efforts() {
    const entry = current()
    if (!entry?.efforts.length) return
    popup(effort, entry.efforts.map(item => ({
      label: effortName(item.id), description: item.description,
      selected: item.id === (state.settings.effort || entry.defaultEffort),
      run: () => change('settings', { model: entry.id, effort: item.id }),
    })), 'Reasoning effort')
  }

  function togglePreview() {
    previewing = !previewing
    refresh()
    if (!previewing) input.focus()
  }

  function replace(text: string, start = input.selectionStart, end = input.selectionEnd) {
    if (input.value.length - end + start + text.length > input.maxLength) return actions.report(new Error('The draft would exceed 32,000 characters.'))
    input.setRangeText(text, start, end, 'end')
    previewing = false
    closeList()
    remember()
    input.focus()
  }

  function reference(path: string, lines = '') {
    const href = path.split('/').map(segment => encodeURIComponent(segment).replaceAll('(', '%28').replaceAll(')', '%29')).join('/')
    const name = path.split('/').filter(Boolean).at(-1)!.replace(/[[\]\\]/g, '\\$&')
    return '[' + name + '](' + href + lines + ') '
  }

  async function attach(folder = false, files?: File[]) {
    const id = state.chatId
    const paths = await (files ? actions.drop(files) : actions.choose(folder))
    if (paths?.length && id === state.chatId) replace(paths.map(path => reference(path)).join(''))
  }

  form.ondragover = event => {
    if (!event.dataTransfer?.types.includes('Files')) return
    event.preventDefault()
    form.classList.add('drop-target')
  }
  form.ondragleave = event => {
    if (!(event.relatedTarget instanceof Node) || !form.contains(event.relatedTarget)) form.classList.remove('drop-target')
  }
  form.ondrop = event => {
    form.classList.remove('drop-target')
    if (!event.dataTransfer?.files.length) return
    event.preventDefault()
    void attach(false, Array.from(event.dataTransfer.files))
  }

  function tools() {
    const options: Option[] = [
      { label: 'Insert source reference', glyph: 'paperclip', run: attach },
      { label: 'Insert folder reference', glyph: 'folder', run: () => attach(true) },
      { label: 'Search files', glyph: 'search', run: () => { replace((input.selectionStart ? ' ' : '') + '@'); complete() } },
      { label: previewing ? 'Edit Markdown' : 'Preview Markdown', glyph: 'markdown', run: togglePreview },
      { label: 'Commands', glyph: 'slash', run: () => { replace((input.selectionStart ? '\n' : '') + '/'); complete() } },
    ]
    const source = state.source
    if (source) options.splice(1, 0, { label: 'Add selected lines', glyph: 'evidence', description: source.path,
      run: () => {
        const { path, start, end } = source
        replace(reference(path, '#L' + start + '-L' + end))
      } })
    if (state.messages.length) options.push(...suggestedQuestions().map(question => ({
      label: Array.isArray(question) ? question[0] : question, glyph: 'spark',
      run: () => replace(Array.isArray(question) ? question[1] : question),
    })))
    popup(plus, options, 'Add context and tools')
  }
  function suggestedQuestions() {
    if (state.comparison && state.evidence === 'compare') return [
      'Where do these runs diverge?', 'Which state changes are different between the runs?',
    ]
    const event = state.events.find(item => item.id === state.eventId)
    if (event) return [
      [ 'Trace this browser action', 'Map the likely code path for this browser action and identify what remains unobserved.' ],
      [ 'Which input triggered this?', 'Explain what is known about the input that triggered this browser action.' ],
    ]
    const trace = state.traces.find(item => item.id === state.traceId)
    if (trace?.steps[state.step]) return [
      'Why did this step take this branch?', 'Which values flow into and out of this step?',
    ]
    const selected = state.maps.find(item => item.id === state.mapId)?.nodes.find(item => item.id === state.nodeId)
    if (selected) return ['What calls this component?', 'What would break if this dependency changed?']
    return state.repo.kind === 'pull' ?
      ['Map the behavior this PR changes', 'Which inputs can take a different path?'] :
      ['Map an application entry point', 'Trace one operation from UI to state change']
  }

  function closeList() {
    clearTimeout(fileTimer)
    generation++
    if (list.matches(':popover-open')) list.hidePopover()
    input.removeAttribute('aria-activedescendant')
  }

  function highlight(index: number) {
    const rows = [...list.querySelectorAll('button')]
    if (!rows.length) return
    cursor = (index + rows.length) % rows.length
    rows.forEach((row, i) => row.setAttribute('aria-selected', String(i === cursor)))
    rows[cursor].scrollIntoView({ block: 'nearest' })
    input.setAttribute('aria-activedescendant', rows[cursor].id)
  }

  async function complete() {
    closeList()
    const end = input.selectionStart
    const match = /(?:^|\s)([@/])([^\s@]*)$/.exec(input.value.slice(0, end))
    if (!match || end !== input.selectionEnd) return
    const [ , prefix, value] = match
    const start = end - value.length - 1
    const version = generation
    let options: Option[]
    if (prefix === '@') {
      try {
        const files = await actions.files(value)
        if (version !== generation || document.activeElement !== input) return
        options = files.map(path => ({ label: path, run: () => replace(reference(path), start, end), glyph: 'file' }))
      } catch (error) { actions.report(error); return }
    } else {
      const commands: [string, string, string | (() => void)][] = [
        ['map', 'Map an execution path', 'Map the execution path for '],
        ['trace', 'Follow an operation', 'Trace this operation from the UI to its state changes: '],
        ['diff', 'Review Git changes', 'Review the current Git diff and explain what behavior changed.'],
        ['compare', 'Explain the selected runs', 'Where do the selected runs diverge, and why?'],
        ['file', 'Attach a source file', attach],
        ['model', 'Choose a Codex model', models],
        ['preview', 'Preview Markdown', togglePreview],
        ['search', 'Search chats', () => document.dispatchEvent(new Event('search-chats'))],
        ['new', 'New chat', () => change('new')],
      ]
      if (state.repo.kind !== 'experiment') commands.push(['experiment', 'Start in an isolated checkout', () => {
        explore.setChoice(mode = 'experiment')
        refresh()
      }])
      if (state.messages.length && !state.runningChat) commands.push(['fork', 'Fork this chat', () => change('fork', { messageId: state.messages.at(-1)!.id })])
      options = commands.filter(([name]) => name.startsWith(value.toLowerCase())).map(([name, description, action]) => ({
        label: '/' + name, description, glyph: 'slash', run: () => {
          replace(typeof action === 'string' ? action : '', start, end)
          if (typeof action === 'function') action()
        },
      }))
    }
    if (!options.length) return
    list.replaceChildren(...options.map(({ label, glyph, description, run }, i) => {
      const item = button('', run, { icon: glyph })
      item.id = 'completion-' + i
      item.setAttribute('role', 'option')
      item.append(el('span', '', label, description ? el('small', '', description) : null))
      item.onmousedown = event => event.preventDefault()
      item.onmouseenter = () => highlight(i)
      return item
    }))
    list.showPopover()
    const rect = form.getBoundingClientRect()
    const above = rect.top > innerHeight - rect.bottom
    list.style.width = Math.min(rect.width, 470) + 'px'
    list.style.maxHeight = Math.max(100, Math.min(340, (above ? rect.top : innerHeight - rect.bottom) - 14)) + 'px'
    list.style.left = rect.left + 'px'
    list.style.top = (above ? rect.top - list.offsetHeight - 6 : rect.bottom + 6) + 'px'
    highlight(0)
  }

  function refresh() {
    const experiment = state.repo.kind === 'experiment'
    const starting = !experiment && mode === 'experiment'
    const active = state.runningChat === state.chatId
    const canQueue = active && state.status !== 'preparing' && !starting
    input.hidden = previewing
    preview.hidden = edit.hidden = !previewing
    if (previewing) preview.replaceChildren(input.value ? renderMarkdown(input.value, actions) : el('p', 'muted', 'Type a message to preview it.'))
    input.placeholder = starting ? 'What should Codex test in a separate checkout?' : canQueue ? 'Queue a follow-up…' :
      (state.messages.length ? 'Ask a follow-up' : 'Ask about this repository') + ', @ files, / commands'
    destination.hidden = !starting
    suggestions.hidden = state.messages.length > 0 || starting
    suggestions.inert = !!input.value.trim()
    if (!previewing && input.isConnected && input.clientWidth) {
      input.style.height = 'auto'
      input.style.height = input.scrollHeight + 'px'
    }
    explore.dataset.tooltip = starting ? 'Start a new experiment' : 'Explore in read-only mode'
    explore.hidden = experiment
    folder.hidden = !experiment
    form.hidden = !!state.archived
    restore.hidden = !state.archived
    const entry = current()
    const selected = state.settings.effort || entry?.defaultEffort
    const unavailable = state.settings.model && (!entry || selected && !entry.efforts.some(item => item.id === selected))
    const modelName = entry?.name || (unavailable ? 'Change model' : state.settings.model || 'Codex default')
    if (model.textContent !== modelName) model.replaceChildren(el('span', '', modelName), icon('down'))
    model.dataset.tooltip = unavailable ? 'Saved model unavailable. Choose another model.' : 'Codex model · ' + model.textContent
    effort.hidden = !entry?.efforts.length
    const effortLabel = selected ? effortName(selected) : 'Default'
    if (effort.textContent !== effortLabel) effort.replaceChildren(el('span', '', effortLabel), icon('down'))
    effort.dataset.tooltip = 'Reasoning effort · ' + effort.textContent
    const tokens = state.messages.findLast((m): m is Reply => m.role === 'assistant' && !!m.usage)?.usage
    usage.hidden = !tokens
    if (tokens) {
      usage.textContent = Math.round(100 * tokens.used / tokens.limit) + '%'
      usage.dataset.tooltip = tokens.used.toLocaleString() + ' of ' + tokens.limit.toLocaleString() + ' context tokens used at last update'
    }
    const label = canQueue ? 'Queue follow-up' : starting ? 'Start experiment' : 'Send question'
    send.setAttribute('aria-label', label)
    if (send.dataset.tooltip !== label) {
      send.dataset.tooltip = label
      send.replaceChildren(icon(canQueue ? 'queue' : 'send'))
    }
    send.disabled = editingMessage || !!unavailable || submitting || !!state.runningChat && !canQueue || !input.value.trim()
    send.hidden = active && !input.value.trim()
    stop.hidden = !active || state.status === 'preparing'
  }

  function remember() {
    void change('draft', { text: input.value })
    refresh()
  }

  async function run(text: string, aboutEvent = false) {
    if (!text.trim() || submitting || state.archived) return
    const chatId = state.chatId
    const starting = mode === 'experiment' && state.repo.kind !== 'experiment'
    submitting = true
    closeList()
    refresh()
    const ok = state.runningChat === chatId && !starting ?
      await change('queue', { text }) : await act(starting ? 'experiment' : 'ask', { text, chatId, aboutEvent })
    submitting = false
    if (ok && state.chatId === chatId) {
      if (input.value === text) input.value = ''
      previewing = false
      recall = -1
      if (starting) explore.setChoice(mode = 'explore')
    }
    refresh()
    input.focus()
  }

  input.oninput = () => {
    recall = -1
    remember()
    closeList()
    if (/(?:^|\s)@\S*$/.test(input.value.slice(0, input.selectionStart))) {
      fileTimer = setTimeout(complete, 90)
    } else void complete()
  }
  input.onblur = closeList
  input.onclick = closeList
  form.onsubmit = event => { event.preventDefault(); if (!send.disabled) void run(input.value) }
  input.onkeydown = event => {
    if (event.isComposing) return
    if (event.key === 'Enter' && (event.shiftKey || event.altKey)) return closeList()
    if (list.matches(':popover-open')) {
      if (['ArrowUp', 'ArrowDown', 'Tab', 'Enter', 'Escape'].includes(event.key)) {
        event.preventDefault()
        if (event.key === 'Escape') closeList()
        else if (event.key === 'Enter' || event.key === 'Tab') list.querySelectorAll('button')[cursor]?.click()
        else highlight(cursor + (event.key === 'ArrowDown' ? 1 : -1))
        return
      }
      if (['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) closeList()
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
      event.preventDefault()
      if (!send.disabled) void run(input.value)
    }
    if (!event.shiftKey && (!input.value || recall >= 0) && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
      const previous = state.messages.filter(m => m.role === 'user').reverse()
      if (!previous.length) return
      event.preventDefault()
      recall = Math.min(previous.length - 1, Math.max(-1, recall + (event.key === 'ArrowUp' ? 1 : -1)))
      input.value = previous[recall]?.text ?? ''
      remember()
    }
  }
  document.addEventListener('keydown', event => {
    if (body.closest('[hidden]') || !(event.metaKey || event.ctrlKey) || !event.shiftKey || document.querySelector('dialog[open]')) return
    const action = { m: models, e: efforts }[event.key.toLowerCase()]
    if (action && !state.archived) { event.preventDefault(); action() }
  })

  function queueRow(task: Queued) {
    const chatId = state.chatId
    const move = async () => {
      input.readOnly = true
      const draft = await change('move-to-draft', { messageId: task.id })
      input.readOnly = false
      if (typeof draft !== 'string' || state.chatId !== chatId) return
      input.value = draft
      previewing = false
      recall = -1
      refresh()
      input.focus()
      input.setSelectionRange(draft.length, draft.length)
    }
    const remove = () => change('unqueue', { messageId: task.id })
    const text = el('span', '', task.text)
    text.dataset.tooltip = task.text.slice(0, 180)
    return el('div', '', icon('queue'), el('small', '', task.paused ? 'Paused' : 'Queued'), text,
      state.archived ? null : button('Move to composer', move, { icon: 'edit', only: true }),
      state.archived ? null : button('Remove from queue', remove, { icon: 'cross', only: true }))
  }

  function render(next: Investigation) {
    const switched = state?.chatId !== next.chatId
    state = next
    if (switched) {
      closeList()
      input.value = next.draft
      previewing = false
      explore.setChoice(mode = 'explore')
      recall = -1
    }
    const fresh = !state.messages.length
    body.classList.toggle('fresh', fresh)
    welcome.hidden = !fresh
    chat.render(state)
    suggestions.replaceChildren(...suggestedQuestions().map((item, index) => {
      const [label, question] = Array.isArray(item) ? item : [item, item]
      const suggestion = button(label, () => run(question, Array.isArray(item)), {
        className: 'suggested', icon: index ? 'layers' : 'map', disabled: !!state.runningChat,
      })
      suggestion.append(el('span', 'spacer'), icon('diagonal'))
      return suggestion
    }))
    const elsewhere = state.runningChat !== state.chatId && state.runningChat
    if (!elsewhere) activity.replaceChildren()
    else if (!activity.childElementCount) {
      activity.append(button('Open running chat', () => change('open', { id: elsewhere }), { icon: 'chat' }), 'Wait for this turn to finish before sending.')
    }
    const nextKey = JSON.stringify([state.chatId, state.queue, state.archived])
    if (queueKey !== nextKey) {
      queueKey = nextKey
      queue.replaceChildren(...state.queue.map(queueRow))
    }
    const statuses: Partial<Record<Investigation['codex'], string>> = { 'sign-in': 'Run codex login with ChatGPT', unavailable: 'Local Codex unavailable' }
    const invalidSetting = state.models.length && state.settings.model &&
      (!current() || (state.settings.effort && !current()?.efforts.some(option => option.id === state.settings.effort)))
    const warning = state.chatWarning || (invalidSetting && 'Saved model or effort unavailable. Choose a new model.') || statuses[state.codex] || (state.catalogError ? 'Could not load Codex models' : '')
    status.hidden = !warning
    if (warning) status.replaceChildren(warning, state.chatWarning || invalidSetting ? '' : button('Check again', () => act('codex-status')))
    refresh()
    if (switched && !state.archived && !document.querySelector('dialog[open]')) input.focus()
  }
  return { render, layout: () => { if (state) refresh() }, syncDraft(next: Investigation) {
    if (state?.chatId === next.chatId && input.value !== next.draft) {
      input.value = next.draft
      refresh()
    }
  }, focus: () => (previewing ? edit : input).focus() }
}
