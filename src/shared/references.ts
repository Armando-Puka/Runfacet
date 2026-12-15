export function linkDestination(href: unknown) {
  if (typeof href !== 'string' || !href || href.length > 2000 ||
      /[\u0000-\u001f]/.test(href) || href.startsWith('#') || href.startsWith('//')) return null
  if (/^https?:\/\//i.test(href)) {
    try {
      const url = new URL(href)
      if (!url.username && !url.password) return { type: 'external' as const, url: url.href }
    } catch { /* Invalid website. */ }
    return null
  }
  const marker = /(?:#L(\d+)(?:-L?(\d+))?|:(\d+)(?:-(\d+))?(?::\d+)?)$/i.exec(href)
  let path = marker ? href.slice(0, marker.index) : href
  try {
    if (/^file:\/\//i.test(path)) {
      const local = new URL(path)
      if (local.hostname || local.search || local.hash) return null
      path = local.pathname.replace(/^\/([a-z]:\/)/i, '$1')
    }
    path = decodeURIComponent(path)
  } catch { return null }
  if (!path || /[\u0000-\u001f?#]/.test(path) || path.includes('\\') ||
      (!/^[a-z]:\//i.test(path) && /^[a-z][a-z+.-]*:/i.test(path))) return null
  const start = marker ? Number(marker[1] ?? marker[3]) : undefined
  const end = marker ? Number(marker[2] ?? marker[4] ?? start) : undefined
  if (start !== undefined && end !== undefined && (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start || end - start > 120)) return null
  return { type: 'source' as const, path, start, end }
}
