import type { Diagram } from '../../shared/map-types.js'
import { button, el, icon } from '../dom.js'
import { codeTokens } from '../chat/markdown.js'
import { copy, matchingLines, patchStats, search, type Report } from './evidence-data.js'
import { indexFor } from '../map/function-view.js'

type FileView = { path: string; first: number; last: number; lines: string[] }
type Options = { project?: Diagram; body: HTMLElement; functions(path: string): void; report: Report }

function controls(name: string, move: (delta: number) => void) {
  const count = el('span', 'ev-count muted')
  count.setAttribute('aria-live', 'polite')
  const prev = button('Previous ' + name, () => move(-1), { icon: 'up', only: true })
  const next = button('Next ' + name, () => move(1), { icon: 'down', only: true })
  function update(index: number, total: number) {
    count.textContent = total ? (index + 1) + ' / ' + total : 'No results'
    prev.disabled = next.disabled = total < 2
  }
  return { buttons: [count, prev, next], update }
}

export function sourceView(source: FileView, { project, body, functions, report }: Options) {
  const { path, first, last, lines } = source
  const file = project && indexFor(project).files.get(path)
  const range = 'L' + first + (last > first ? '–' + last : '')
  const wrap = button('Wrap lines', () => {
    wrap.setAttribute('aria-pressed', String(body.classList.toggle('wrapped')))
  }, { icon: 'wrap', only: true })
  wrap.setAttribute('aria-pressed', String(body.classList.contains('wrapped')))
  const filename = el('bdi', 'code-path', path)
  filename.dataset.tooltip = path
  const pre = el('pre', 'code')
  let hits: number[] = [], current = 0
  const { field, element } = search('Find text or :line', refresh)
  const matches = controls('matching line', move)
  const close = button('Close find', () => {
    find.hidden = true
    field.value = ''
    refresh()
    open.focus()
  }, { icon: 'cross', only: true })
  const find = el('div', 'ev-find', element, matches.buttons, close)
  find.hidden = true
  const open = button('Find in file', () => {
    if (!find.hidden) return close.click()
    find.hidden = false
    field.focus()
  }, { icon: 'search', only: true })
  field.onkeydown = event => {
    if (event.key === 'Escape') close.click()
    if (event.key === 'Enter' && hits.length) move(event.shiftKey ? -1 : 1)
  }
  const locate = button('Jump to cited lines', () => draw(first), { icon: 'target', only: true })
  locate.append(range)
  const head = el('div', 'ev-code-head', icon('module'), filename, el('span', 'spacer'), locate,
    file?.functionCount ? button('View functions in ' + file.label, () => functions(path),
      { icon: 'function', only: true, className: 'source-functions' }) : null, open, wrap,
    copy('Copy cited lines', lines.slice(first - 1, last).join('\n'), report))
  const card = el('div', 'ev-code', head, find, pre)
  function move(delta: number) {
    current = (current + delta + hits.length) % hits.length
    matches.update(current, hits.length)
    draw(hits[current])
  }
  function refresh() {
    hits = matchingLines(lines, field.value)
    current = 0
    matches.update(current, hits.length)
    matches.buttons.forEach(item => { item.hidden = !field.value })
    draw(hits[0] ?? first)
  }
  // Bound tokenization even for generated files with hundreds of thousands of lines.
  function draw(target: number) {
    const start = Math.max(1, target - 60)
    const end = Math.min(lines.length, target + 150)
    const children: HTMLElement[] = []
    if (start > 1) children.push(button('Earlier lines', () => draw(start - 1), { icon: 'up', className: 'ev-lines' }))
    let anchor: HTMLElement | undefined
    for (let n = start; n <= end; n++) {
      const line = lines[n - 1]
      const content = el('code')
      const query = field.value.trim()
      const pos = hits.length && !/^:\d+$/.test(query) ? line.toLowerCase().indexOf(query.toLowerCase()) : -1
      if (pos >= 0) content.append(line.slice(0, pos), el('mark', '', line.slice(pos, pos + query.length)), line.slice(pos + query.length))
      else if (line.length > 2500) content.append(line)
      else content.append(...codeTokens(line))
      const item = el('div', 'code-line', el('span', 'line-number', String(n)), content)
      if (n >= first && n <= last) item.classList.add('cited')
      if (n === target) {
        anchor = item
        if (hits.length) item.classList.add('found')
      }
      children.push(item)
    }
    if (end < lines.length) children.push(button('Later lines', () => draw(end + 1), { icon: 'down', className: 'ev-lines' }))
    pre.replaceChildren(...children)
    requestAnimationFrame(() => {
      if (anchor?.isConnected) pre.scrollTop = anchor.offsetTop - pre.clientHeight * .25
    })
  }
  refresh()
  return card
}

export function patchView(path: string, patch: string, open: (line: number) => void, report: Report) {
  const lines = patch.split('\n')
  const { added, removed, hunks } = patchStats(lines)
  const pre = el('pre', 'code patch')
  let selected = 0
  const pager = controls('hunk', delta => {
    selected = (selected + delta + hunks.length) % hunks.length
    pager.update(selected, hunks.length)
    const anchor = pre.children[hunks[selected]] as HTMLElement
    pre.scrollTop = anchor.offsetTop
  })
  pager.update(0, hunks.length)
  const filename = el('bdi', 'code-path', path)
  filename.dataset.tooltip = path
  const head = el('div', 'ev-code-head', filename, el('span', 'spacer'), el('b', 'ev-positive', '+' + added),
    el('b', 'ev-negative', '−' + removed), hunks.length ? pager.buttons : [],
    copy('Copy patch', patch, report))
  let lineNumber = 0
  for (const line of lines) {
    const start = /^@@ .+? \+(\d+)/.exec(line)
    if (start) lineNumber = Number(start[1])
    const added = lineNumber > 0 && line.startsWith('+')
    const removed = lineNumber > 0 && line.startsWith('-')
    const row = el('div', added ? 'added' : removed ? 'removed' : start || !lineNumber ? 'patch-header' : '', line || ' ')
    if (added || lineNumber && line.startsWith(' ')) {
      const n = lineNumber++
      const link = button(String(n), () => open(n), { className: 'ev-patch-link' })
      link.dataset.tooltip = 'Open line ' + n + ' in Code'
      row.prepend(link)
    } else if (removed) row.prepend(el('span', 'ev-patch-link'))
    pre.append(row)
  }
  return el('div', 'ev-code', head, pre)
}
