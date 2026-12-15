import { button, el, icon } from '../dom.js'
import { search } from './evidence-data.js'

export interface Item {
  name: string
  detail: string
  glyph?: string
  tag?: string
  selected?: boolean
  keywords?: string
  open(): void
}

export function evidenceBrowser() {
  const queries = new Map<string, string>()
  let expanded = false
  let current = ''
  const column = el('aside', 'ev-browser')
  const list = el('div', 'ev-results')
  const count = el('span', 'ev-count muted')
  const heading = el('strong')
  const toggle = button('', () => {
    expanded = !expanded
    update()
    if (expanded) column.querySelector('input')?.focus()
  }, { className: 'ev-toggle' })
  function update() {
    column.classList.toggle('expanded', expanded)
    toggle.setAttribute('aria-expanded', String(expanded))
    toggle.replaceChildren(icon('list'), heading.textContent, el('span', 'spacer'), icon(expanded ? 'up' : 'down'))
  }
  function show(title: string, items: Item[], placeholder: string, action?: HTMLElement) {
    if (current !== title) expanded = false
    const scroll = current === title ? list.scrollTop : 0
    current = title
    heading.textContent = title
    column.setAttribute('aria-label', title)
    const { field, element } = search(placeholder, draw, queries.get(title))
    const narrow = el('div', 'ev-compact', toggle)
    const top = el('header', 'ev-row', heading, count, el('span', 'spacer'), action)
    column.replaceChildren(narrow, top, element, list)
    update()
    function draw(text: string) {
      queries.set(title, text)
      const query = text.trim().toLowerCase()
      const results = items.filter(item => !query || [item.name, item.detail, item.keywords, item.tag]
        .some(s => s?.toLowerCase().includes(query)))
      count.textContent = String(results.length)
      const index = results.findIndex(item => item.selected)
      let offset = Math.max(0, Math.floor(index / 60) * 60)
      function page() {
        list.replaceChildren()
        if (offset > 0) list.append(button('Previous results', () => { offset -= 60; page() }, { icon: 'up' }))
        for (const item of results.slice(offset, offset + 60)) {
          const row = button('', () => {
            expanded = false
            update()
            item.open()
          }, { className: 'ev-item' })
          row.append(icon(item.glyph || 'module'), el('span', 'ev-caption', el('strong', '', item.name),
            el('small', '', item.detail)))
          if (item.glyph) row.dataset.glyph = item.glyph
          if (item.tag) row.append(el('span', 'ev-tag', item.tag))
          if (item.selected) row.setAttribute('aria-current', 'true')
          row.dataset.tooltip = item.name + (item.detail ? ' · ' + item.detail : '')
          list.append(row)
        }
        if (results.length > offset + 60) list.append(button('Next results', () => { offset += 60; page() }, { icon: 'down' }))
        if (!results.length) list.append(el('p', 'muted pad', query ? 'No matching results' : 'No items yet'))
        list.scrollTop = 0
      }
      page()
    }
    field.onkeydown = event => {
      if (event.key === 'Enter') list.querySelector<HTMLButtonElement>('.ev-item')?.click()
      if (event.key === 'ArrowDown') list.querySelector<HTMLButtonElement>('.ev-item')?.focus()
    }
    list.onkeydown = event => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
      event.preventDefault()
      const rows = Array.from(list.querySelectorAll('button'))
      const next = rows.indexOf(document.activeElement as HTMLButtonElement) + (event.key === 'ArrowUp' ? -1 : 1)
      if (next < 0) field.focus()
      else rows[next]?.focus()
    }
    draw(field.value)
    if (field.value && items.some(item => item.selected) && !list.querySelector('[aria-current]')) {
      field.value = ''
      draw('')
    }
    requestAnimationFrame(() => {
      list.scrollTop = scroll
      const active = list.querySelector<HTMLElement>('[aria-current]')
      if (active && (active.offsetTop < scroll || active.offsetTop + active.offsetHeight > scroll + list.clientHeight))
        list.scrollTop = active.offsetTop - list.clientHeight / 2
    })
    return column
  }
  return { show }
}
