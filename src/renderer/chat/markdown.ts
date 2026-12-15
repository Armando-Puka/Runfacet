import type { Reference } from '../../shared/workspace.js'
import type { Report } from '../../shared/bridge.js'
import MarkdownIt from '../../../node_modules/markdown-it/dist/browser/markdown-it.esm.min.mjs'
import { linkDestination } from '../../shared/references.js'
import { button, copyButton, el, icon } from '../dom.js'

export interface ChatActions {
  report: Report
  open(href: string): Promise<void>
  copy(value: string): Promise<void>
  files(query: string): Promise<string[]>
  choose(folder: boolean): Promise<string[] | void>
  drop(files: File[]): Promise<string[] | void>
}

const markdown = new MarkdownIt({ html: false, linkify: true })
const validate = markdown.validateLink
markdown.validateLink = href => /^file:\/\//i.test(href) ? linkDestination(href)?.type === 'source' : validate(href)
markdown.renderer.rules.image = (tokens, index) => {
  const alt = tokens[index].children?.map(child => child.content).join('') || 'Image'
  return '<span class="markdown-image">' + markdown.utils.escapeHtml(alt) + '</span>'
}

export function codeTokens(line: string) {
  const pattern = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(\/\/.*$|# .*$)|\b(const|let|async|await|new|return|function|import|from|export|if|else|class|true|false|null|undefined|type|interface|throws|throw|def|for|in)\b|\b(\d+(?:\.\d+)?)\b/g
  const tokens = []
  let last = 0
  for (const match of line.matchAll(pattern)) {
    tokens.push(line.slice(last, match.index), el('span', match[1] ? 'syntax-string' :
      match[2] ? 'syntax-comment' : match[3] ? 'syntax-keyword' : 'syntax-number', match[0]))
    last = match.index + match[0].length
  }
  tokens.push(line.slice(last))
  return tokens
}

function fileGlyph(name: string, directory: boolean) {
  const extension = name.toLowerCase().split('.').at(-1) ?? ''
  if (directory) return el('span', 'file-glyph folder', icon('open'))
  if (['tsx', 'jsx'].includes(extension)) return el('span', 'file-glyph react', icon('atom'))
  if (['ts', 'mts', 'cts'].includes(extension)) return el('span', 'file-glyph typescript', 'TS')
  if (['js', 'mjs', 'cjs'].includes(extension)) return el('span', 'file-glyph javascript', 'JS')
  if (extension === 'json') return el('span', 'file-glyph configuration', '{}')
  return el('span', 'file-glyph', icon(extension === 'md' ? 'markdown' : 'file'))
}

export function sourceChip(reference: Reference, open: () => void, label?: string) {
  const path = reference.path.replace(/\/+$/, '')
  const name = path.split('/').at(-1) ?? path
  const line = reference.start ? ' · L' + reference.start + (reference.end && reference.end > reference.start ? '–' + reference.end : '') : ''
  const control = button('', open, { className: 'source-chip' })
  control.append(fileGlyph(name, reference.type === 'directory' || (!line && /\/$/.test(reference.path))),
    el('span', 'source-chip-label', name))
  if (line) control.append(el('span', 'source-chip-line', line))
  control.dataset.tooltip = (label && label !== name ? label + '\n' : '') + path + line
  control.setAttribute('aria-label', 'Open ' + name + (reference.start ? ' at line ' + reference.start : ''))
  return control
}

export function renderMarkdown(text: string, actions: ChatActions) {
  const content = el('div', 'markdown')
  if (!text) return content
  const template = document.createElement('template')
  template.innerHTML = markdown.render(text)
  for (const anchor of template.content.querySelectorAll('a')) {
    const href = anchor.getAttribute('href') ?? ''
    const target = linkDestination(href)
    if (target?.type === 'source') {
      anchor.replaceWith(sourceChip(target, () => actions.open(href), anchor.textContent))
    } else if (target?.type === 'external') {
      anchor.className = 'markdown-web-link'
      anchor.addEventListener('click', event => { event.preventDefault(); void actions.open(href) })
    } else anchor.replaceWith(...anchor.childNodes)
  }
  for (const pre of template.content.querySelectorAll('pre')) {
    const code = pre.firstElementChild
    const language = [...(code?.classList ?? [])].find(value => value.startsWith('language-'))?.slice(9)
    const raw = pre.textContent
    if (code && language && raw.length <= 32000) {
      code.replaceChildren(...raw.split('\n').flatMap((line, i) => [i ? '\n' : '', el('span', 'snippet-line', codeTokens(line))]))
    }
    const copy = copyButton('Copy code', raw, actions, true)
    const wrap = button('Wrap code', () => {
      const wrapped = pre.classList.toggle('wrapped')
      wrap.setAttribute('aria-pressed', String(wrapped))
      wrap.dataset.tooltip = wrapped ? 'Turn off wrapping' : 'Wrap code'
    }, { icon: 'wrap', only: true })
    const block = el('div', 'markdown-code', el('div', 'markdown-code-header',
      el('strong', '', language || 'Code'), el('span', 'spacer'), wrap, copy))
    pre.replaceWith(block)
    block.append(pre)
  }
  for (const table of template.content.querySelectorAll('table')) {
    const wrapper = el('div', 'markdown-table')
    table.replaceWith(wrapper)
    wrapper.append(table)
  }
  content.append(template.content)
  return content
}
