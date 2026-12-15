import type { Panel, View } from './workspace.js'

export function dockLayout(panels: Panel[]) {
  const grid: Panel[][] = [['map', 'chat'], ['evidence', 'preview']]
  const rows = grid
    .map(row => row.filter(panel => panels.includes(panel)))
    .filter(row => row.length)
  return {
    areas: rows.map(row => row.length === 2 ? '"' + row[0] + ' . ' + row[1] + '"' : '"' + Array(3).fill(row[0]).join(' ') + '"')
      .join(' ". . ." '),
    columns: rows.flatMap((row, index) => row.length === 2 ? [index * 2 + 1] : []),
    splitRows: rows.length === 2,
  }
}

// Only All panels uses the original two-row grid. Focused views can pair
// any primary panel with a single inspector, even across grid rows.
export function workspacePanels(view: View, side: Panel | null, detached: Panel[], narrow = false): Panel[] {
  const panels: Panel[] = ['chat', 'map', 'evidence', 'preview']
  const available = panels.filter(id => !detached.includes(id))
  if (view === 'all' && !narrow) return available
  const primary = view !== 'all' && available.includes(view) ? view : available.find(id => id === side) ?? available[0]
  if (!primary) return []
  return !narrow && side && available.includes(side) && side !== primary ? [primary, side] : [primary]
}
