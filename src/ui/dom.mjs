const shapes = {
  logo: 'M12 2 21 7v10l-9 5-9-5V7z M8 16V8h5a2 2 0 0 1 0 4H8m4 0 4 4',
  map: 'M5 16h4v4H5z M15 16h4v4h-4z M10 4h4v4h-4z M12 8v4m-5 4v-4h10v4',
  chat: 'M20 11a8 8 0 0 1-8 8H5l1-3a8 8 0 1 1 14-5Z M9 11h.01m3 0h.01m3 0h.01',
  evidence: 'm9 7-5 5 5 5m6-10 5 5-5 5m-2-13-2 16',
  preview: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M3 8h18m-11 3 5 3-5 3z',
  open: 'M3 7h7l2 2h9l-2 9H4z M3 7V5h7l2 2h7v2',
  remote: 'M8 18h10a4 4 0 0 0 1-7.9 7 7 0 0 0-13-2A5 5 0 0 0 8 18Z M12 10v6m-2-2 2 2 2-2',
  pull: 'M6 8v8m12-4v4m-8-9h5l3 3v2 M6 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4Zm0 12a2 2 0 1 0 0 4 2 2 0 0 0 0-4Zm12 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z',
  detach: 'M13 4h7v7m0-7-9 9m7 0v6H5V6h6',
  dock: 'M5 6h14v12H5z m2 5h8m-5-3-3 3 3 3',
  arrow: 'M5 12h14m-6-6 6 6-6 6',
  back: 'M19 12H5m6 6-6-6 6-6',
  cross: 'm6 6 12 12M18 6 6 18',
  stop: 'M7 7h10v10H7z',
  send: 'm3 4 18 8-18 8 5-8zm5 8h13',
  interface: 'M4 5h16v12H4z m8 12v3m-4 0h8',
  entry: 'M5 12h13m-5-5 5 5-5 5M4 5v14',
  logic: 'M12 3v3m0 12v3M3 12h3m12 0h3M6 6l2 2m8 8 2 2M6 18l2-2m8-8 2-2 M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z',
  data: 'M4 6c0-5 16-5 16 0s-16 5-16 0Zm0 0v12c0 5 16 5 16 0V6M4 12c0 5 16 5 16 0',
  integration: 'M8 7h8v7H8zm4 7v6m-2-16v3m4-3v3',
  reload: 'M19 8a8 8 0 1 0 0 8m0-12v4h-4',
  file: 'M6 3h8l4 4v14H6z M14 3v5h4M9 12h6m-6 4h4',
  copy: 'M9 9h11v11H9z M15 9V4H4v11h5',
  paperclip: 'm8 13 7-7a3 3 0 0 1 4 4l-8 8a4 4 0 0 1-6-6l8-8m-5 9 6-6',
  markdown: 'M4 6h16v12H4z m3 9v-6l3 3 3-3v6m4-5v5m-2-2 2 2 2-2',
  terminal: 'M4 5h16v14H4z m3-10 3 3-3 3m6 0h4',
  flask: 'M9 3h6m-5 0v7l-5 8a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3l-5-8V3M8 14h8',
  atom: 'M12 11.8h.01 M12 6c6 0 10 2.6 10 6s-4 6-10 6-10-2.6-10-6 4-6 10-6z M6.8 9c3-5.2 7.4-7.6 10.2-6s2.2 6.6-.8 12-7.4 7.6-10.2 6-2.2-6.6.8-12z M17.2 9c3 5.2 3.6 10.4.8 12S10.8 20.2 7.8 15 4.2 4.6 7 3s7.2.8 10.2 6z',
  record: 'M12 5a7 7 0 1 1 0 14 7 7 0 0 1 0-14Z M12 10a2 2 0 1 1 0 4 2 2 0 0 1 0-4Z',
}
export function svg(tag, attributes = {}) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value)
  return element
}
export function icon(name) {
  const image = svg('svg', { viewBox: '0 0 24 24', width: '17', height: '17',
    fill: 'none', stroke: 'currentColor', 'stroke-width': '1.65', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })
  image.append(svg('path', { d: shapes[name] }))
  return image
}
export function el(tag, className, ...children) {
  const element = document.createElement(tag)
  if (className) element.className = className
  element.append(...children.flat().filter(child => child !== null && child !== undefined))
  return element
}
export function button(label, onClick, options = {}) {
  const element = el('button', options.className || '', options.icon ? icon(options.icon) : null, options.only ? null : label)
  element.type = options.type || 'button'
  if (options.only) {
    element.title = label
    element.setAttribute('aria-label', label)
  }
  if (onClick) element.addEventListener('click', onClick)
  element.disabled = Boolean(options.disabled)
  return element
}
export function empty(symbol, title, description, extra) {
  return el('div', 'empty', el('div', 'empty-icon', icon(symbol)), el('strong', '', title),
    description ? el('p', '', description) : null, extra)
}
export function picker(label, choices, selected, onChange) {
  const dropdown = el('select', 'select')
  dropdown.setAttribute('aria-label', label)
  for (const [id, title] of choices) {
    const option = el('option', '', title)
    option.value = id
    dropdown.append(option)
  }
  dropdown.value = selected ?? ''
  dropdown.onchange = () => onChange(dropdown.value)
  return dropdown
}
export function titleBar(name, subtitle, symbol, extra) {
  return el('header', 'panel-title', icon(symbol), el('h2', '', name),
    subtitle ? el('span', 'panel-subtitle', subtitle) : null, el('span', 'spacer'), extra)
}
