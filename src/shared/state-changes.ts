import { diffValues } from './run-comparison.js'

type Snapshot = Record<string, unknown>
interface Group { label: string; key?: string; before: unknown; after: unknown }

function groups(before: Snapshot, after: Snapshot): Group[] {
  const collections = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])
  const result = []
  const restBefore = {}, restAfter = {}
  for (const name of collections) {
    const a = before?.[name], b = after?.[name]
    const items = [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]
    const id = (item: Snapshot) => item?._id ?? item?.id
    if ((a == null || Array.isArray(a)) && (b == null || Array.isArray(b)) && items.length &&
        items.every(item => typeof id(item) === 'string' || typeof id(item) === 'number')) {
      const left = new Map<unknown, Snapshot>((a ?? []).map((item: Snapshot) => [id(item), item]))
      const right = new Map<unknown, Snapshot>((b ?? []).map((item: Snapshot) => [id(item), item]))
      for (const key of new Set([...left.keys(), ...right.keys()])) {
        const old = left.get(key), next = right.get(key)
        const label = next?.name ?? old?.name ?? name
        result.push({ label: typeof label === 'string' ? label : name, key: name + '/' + key, before: old, after: next })
      }
    } else {
      if (Object.hasOwn(before ?? {}, name)) Object.defineProperty(restBefore, name, { value: a, enumerable: true })
      if (Object.hasOwn(after ?? {}, name)) Object.defineProperty(restAfter, name, { value: b, enumerable: true })
    }
  }
  return [...result, { label: 'State', before: restBefore, after: restAfter }]
}

export function stateChanges(before: unknown, after: unknown, limit = 100) {
  const object = (value: unknown): value is Snapshot => value !== null && typeof value === 'object' && !Array.isArray(value)
  const snapshots: Group[] = object(before) && object(after) ? groups(before, after) : [{ label: 'State', before, after }]
  return snapshots.map(({ label, key, before, after }) => ({ label, key, rows: diffValues(before, after, limit) }))
    .filter(group => group.rows.length)
}
