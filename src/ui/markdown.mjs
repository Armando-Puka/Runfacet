import MarkdownIt from '../../node_modules/markdown-it/dist/browser/markdown-it.esm.min.mjs'
import { linkDestination } from '../references.mjs'
import { button, el, icon } from './dom.mjs'

const markdown = new MarkdownIt({ html: false, linkify: true })
const validate = markdown.validateLink
markdown.validateLink = href => /^file:\/\//i.test(href) ? linkDestination(href)?.type === 'source' : validate(href)
markdown.renderer.rules.image = (tokens, index) => {
  const alt = tokens[index].children?.map(child => child.content).join('') || 'Image'
  return '<span class="markdown-image">' + markdown.utils.escapeHtml(alt) + '</span>'
}

function fileGlyph(name, directory) {
  const extension = name.toLowerCase().split('.').at(-1)
  if (directory) return el('span', 'file-glyph folder', icon('open'))
  if (['tsx', 'jsx'].includes(extension)) return el('span', 'file-glyph react', icon('atom'))
  if (['ts', 'mts', 'cts'].includes(extension)) return el('span', 'file-glyph typescript', 'TS')
  if (['js', 'mjs', 'cjs'].includes(extension)) return el('span', 'file-glyph javascript', 'JS')
  if (extension === 'json') return el('span', 'file-glyph configuration', '{}')
  return el('span', 'file-glyph', icon(extension === 'md' ? 'markdown' : 'file'))
}

export function sourceChip(reference, open, label) {
  const path = reference.path.replace(/\/+$/, '')
  const name = path.split('/').at(-1)
  const line = reference.start ? ' · L' + reference.start + (reference.end > reference.start ? '–' + reference.end : '') : ''
  const control = button('', open, { className: 'source-chip' })
  control.append(fileGlyph(name, reference.type === 'directory' || (!line && /\/$/.test(reference.path))),
    el('span', 'source-chip-label', name))
  if (line) control.append(el('span', 'source-chip-line', line))
  control.title = (label && label !== name ? label + '\n' : '') + path + line
  control.setAttribute('aria-label', 'Open ' + name + (reference.start ? ' at line ' + reference.start : ''))
  return control
}

export function renderMarkdown(text, actions) {
  const content = el('div', 'markdown')
  if (!text) return content
  const template = document.createElement('template')
  template.innerHTML = markdown.render(text)
  for (const anchor of template.content.querySelectorAll('a')) {
    const href = anchor.getAttribute('href')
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
    const copy = button('Copy code', async () => {
      await actions.copy(pre.textContent)
      copy.title = 'Copied'
    }, { icon: 'copy', only: true })
    const block = el('div', 'markdown-code', el('div', 'markdown-code-header', language || 'Code', copy))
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
