import type { Act } from '../../shared/bridge.js'
import type { Diagram, FunctionHit, FunctionWatchState, MapEdge } from '../../shared/map-types.js'
import { button, el, icon } from '../dom.js'
import { databaseId } from './request-flow.js'
import { indexFor } from './function-view.js'

const limit = 12

// Keep cards in a stable order as counters change. For large frames show
// the most recently observed functions and preserve anything being inspected.
export function liveGraph(map: Diagram, watch: FunctionWatchState, selected: string | null, relation: MapEdge | null) {
  const index = indexFor(map)
  const hits = new Map(watch.hits.map(hit => [hit.id, hit]))
  const pinned = new Set([selected, relation?.from, relation?.to])
  const queries = watch.requests.flatMap(request => request.steps.filter(step => step.kind === 'query'))
  const capacity = queries.length ? limit - 1 : limit
  const latest = watch.hits.length <= capacity ? watch.hits : watch.hits.toSorted((a, b) =>
    Number(pinned.has(b.id)) - Number(pinned.has(a.id)) || b.revision - a.revision).slice(0, capacity)
  const ids = new Set(latest.map(hit => hit.id))
  const nodes = watch.hits.filter(hit => ids.has(hit.id)).map(hit => index.byId.get(hit.id)!)
  const edges = nodes.flatMap(node => index.outgoing.get(node.id)?.filter(edge => ids.has(edge.to)) ?? [])
  for (const request of watch.requests) {
    const from = request.initiators?.at(-1)
    const first = request.steps.find(step => step.kind === 'enter')
    if (!from || !first || !ids.has(from) || !ids.has(first.id) ||
        edges.some(edge => edge.from === from && edge.to === first.id)) continue
    edges.push({ from, to: first.id, network: true, reason: 'HTTP request from the browser to the first observed server function.' })
  }
  if (queries.length) {
    const engines = [...new Set(queries.map(step => step.engine))].join(' · ')
    const detail = [...new Set(queries.map(step => step.operation))].join(' · ')
    nodes.push({ id: databaseId, label: engines, detail, kind: 'data', parent: null })
    for (const owner of new Set(queries.map(step => step.owner))) {
      if (owner && ids.has(owner)) edges.push({
        from: owner, to: databaseId, database: true, reason: 'Database call observed in the server stack. Inspect request flow.',
      })
    }
  }
  return { nodes, edges, hits, queries }
}

const count = (n: number, word: string) => n.toLocaleString() + ' ' + word + (n === 1 ? '' : 's')

export function activityText(hit: FunctionHit) {
  return [hit.calls && count(hit.calls, 'browser hit'), hit.server && count(hit.server, 'server call'), hit.reports && count(hit.reports, 'reported step')].filter(Boolean).join(' · ')
}

