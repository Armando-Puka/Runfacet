export type Size = { width: number; height: number }

export function localAddress(input: string) {
  const invalid = 'Use a local address such as localhost:3000.'
  if (typeof input !== 'string' || input.length > 1800) throw new Error(invalid)
  let value = input.trim()
  if (/^\d{1,5}$/.test(value)) value = 'localhost:' + value
  if (/^(localhost|127\.0\.0\.1|\[::1\])([:/?#]|$)/i.test(value)) value = 'http://' + value
  const url = URL.parse(value)
  if (!url || !['http:', 'https:'].includes(url.protocol) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password ||
      url.href.length > 1800) throw new Error(invalid)
  return url
}

export function recentOrigins(values: unknown) {
  const origins = new Set<string>()
  if (Array.isArray(values)) {
    for (const value of values) {
      try { origins.add(localAddress(value).origin) } catch { continue }
      if (origins.size === 4) break
    }
  }
  return [...origins]
}

export function validSize(size: Size) {
  return !!size && [size.width, size.height].every(n => Number.isInteger(n) && n >= 240 && n <= 2560)
}

// Use integer DIP bounds for the native view. Keep the guest's CSS viewport
// fixed while the surrounding workspace or activity drawer changes size.
export function fitViewport(area: Size, size?: Size) {
  if (!size) return { ...area, scale: 1 }
  const scale = Math.min(1, Math.max(1, area.width - 32) / size.width, Math.max(1, area.height - 32) / size.height)
  return { width: Math.ceil(size.width * scale), height: Math.ceil(size.height * scale), scale }
}

export interface CapturedEvent {
  id: string
  at: number
  kind: 'http' | 'click' | 'change'
  label: string
  actionId?: string | null
  path: string
  control?: string
  method?: string
  status?: number | null
  error?: string | null
  duration?: number
}

export const failedEvent = (event: CapturedEvent) => !!event.error || (event.status ?? 0) >= 400

export function filterEvents(events: CapturedEvent[], group: string, text: string) {
  const query = text.trim().toLowerCase()
  return events.filter(event => {
    if (group === 'errors' && !failedEvent(event)) return false
    if (group === 'network' && event.kind !== 'http') return false
    if (group === 'actions' && event.kind === 'http') return false
    return !query || [event.label, event.kind, event.path, event.error, event.status]
      .some(value => value != null && String(value).toLowerCase().includes(query))
  })
}
