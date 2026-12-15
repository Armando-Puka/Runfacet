import { button, copyButton, el, icon, paged } from '../dom.js'

export type Report = (error: unknown) => void
export type Difference = [string, unknown, unknown]
export const display = (value: unknown) => value === undefined ? '—' : JSON.stringify(value, null, 2)

export function copy(label: string, value: string, report: Report) {
  return copyButton(label, value, { report, copy: text => window.runfacet.copyText(text) }, false, label)
}

export function search(label: string, onChange: (text: string) => void, value = '') {
  const field = el('input')
  Object.assign(field, { type: 'search', placeholder: label, value, spellcheck: false })
  field.setAttribute('aria-label', label)
  field.oninput = () => onChange(field.value)
  const element = el('label', 'ev-search', icon('search'), field)
  return { field, element }
}

export function pathFor(parent: string, key: string, array: boolean) {
  return array ? parent + '[' + key + ']' : /^[a-zA-Z_$][\w$]*$/.test(key) ?
    parent + '.' + key : parent + '[' + JSON.stringify(key) + ']'
}

type Entry = { key: string; path: string; value: unknown; children?: Entry[] }
export function entries(value: unknown, query: string, path = '$'): Entry[] {
  if (value === null || typeof value !== 'object') return []
  const items = []
  for (const [key, item] of Object.entries(value)) {
    const next = pathFor(path, key, Array.isArray(value))
    const match = !query || key.toLowerCase().includes(query)
    if (item === null || typeof item !== 'object') {
      if (match || String(item).toLowerCase().includes(query)) items.push({ key, path: next, value: item })
    } else {
      const children = match ? undefined : entries(item, query, next)
      if (!children || children.length) items.push({ key, path: next, value: item, children })
    }
  }
  return items
}

export function payload(label: string, value: unknown, report: Report) {
  if (value === undefined) return null
  const raw = display(value)
  const primitive = (item: unknown) => el('span', 'ev-value ' + (item === null ? 'null' : typeof item), display(item))
  const tree = el('div', 'ev-tree mono')
  const json = el('pre', 'ev-raw', raw)
  json.hidden = true
  const { element: filter, field } = search('Filter ' + label.toLowerCase(), refresh)
  const find = button('Filter ' + label.toLowerCase(), () => {
    filter.hidden = !filter.hidden
    if (!filter.hidden) field.focus()
    else { field.value = ''; refresh() }
  }, { icon: 'search', only: true })
  filter.hidden = true
  const toggle = button('Raw', () => {
    json.hidden = !json.hidden
    tree.hidden = !json.hidden
    filter.hidden = !json.hidden || !field.value
    find.hidden = !json.hidden
    toggle.textContent = json.hidden ? 'Raw' : 'Tree'
  }, { className: 'ev-mode' })

  function render(entry: Entry, depth: number): HTMLElement {
    const { key, value: item, path } = entry
    const name = el('span', 'ev-key', key || '""')
    name.dataset.tooltip = path
    if (item === null || typeof item !== 'object') return el('div', 'ev-pair', name, primitive(item))
    const count = Object.keys(item).length
    const details = el('details', 'ev-object', el('summary', '', name,
      el('span', 'muted', Array.isArray(item) ? '[' + count + ']' : '{' + count + '}')))
    const populate = () => {
      if (details.childElementCount > 1) return
      paged(details, entry.children ?? entries(item, '', path), child => render(child, depth + 1))
    }
    details.ontoggle = () => { if (details.open) populate() }
    if (entry.children || (depth < 1 && count <= 8)) { populate(); details.open = true }
    return details
  }
  function refresh() {
    tree.replaceChildren()
    const query = field.value.trim().toLowerCase()
    if (value === null || typeof value !== 'object') tree.append(primitive(value))
    else {
      const items = entries(value, query)
      if (items.length) paged(tree, items, item => render(item, 0))
      else tree.append(el('span', 'muted', query ? 'No matching fields' : raw))
    }
  }
  refresh()
  const object = value !== null && typeof value === 'object'
  return el('section', 'ev-payload', el('header', '', icon('braces'), el('strong', '', label), el('span', 'spacer'),
    object ? find : null, object ? toggle : null, copy('Copy ' + label.toLowerCase(), raw, report)), filter, tree, json)
}

export function changeType([, before, after]: Difference) {
  return before === undefined ? 'Added' : after === undefined ? 'Removed' : 'Modified'
}

export function diffTable(rows: Difference[], columns = ['Before', 'After']) {
  return el('table', 'diff-table',
    rows.length > 100 ? el('caption', 'ev-limited', 'Showing the first 100 differences') : null,
    el('thead', '', el('tr', '', ['Field', ...columns].map(name => el('th', '', name)))),
    el('tbody', '', rows.slice(0, 100).map(([path, previous, next]) => el('tr', '',
      el('td', 'mono', path.replace(/^\$\./, '')), el('td', previous === undefined ? 'muted' : 'removed mono', display(previous)),
      el('td', next === undefined ? 'muted' : 'added mono', display(next))))))
}

export function matchingLines(lines: string[], text: string) {
  const query = text.trim().toLowerCase()
  if (/^:\d+$/.test(query)) {
    const line = Number(query.slice(1))
    return line > 0 && line <= lines.length ? [line] : []
  }
  const hits: number[] = []
  if (query) lines.forEach((line, index) => { if (line.toLowerCase().includes(query)) hits.push(index + 1) })
  return hits
}

export function patchStats(lines: string[]) {
  let added = 0, removed = 0
  const hunks: number[] = []
  lines.forEach((line, index) => {
    if (line.startsWith('@@ ')) hunks.push(index)
    else if (hunks.length && line.startsWith('+')) added++
    else if (hunks.length && line.startsWith('-')) removed++
  })
  return { added, removed, hunks }
}