export function liveControls(act: Act, find: () => void) {
  const phase = el('span', 'watch-phase')
  const label = el('strong')
  const browse = button('', find, { icon: 'list' })
  const counter = el('span')
  browse.append(counter)
  browse.dataset.tooltip = 'Browse all observed functions'
  const pause = button('', () => act('pause-watch'))
  const clear = button('Clear activity', () => act('reset-watch'), { icon: 'reset', only: true })
  const exit = button('Stop watching functions', () => act('stop-watch'), { icon: 'stop', only: true })
  const bar = el('div', 'watch-bar', phase, label, el('span', 'spacer'), browse, pause, clear, exit)
  const calls = el('span', 'watch-calls')
  calls.dataset.tooltip = 'V8 execution hits include async resumptions and can include background work.'
  const server = el('span', 'watch-server')
  server.dataset.tooltip = 'Function entries observed while the Node server handled a preview request.'
  const reports = el('span', 'watch-reports')
  reports.dataset.tooltip = 'The connected app reported these steps with a matching function location.'
  const links = el('span')
  links.dataset.tooltip = 'Solid arrows show calls found in source. Dashed arrows show observed HTTP and database activity.'
  const missing = el('span', 'watch-missing')
  missing.dataset.tooltip = 'Could not match these calls to project source. Try refreshing the map or enabling inline source maps.'
  const legend = el('div', 'watch-legend', calls, server, reports, missing, el('span', 'spacer'), links)
  const heading = el('h3')
  const hint = el('p')
  const empty = el('div', 'map-start watch-empty', el('div', 'watch-signal', icon('activity')), heading, hint)
  let lastRevision = -1
  function update(watch: FunctionWatchState, hasDatabase: boolean) {
    const { paused, label: action, hits, unmatched } = watch
    const ready = watch.status === 'live'
    phase.classList.toggle('paused', paused)
    phase.textContent = paused ? 'Paused' : ready ? 'Live' : 'Starting'
    label.textContent = action || 'App preview'
    label.dataset.tooltip = action || 'Watching the connected app'
    const total = watch.overflow ? hits.length.toLocaleString() + '+ functions' : count(hits.length, 'function')
    const visible = hasDatabase ? limit - 1 : limit
    counter.textContent = hits.length > visible ? visible + ' of ' + total : total
    browse.disabled = !hits.length
    clear.disabled = !action && !hits.length && !unmatched
    pause.disabled = !ready
    const caption = paused ? 'Resume' : 'Pause'
    if (pause.textContent !== caption) {
      pause.replaceChildren(icon(paused ? 'play' : 'pause'), caption)
      pause.dataset.tooltip = paused ? 'Resume live updates' : 'Freeze the map while the app keeps running'
    }
    const steps = hits.reduce((sum, hit) => sum + hit.reports, 0)
    calls.textContent = count(hits.reduce((sum, hit) => sum + hit.calls, 0), 'browser hit')
    const entries = hits.reduce((sum, hit) => sum + (hit.server ?? 0), 0)
    server.hidden = !entries
    server.textContent = count(entries, 'server call')
    links.textContent = watch.requests.length ? 'Solid · Static    Dashed · Observed' : 'Static calls'
    reports.hidden = !steps
    reports.textContent = count(steps, 'reported step')
    missing.hidden = !unmatched
    missing.textContent = unmatched.toLocaleString() + ' unmatched'
    empty.hidden = !!hits.length || hasDatabase
    empty.classList.toggle('waiting', !!action && !paused && !unmatched)
    if (!empty.hidden) {
      heading.textContent = paused ? 'Updates paused' : !ready ? 'Connecting to the preview…' :
        unmatched ? 'No matching functions yet' : action ? 'Waiting for project functions' : 'Click something in App preview'
      hint.textContent = paused ? 'Resume to see functions as they run.' : unmatched ?
        'Check that the app matches this project. Refresh the project map or enable inline source maps in your dev server.' :
        action ? 'No project code has matched this click yet. Try another control or check your source maps.' :
        'Matching project functions will light up here. Each click starts a fresh view.'
    }
  }

  function illuminate(frame: HTMLElement, graph: ReturnType<typeof liveGraph>, watch: FunctionWatchState) {
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    for (const card of frame.querySelectorAll<HTMLElement>('.map-node')) {
      const hit = graph.hits.get(card.dataset.id!)
      const select = card.querySelector<HTMLButtonElement>('.node-select')!
      if (card.dataset.id === databaseId) {
        const n = graph.queries.length
        if (!n || select.dataset.queries === String(n)) continue
        select.dataset.queries = String(n)
        select.querySelector('.watch-hit')!.textContent = '×' + n
        select.dataset.tooltip = graph.queries.map(step => step.operation).slice(0, 12).join(' → ') + '\nInspect request flow'
        select.setAttribute('aria-description', count(n, 'database call'))
      } else {
        if (!hit || select.dataset.revision === String(hit.revision)) continue
        select.dataset.revision = String(hit.revision)
        const badge = select.querySelector<HTMLElement>('.watch-hit') ?? el('span', 'watch-hit')
        if (!badge.isConnected) {
          select.querySelector('.node-head')!.append(badge)
          select.dataset.baseTooltip = select.dataset.tooltip
        }
        card.classList.toggle('reported', !hit.calls && !hit.server)
        card.classList.toggle('backend', !!hit.server)
        const total = hit.calls + (hit.server ?? 0)
        badge.textContent = total ? '×' + total.toLocaleString() : count(hit.reports, 'step')
        select.dataset.tooltip = activityText(hit) + '\n' + select.dataset.baseTooltip
        select.setAttribute('aria-description', activityText(hit))
      }
      if (reduced || watch.paused || (hit?.revision ?? watch.revision) <= lastRevision) continue
      select.getAnimations().filter(a => a.id === 'pulse').forEach(a => a.cancel())
      select.animate([
        { boxShadow: '0 0 0 2px var(--accent), 0 0 34px color-mix(in srgb, var(--accent) 53%, transparent)', scale: '1.025' },
        { boxShadow: '0 0 0 8px transparent, 0 0 12px transparent', scale: '1' },
      ], { id: 'pulse', duration: 1150, easing: 'cubic-bezier(.16,.68,.32,1)' })
    }
    lastRevision = watch.revision
  }
  return { bar, legend, empty, update, illuminate, reset() { lastRevision = -1 } }
}
