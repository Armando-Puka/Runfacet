import { button, el, empty, icon, picker } from './dom.mjs'
import { renderMarkdown } from './markdown.mjs'

export function chatDock(body, act, actions) {
  let state
  let previewing = false
  let mode = 'explore'
  const rendered = new Map()
  const thread = el('div', 'thread')
  thread.setAttribute('aria-label', 'Codex conversation')
  const activity = el('div', 'chat-activity')
  activity.setAttribute('role', 'status')
  const preview = el('div', 'prompt-preview')
  preview.hidden = true
  const input = el('textarea', 'prompt')
  input.placeholder = 'Ask about this repository…'
  input.setAttribute('aria-label', 'Ask Codex')
  input.maxLength = 4000
  input.rows = 2
  const send = button('Send question', null, { icon: 'send', only: true, className: 'primary', type: 'submit' })
  send.disabled = true

  const format = button('Preview Markdown', () => {
    previewing = !previewing
    refreshDraft()
    if (!previewing) input.focus()
  }, { icon: 'markdown', only: true })
  const attach = button('Insert source reference', async () => {
    const path = await actions.choose()
    if (!path) return
    const href = path.split('/').map(encodeURIComponent).join('/')
    const name = path.split('/').at(-1).replace(/[[\]\\]/g, '\\$&')
    const start = input.selectionStart
    const end = input.selectionEnd
    const link = '[' + name + '](' + href + ')'
    if (input.value.length - end + start + link.length + 2 > input.maxLength) return
    input.setRangeText(' ' + link + ' ', start, end, 'end')
    previewing = false
    refreshDraft()
    input.focus()
  }, { icon: 'paperclip', only: true })

  const environment = el('div', 'composer-environment')
  const modePicker = picker('Execution mode', [['explore', 'Explore'], ['experiment', 'New experiment']], mode,
    value => { mode = value; refreshDraft(); input.focus() })
  const activeExperiment = button('Show experiment folder', () => act('reveal-experiment'), { icon: 'open', className: 'mode-chip' })
  const footer = el('div', 'composer-tools', attach, format, environment, el('span', 'spacer'), send)
  const destination = el('small', 'composer-destination', 'Uses the committed revision. Codex can edit and run tests in the new checkout.')
  destination.hidden = true
  const form = el('form', 'composer', input, preview, footer, destination)

  function refreshDraft() {
    const starting = mode === 'experiment' && state?.repo.kind !== 'experiment'
    input.hidden = previewing
    preview.hidden = !previewing
    format.setAttribute('aria-pressed', String(previewing))
    format.title = previewing ? 'Edit Markdown' : 'Preview Markdown'
    format.setAttribute('aria-label', format.title)
    if (previewing) preview.replaceChildren(input.value ? renderMarkdown(input.value, actions) : el('p', 'muted', 'Type a message to preview it.'))
    input.placeholder = starting ? 'What should Codex test in a separate checkout?' : 'Ask about this repository…'
    destination.hidden = !starting
    send.setAttribute('aria-label', starting ? 'Start experiment' : 'Send question')
    send.title = starting ? 'Start experiment (⌘ or Ctrl + Enter)' : 'Send question (⌘ or Ctrl + Enter)'
    send.disabled = state?.status !== 'idle' || !input.value.trim()
  }

  function run(question) {
    if (!question.trim() || state?.status !== 'idle') return
    input.value = ''
    previewing = false
    refreshDraft()
    void act(mode === 'experiment' && state.repo.kind !== 'experiment' ? 'experiment' : 'ask', { text: question })
  }

  input.oninput = refreshDraft
  form.onsubmit = event => { event.preventDefault(); run(input.value) }
  input.onkeydown = event => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing) {
      event.preventDefault()
      run(input.value)
    }
  }
  const status = el('div', 'provider-status')
  body.append(thread, activity, form, status)

  function messageRow(message, maps) {
    const text = (message.parts ?? []).filter(part => part.text)
    const comments = text.filter(part => part.phase === 'commentary')
    const answers = [message.text, ...text.filter(part => part.phase !== 'commentary').map(part => part.text)].filter(Boolean)
    const resources = (message.mapIds ?? []).map(id => maps.find(map => map.id === id)).filter(Boolean)
    const key = JSON.stringify([message, resources.map(map => map.id)])
    const prior = rendered.get(message.id)
    if (prior?.key === key) return prior.element

    const copyText = [...comments.map(part => part.text), ...answers].join('\n\n')
    const copy = copyText ? button('Copy message as Markdown', async () => {
      await actions.copy(copyText)
      copy.title = 'Copied'
    }, { icon: 'copy', only: true }) : null
    const commands = message.commands ?? []
    const log = comments.length || commands.length ? el('details', 'message-activity',
      el('summary', '', commands.length ? 'Activity · ' + commands.length + (commands.length === 1 ? ' command' : ' commands') : 'Investigation notes'),
      comments.map(part => renderMarkdown(part.text, actions)),
      commands.map(command => el('div', 'command-row', icon('terminal'), el('code', '', command.command),
        el('span', 'command-status', Number.isInteger(command.exitCode) ? 'Exit ' + command.exitCode :
          ({ inProgress: 'Running', completed: 'Completed', declined: 'Declined', failed: 'Failed' }[command.status] ?? 'Ended'))))) : null
    if (log && prior?.element.querySelector('details')?.open) log.open = true
    const row = el('article', 'message ' + message.role,
      el('div', 'message-body',
        el('header', 'message-header', el('span', 'message-icon ' + message.role, message.role === 'user' ? 'Y' : icon('chat')),
          el('strong', '', message.role === 'user' ? 'You' : 'Codex'), el('span', 'spacer'), copy),
        log, answers.map(text => renderMarkdown(text, actions)),
        message.error ? el('p', 'message-error', message.error) : null,
        resources.map(map => button(map.title, () => act('map', { id: map.id }), { icon: 'map', className: 'button result-map' })),
        message.experiment ? button('Open experiment', () => act('open-experiment', { id: message.experiment }),
          { icon: 'flask', className: 'button result-map' }) : null))
    rendered.set(message.id, { key, element: row })
    return row
  }

  function render(next) {
    state = next
    const bottom = thread.scrollHeight - thread.clientHeight - thread.scrollTop < 65
    const previous = thread.scrollTop
    const control = state.repo.kind === 'experiment' ? activeExperiment : modePicker
    if (environment.firstChild !== control) environment.replaceChildren(control)
    if (!state.messages.length) {
      const prompt = state.repo.kind === 'pull' ? 'Map the behavior this PR changes' : 'Map an application entry point'
      thread.replaceChildren(empty('chat', 'Ask Codex about this workspace', null,
        button(prompt, () => run(prompt), { className: 'button suggested', icon: 'arrow' })))
    } else {
      const visible = state.messages.filter(message => message.role === 'user' || message.text || message.error ||
        message.parts?.some(part => part.text) || message.mapIds?.length || message.commands?.length || message.experiment)
      const current = new Set(visible.map(message => message.id))
      for (const id of rendered.keys()) if (!current.has(id)) rendered.delete(id)
      const rows = visible.map(message => messageRow(message, state.maps))
      rows.forEach((row, index) => { if (thread.children[index] !== row) thread.insertBefore(row, thread.children[index] ?? null) })
      for (const child of [...thread.children]) if (!rows.includes(child)) child.remove()
    }
    thread.scrollTop = bottom ? thread.scrollHeight : previous
    refreshDraft()
    const phases = { thinking: 'Thinking', working: 'Working', preparing: 'Preparing checkout' }
    const busy = state.status !== 'idle'
    activity.replaceChildren(...(busy ? [el('div', 'thinking', el('i'), el('i'), el('i'), phases[state.status]),
      el('span', 'spacer'), state.status !== 'preparing' ? button('Stop investigation', () => act('stop'), { icon: 'stop', only: true }) : ''] : []))
    const statuses = { checking: 'Checking local Codex…', ready: 'Codex · ChatGPT sign-in', 'sign-in': 'Run codex login with ChatGPT', unavailable: 'Local Codex unavailable' }
    status.replaceChildren(el('span', 'status-dot ' + state.codex), statuses[state.codex], el('span', 'spacer'),
      state.codex !== 'ready' && state.codex !== 'checking' ? button('Check again', () => act('codex-status')) : '')
  }
  return { render, focus: () => { if (previewing) format.focus(); else input.focus() } }
}
