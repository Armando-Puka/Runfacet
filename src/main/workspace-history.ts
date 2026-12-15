import type { Repository } from '../shared/workspace.js'
import type { Recent } from '../shared/bridge.js'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, sep } from 'node:path'
import { homedir } from 'node:os'
import { localRepository, parsePullRequest, parseRemote } from './repository.js'

type HistoryItem = Omit<Recent, 'title' | 'location'> & { source: string }

// Store the original source. Remote checkout directories are temporary, and
// repository IDs for imported snapshots change as new commits arrive.
function sourceInfo(kind: string, source: unknown) {
  if (typeof source !== 'string' || source.includes('\0')) throw new Error('Invalid workspace source.')
  if (kind === 'local' && isAbsolute(source)) return { title: basename(source) || source, url: source }
  if (kind === 'remote') return parseRemote(source)
  if (kind === 'pull') return parsePullRequest(source)
  throw new Error('Unknown workspace source.')
}

export async function reopenLocal(source: string) {
  const repo = await localRepository(source).catch(() => null)
  // A moved checkout might now be a subdirectory of another repository.
  if (repo?.root !== source) throw new Error('This checkout is unavailable or moved. Choose its folder again to reopen it.')
  return repo
}

export class WorkspaceHistory {
  #file
  #items: HistoryItem[] = []

  constructor(directory: string) {
    this.#file = join(directory, 'workspaces.json')
    try {
      const saved = JSON.parse(readFileSync(this.#file, 'utf8'))
      if (!Array.isArray(saved)) return
      for (const item of saved) {
        try {
          const { id, kind, source, opened } = item
          if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id) || !Number.isFinite(opened) || Math.abs(opened) > 8.64e15) continue
          const { url } = sourceInfo(kind, source)
          if (this.#items.some(row => row.id === id || row.kind === kind && row.source === url)) continue
          const startup = kind === 'local' && item.startup === true && !this.startup
          this.#items.push({ id, kind, source: url, opened, pinned: item.pinned === true, startup })
        } catch { /* One invalid entry should not hide the other workspaces. */ }
      }
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) console.warn('Could not load workspace history.')
    }
  }

  get startup() { return this.#items.find(item => item.startup) }

  get(id: string) {
    const item = this.#items.find(row => row.id === id)
    if (!item) throw new Error('This workspace is no longer in your history.')
    return item
  }

  list() {
    const home = homedir() + sep
    return this.#items.map(({ source, ...item }) => ({
      ...item, title: sourceInfo(item.kind, source).title,
      location: item.kind === 'local' && source.startsWith(home) ? '~' + sep + source.slice(home.length) : source,
    })).sort((a, b) => Number(b.pinned) - Number(a.pinned))
  }

  #save(items: HistoryItem[]) {
    mkdirSync(dirname(this.#file), { recursive: true, mode: 0o700 })
    writeFileSync(this.#file + '.tmp', JSON.stringify(items), { mode: 0o600 })
    renameSync(this.#file + '.tmp', this.#file)
    this.#items = items
  }

  remember(repo: Repository) {
    if (repo.kind === 'experiment') return
    const kind = repo.kind
    const { url: source } = sourceInfo(kind, kind === 'local' ? repo.root : repo.source)
    const previous = this.#items.find(item => item.kind === kind && item.source === source)
    const row = { id: previous?.id ?? randomUUID(), kind, source, opened: Date.now(),
      pinned: previous?.pinned ?? false, startup: previous?.startup ?? false }
    let recent = 0
    this.#save([row, ...this.#items.filter(item => item !== previous)]
      .filter(item => item.pinned || item.startup || ++recent <= 20))
  }

  change(id: string, op: string) {
    const selected = this.get(id)
    if (op === 'remove') this.#save(this.#items.filter(item => item !== selected))
    else if (op === 'pin') this.#save(this.#items.map(item => item === selected ? { ...item, pinned: !item.pinned } : item))
    else if (op === 'startup' && selected.kind === 'local') {
      this.#save(this.#items.map(item => ({ ...item, startup: item === selected && !item.startup })))
    } else throw new Error('Unknown workspace action.')
    return this.list()
  }
}
