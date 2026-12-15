type Child = Node | string | null | undefined
type SVGAttributes = Record<string, string | number>
type ButtonOptions = { icon?: string; className?: string; only?: boolean; tooltip?: string; disabled?: boolean;
  shortcut?: string; type?: HTMLButtonElement['type'] }

declare global {
  interface DocumentEventMap {
    'hint-change': CustomEvent<boolean>
    'ask-event': CustomEvent<import('../shared/preview-tools.js').CapturedEvent>
    'locate-message': CustomEvent<{ id: string; query: string }>
  }
  interface Window {
    lucide: Record<string, unknown> & { createElement(glyph: unknown, attrs: SVGAttributes): SVGSVGElement }
  }
}

const glyphs: Record<string, string> = {
  phone: 'Smartphone', tablet: 'Tablet', desktop: 'Monitor', rotate: 'RotateCw', camera: 'Camera',
  globe: 'Globe', pointer: 'MousePointer2', clock: 'Clock3', cursor: 'MousePointerClick', sliders: 'SlidersHorizontal',
  server: 'Server', database: 'Database', network: 'ArrowLeftRight', function: 'SquareFunction', recursive: 'Repeat',
  fit: 'Scan', center: 'LocateFixed', path: 'Route', align: 'LayoutDashboard', grid: 'Grid2x2', mini: 'Map',
  columns: 'Columns3', rows: 'Rows3', module: 'FileCode2', reset: 'RotateCcw', parent: 'CornerLeftUp',
  filter: 'ListFilter', split: 'Split', info: 'Info', list: 'List', target: 'Crosshair', keyboard: 'Keyboard',
  left: 'ChevronLeft', book: 'BookOpen', newChat: 'SquarePen', search: 'Search', pin: 'Pin', unpin: 'PinOff', archive: 'Archive', unarchive: 'ArchiveRestore',
  more: 'Ellipsis', edit: 'Pencil', check: 'Check', fork: 'GitFork', up: 'ChevronUp', jump: 'ArrowDown',
  queue: 'ListPlus', quote: 'TextQuote', slash: 'Slash', spark: 'Sparkles', retry: 'RotateCcw',
  sidebar: 'PanelLeft', inspector: 'PanelRight', all: 'LayoutGrid', folder: 'Folder', add: 'FolderPlus',
  light: 'Sun', dark: 'Moon', system: 'Monitor', down: 'ChevronDown', right: 'ChevronRight',
  trace: 'Share2', layers: 'Layers2', diagonal: 'ArrowUpRight', explore: 'Compass', expand: 'Maximize2',
  import: 'Import', minus: 'Minus', plus: 'Plus', wrap: 'WrapText', branch: 'GitBranch', restore: 'Minimize2',
  map: 'Network', chat: 'MessageCircle', evidence: 'CodeXml', preview: 'PanelTop',
  open: 'FolderOpen', pull: 'GitPullRequest', detach: 'SquareArrowOutUpRight',
  dock: 'PanelTopClose', arrow: 'ArrowRight', back: 'ArrowLeft', cross: 'X', stop: 'Square',
  send: 'ArrowUp', interface: 'Monitor', entry: 'LogIn', logic: 'GitBranch', data: 'Database', result: 'CheckCircle',
  integration: 'Plug', reload: 'RotateCw', file: 'FileText', copy: 'Copy', paperclip: 'Paperclip',
  markdown: 'FileCode', terminal: 'Terminal', flask: 'FlaskConical', atom: 'Atom', record: 'CircleDot',
  play: 'Play', pause: 'Pause', compare: 'GitCompareArrows', history: 'History', activity: 'Activity', braces: 'Braces', trash: 'Trash2',
}

export function svg<K extends keyof SVGElementTagNameMap>(tag: K, attributes: SVGAttributes = {}) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value))
  return element
}
export function icon(name: string) {
  const attributes = { width: 17, height: 17, 'stroke-width': 1.65, 'aria-hidden': 'true' }
  if (name !== 'logo') {
    const lucide = window.lucide
    return lucide.createElement(lucide[glyphs[name]], attributes)
  }
  const image = el('img', 'runfacet-mark')
  image.src = new URL('runfacet.svg', import.meta.url).href
  image.alt = ''
  image.width = image.height = 32
  image.draggable = false
  return image
}
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', ...children: (Child | Child[])[]) {
  const element = document.createElement(tag)
  if (className) element.className = className
  element.append(...children.flat().filter(child => child !== null && child !== undefined))
  return element
}
export function button(label: string, onClick: ((event: MouseEvent) => void) | null, options: ButtonOptions = {}) {
  const element = el('button', options.className || '', options.icon ? icon(options.icon) : null, options.only ? null : label)
  element.type = options.type || 'button'
  if (options.only) {
    element.dataset.tooltip = options.tooltip ?? label
    element.setAttribute('aria-label', label)
  }
  if (options.shortcut) element.dataset.shortcut = options.shortcut
  if (onClick) element.addEventListener('click', onClick)
  element.disabled = Boolean(options.disabled)
  return element
}
export function empty(symbol: string, title: string, description?: string, extra?: Child) {
  return el('div', 'empty', el('div', 'empty-icon', icon(symbol)), el('strong', '', title),
    description ? el('p', '', description) : null, extra)
}
export function titleBar(name: string, symbol: string, controls: Child[]) {
  return el('header', 'panel-title', icon(symbol), el('h2', '', name), el('span', 'spacer'), controls)
}

export function copyButton(label: string, text: string, actions: { copy(text: string): Promise<void>; report(err: unknown): void }, caption = false, optionsTooltip = 'Copy') {
  let reset: ReturnType<typeof setTimeout>
  const control = button(label, async () => {
    try {
      await actions.copy(text)
      feedback('Copied', 'check')
    } catch (error) {
      actions.report(error)
      feedback('Copy failed', 'cross')
    }
  }, { icon: 'copy', only: true, tooltip: optionsTooltip })
  if (caption) control.append('Copy')

  function feedback(hint: string, glyph: string) {
    clearTimeout(reset)
    control.replaceChildren(icon(glyph))
    if (caption) control.append(hint)
    control.dataset.tooltip = glyph === 'copy' ? optionsTooltip : hint
    control.classList.toggle('copied', glyph === 'check')
    control.setAttribute('aria-label', glyph === 'copy' ? label : hint)
    control.dispatchEvent(new CustomEvent('hint-change', { bubbles: true, detail: glyph !== 'copy' }))
    if (glyph !== 'copy') reset = setTimeout(() => feedback('Copy', 'copy'), 1550)
  }
  return control
}

export function paged<T>(container: HTMLElement, items: T[], row: (item: T) => HTMLElement) {
  const list = el('div')
  const more = button('Show more', append, { icon: 'down' })
  let cursor = 0
  function append() {
    const batch = items.slice(cursor, cursor + 30)
    list.append(...batch.map(row))
    cursor += batch.length
    more.hidden = cursor >= items.length
  }
  append()
  container.append(list, more)
}
