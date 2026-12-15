import type { Diagram, FunctionWatchState, WatchedRequest } from '../../shared/map-types.js'
import { button, el, icon } from '../dom.js'
import { indexFor } from '../map/function-view.js'
import { error, ms, status } from '../map/request-flow.js'
import { readableName } from '../map/map-labels.js'

export function requestSummary(request: WatchedRequest) {
  return status(request) + (request.elapsed === undefined ? '' : ' · ' + ms(request.elapsed))
}

export function requestView(map: Diagram, watch: FunctionWatchState, request: WatchedRequest,
    filter: { group: string }, inspect: (id: string) => void, pause: () => void) {
  const { byId } = indexFor(map)
  const queries = request.steps.filter(step => step.kind === 'query')
  const metric = (name: string, value: string, symbol: string) =>
    el('div', 'ev-metric', el('span', '', icon(symbol), name), el('strong', '', value))
  const stopped = watch.status === 'error'
  const head = el('header', 'ev-row',
    el('span', 'ev-live' + (watch.paused || stopped ? ' paused' : ''), stopped ? 'Capture stopped' : watch.paused ? 'Paused' : 'Live'),
    el('span', 'ev-truncate muted', watch.label || 'App preview'), el('span', 'spacer'),
    stopped ? null : button(watch.paused ? 'Resume' : 'Pause', pause, { icon: watch.paused ? 'play' : 'pause', className: 'button' }))
  const stats = el('div', 'ev-metrics',
    metric('Round trip', request.elapsed === undefined ? '—' : ms(request.elapsed), 'network'),
    metric('Server', request.serverMs === undefined ? '—' : ms(request.serverMs), 'server'),
    metric('DB calls', String(queries.length), 'database'))
  const filters = el('div', 'ev-row', el('strong', '', 'Request timeline'), el('span', 'spacer'))
  const list = el('ol', 'ev-trail')
  const span = Math.max(.001, request.serverMs ?? 0, ...request.steps.map(s =>
    s.at + (s.kind === 'query' ? s.duration ?? 0 : 0)))
  function row(group: string, glyph: string, label: string, note: string, time: string, id?: string,
      at?: number, duration?: number, failure = false) {
    const node = id && byId.get(id)
    const line = node ? button('', () => inspect(node.id), { className: 'ev-hop' }) : el('div', 'ev-hop')
    if (node) line.dataset.tooltip = 'Inspect ' + node.label + ' in Code'
    const bar = el('span', 'ev-waterfall')
    if (at !== undefined) {
      const mark = el('i')
      mark.style.left = 100 * at / span + '%'
      mark.style.width = 100 * (duration || 0) / span + '%'
      bar.append(mark)
      bar.dataset.tooltip = 'Server offset +' + ms(at) + (duration === undefined ? '' : ' · Duration ' + ms(duration))
    }
    line.append(el('span', 'request-icon', icon(glyph)), el('span', 'request-caption', el('strong', '', label),
      el('small', '', note)), bar, el('span', 'request-time', time), node ? icon('right') : el('span', 'ev-gap'))
    const item = el('li', 'ev-' + group + (failure ? ' failed' : ''), line)
    item.dataset.group = group
    list.append(item)
  }
  function fn(id: string, at?: number) {
    const node = byId.get(id)
    if (node) row(at === undefined ? 'client' : 'server', 'function', readableName(node),
      node.source ? node.source.path + ':' + node.source.start : node.detail, at === undefined ? 'Browser' : '+' + ms(at), id, at)
  }
  row('client', 'preview', watch.label || 'App preview', 'Browser action', '')
  for (const id of request.initiators ?? []) fn(id)
  if (request.received) row('server', 'server', 'Request received', 'Node.js HTTP', '0 ms', undefined, 0)
  for (const step of request.steps) {
    if (step.kind === 'enter') fn(step.id, step.at)
    else row('query', 'database', step.engine + ' · ' + step.operation, (step.failed ? 'Failed · ' : '') +
      'Started at +' + ms(step.at), step.duration === undefined ? '—' : ms(step.duration),
      step.owner, step.at, step.duration, step.failed)
  }
  if (request.serverMs !== undefined) row('server', 'server', request.aborted ? 'Server disconnected' : 'Response sent',
    'Server elapsed', ms(request.serverMs), undefined, request.serverMs, undefined, request.aborted)
  row('client', 'result', request.failed ? 'Request failed' : request.status ? 'Response received' : 'Waiting for response',
    'Browser · ' + status(request), request.elapsed === undefined ? '—' : ms(request.elapsed), undefined, undefined, undefined, !!error(request))
  function selectGroup(group: string) {
    filter.group = group
    for (const item of list.querySelectorAll('li')) item.hidden = group !== 'all' && group !== item.dataset.group
    for (const control of filters.querySelectorAll('button')) {
      control.setAttribute('aria-pressed', String(control.dataset.group === group))
    }
  }
  for (const [group, name] of [['all', 'All'], ['server', 'Server'], ['query', 'Database']]) {
    if (group !== 'all' && !list.querySelector('.ev-' + group)) continue
    const control = button(name, () => selectGroup(group), { className: 'ev-mode' })
    control.dataset.group = group
    filters.append(control)
  }
  selectGroup(list.querySelector('.ev-' + filter.group) ? filter.group : 'all')
  return el('article', 'ev-article ev-request', head,
    el('div', 'ev-row', el('h3', 'ev-heading', request.method + ' ' + request.path),
      el('span', 'ev-response' + (error(request) ? ' failed' : ''), status(request))),
    stats, request.truncated || watch.overflow ? el('p', 'ev-warning', 'Capture limit reached. Some activity is missing.') : null,
    !request.received && request.elapsed !== undefined ? el('p', 'ev-warning', 'No server activity was observed for this request.') : null,
    filters, list, el('p', 'muted', 'Offsets start at server arrival. Database durations measure driver calls.'))
}
