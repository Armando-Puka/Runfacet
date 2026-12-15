import type { FunctionAnalysis } from './function-analysis.js'
import type { Diagram, MapNode } from '../shared/map-types.js'

// The file map is already visible by the time call analysis completes.
// Add a disjoint graph under those same modules. Import paths and summary
// edge indices stay valid even if a user has a folder or path open.
export function addFunctions(map: Diagram, analysis: FunctionAnalysis) {
  const modules = new Map<string, MapNode>()
  for (const node of map.nodes) {
    if (node.kind !== 'module' || node.warning) continue
    modules.set(node.detail, node)
    node.functionCount = 0
  }

  const symbols = new Map<string, MapNode>()
  let functions = 0, calls = 0, crossFileCalls = 0
  for (const { id, name, kind, path, line, end, exported, signature, async, startOffset, endOffset } of analysis.functions) {
    const parent = modules.get(path)
    if (!parent) continue
    parent.functionCount!++
    if (kind !== 'module') functions++
    const node: MapNode = {
      id, label: name, kind: 'function', parent: parent.id, detail: path + ':' + line,
      source: { path, start: line, end: line },
      fn: { kind, startOffset, endOffset, signature, exported, async, end, inbound: 0, outbound: 0, recursive: false },
    }
    symbols.set(id, node)
    map.nodes.push(node)
  }

  for (const { from, to, lines } of analysis.calls) {
    const caller = symbols.get(from), target = symbols.get(to)
    if (!caller || !target || !lines.length) continue
    caller.fn!.outbound++
    target.fn!.inbound++
    if (caller === target) caller.fn!.recursive = true
    const path = caller.source!.path
    const label = lines.length === 1 ? 'Call at ' : lines.length + ' calls in '
    map.edges.push({
      from, to, sites: lines, source: { path, start: lines[0], end: lines[0] },
      reason: label + path + (lines.length === 1 ? ':' + lines[0] : ''),
    })
    calls += lines.length
    if (caller.parent !== target.parent) crossFileCalls += lines.length
  }
  Object.assign(map.project!, { functions, calls, crossFileCalls, functionScan: 'ready' })
}
