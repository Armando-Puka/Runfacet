import type { Reference, Repository } from '../shared/workspace.js'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { open, realpath, stat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'

type Root = Pick<Repository, 'root'>

const execute = promisify(execFile)
const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const secret = /^(?:\.git|\.codex|\.env(?:\..*)?|\.npmrc|\.netrc|\.aws|\.ssh|id_(?:rsa|ed25519)|.*\.(?:pem|key|p12|pfx))$/i
const managedFetchers = new Set(['https', 'ssh'])

function cleanGitEnv() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
  return { ...env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_OPTIONAL_LOCKS: '0' }
}

async function git(cwd: string, args: string[], options: { isolated?: boolean; timeout?: number; maxBuffer?: number } = {}) {
  const env = cleanGitEnv()
  if (options.isolated) Object.assign(env, { GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_CONFIG_NOSYSTEM: '1' })
  const { stdout } = await execute('git', [
    '-c', 'core.hooksPath=' + join(cwd, '.git', 'runfacet-disabled-hooks'),
    '-c', 'core.fsmonitor=false',
    '-c', 'protocol.allow=never',
    ...[...managedFetchers].flatMap(protocol => ['-c', 'protocol.' + protocol + '.allow=always']),
    ...args,
  ], { cwd, env, timeout: options.timeout ?? 20_000, maxBuffer: options.maxBuffer ?? 4_000_000, windowsHide: true })
  return stdout
}

export function parseRemote(input: string) {
  const text = input.trim()
  const scp = /^git@([a-z0-9.-]+):([a-z0-9._/-]+)$/i.exec(text)
  let url
  try { url = new URL(scp ? 'ssh://git@' + scp[1] + '/' + scp[2] : text) }
  catch { throw new Error('Enter an HTTPS or SSH Git repository URL.') }
  const path = url.pathname.replace(/\/+$/, '')
  if (!['https:', 'ssh:'].includes(url.protocol) || !url.hostname || !path || url.password ||
      (url.username && !(url.protocol === 'ssh:' && /^[a-z0-9._-]+$/i.test(url.username))) || url.search || url.hash ||
      !/^\/[a-z0-9._~/-]+$/i.test(path) || path.includes('//')) {
    throw new Error('Use a repository URL without embedded credentials, query parameters, or fragments.')
  }
  url.pathname = path
  return { url: url.href, title: basename(path, '.git') }
}

export function parsePullRequest(input: string) {
  let url
  try { url = new URL(input.trim()) } catch { throw new Error('Enter a GitHub pull request URL.') }
  const match = /^\/([a-z0-9_.-]+)\/([a-z0-9_.-]+)\/pull\/([1-9]\d{0,9})(?:\/(?:files|commits|checks))?\/?$/i.exec(url.pathname)
  if (url.origin !== 'https://github.com' || url.username || url.password || !match) {
    throw new Error('Use a GitHub pull request URL such as https://github.com/owner/repo/pull/123.')
  }
  const [, owner, repo, number] = match
  const slug = owner + '/' + repo
  return { slug, number: Number(number), title: repo + ' #' + number,
    url: 'https://github.com/' + slug + '/pull/' + number,
    remote: 'https://github.com/' + slug + '.git' }
}

async function githubPullRequest(request: ReturnType<typeof parsePullRequest>) {
  const endpoint = 'repos/' + request.slug + '/pulls/' + request.number
  let data: { head: { sha: string }; base: { sha: string; ref: string; repo: { full_name: string } } }
  try {
    const { stdout } = await execute('gh', ['api', '--hostname', 'github.com', endpoint], {
      cwd: process.resourcesPath ?? process.cwd(), timeout: 12_000, maxBuffer: 1_000_000, windowsHide: true,
    })
    data = JSON.parse(stdout)
  } catch {
    const response = await fetch('https://api.github.com/' + endpoint, {
      headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(12_000), redirect: 'error',
    })
    if (!response.ok) throw new Error('GitHub returned ' + response.status + '. Check the pull request URL or your local GitHub CLI sign-in.')
    data = await response.json()
  }
  if (!sha.test(data.head?.sha) || !sha.test(data.base?.sha) || !data.base?.ref ||
      data.base?.repo?.full_name?.toLowerCase() !== request.slug.toLowerCase()) {
    throw new Error('GitHub did not return a usable head and base for this pull request.')
  }
  return { ...request, head: data.head.sha, base: data.base.sha, baseRef: data.base.ref }
}

function identity(...parts: string[]) {
  return createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 24)
}

export async function localRepository(path: string) {
  let root
  try { root = await realpath((await git(path, ['rev-parse', '--show-toplevel'])).trim()) }
  catch { throw new Error('Choose a folder inside a Git working tree.') }
  const branch = await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']).then(value => value.trim(), () => 'Detached HEAD')
  const revision = await git(root, ['rev-parse', '--verify', 'HEAD']).then(value => value.trim(), () => null)
  return { id: identity(root), root, title: basename(root), branch, revision, kind: 'local' as const }
}

export async function importRepository(kind: string, input: string, cache: string): Promise<Repository> {
  if (kind !== 'remote' && kind !== 'pull') throw new Error('Choose a repository source.')
  const remote = kind === 'remote' ? parseRemote(input) : null
  const pull = kind === 'pull' ? await githubPullRequest(parsePullRequest(input)) : null
  const source = pull?.url ?? remote!.url
  await mkdir(cache, { recursive: true, mode: 0o700 })
  const root = await mkdtemp(join(cache, 'checkout-'))
  try {
    await git(root, ['init', '--quiet', '--template='], { isolated: true })
    const url = pull?.remote ?? remote!.url
    const fetchArgs = ['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--', url]
    const fetchOptions = { timeout: 180_000 }
    let revision, base, branch
    if (pull) {
      await git(root, [...fetchArgs, 'refs/pull/' + pull.number + '/head:refs/runfacet/head', pull.base], fetchOptions)
      revision = (await git(root, ['rev-parse', 'refs/runfacet/head'])).trim()
      if (revision !== pull.head) throw new Error('The pull request changed during import. Open it again to get a consistent snapshot.')
      base = (await git(root, ['merge-base', pull.base, revision])).trim()
      branch = 'PR #' + pull.number + ' → ' + pull.baseRef
    } else {
      const advertised = (await git(root, ['ls-remote', '--symref', '--', url, 'HEAD'], fetchOptions)).split('\n')
      const branchMatch = /^ref: refs\/heads\/(.+)\tHEAD$/.exec(advertised[0])
      branch = branchMatch?.[1] ?? 'Remote HEAD'
      await git(root, [...fetchArgs, 'HEAD:refs/runfacet/head'], fetchOptions)
      revision = (await git(root, ['rev-parse', 'refs/runfacet/head'])).trim()
      const advertisedHead = advertised.find(line => /^[a-f0-9]+\tHEAD$/.test(line))?.split('\t')[0]
      if (advertisedHead !== revision) throw new Error('The remote HEAD changed during import. Try opening it again.')
    }
    await git(root, ['-c', 'core.symlinks=false', 'checkout', '--quiet', '--detach', revision], {
      isolated: true, timeout: 120_000,
    })
    return { id: identity(source, revision, base ?? ''), root, title: pull?.title ?? remote!.title,
      source, branch, revision, base, kind, managed: true }
  } catch (error) {
    await rm(root, { recursive: true, force: true })
    if (error instanceof Error && ('cmd' in error || 'code' in error && error.code === 'ETIMEDOUT')) {
      throw new Error('Git could not fetch or check out this repository. Verify its URL, your Git credentials, and network access.')
    }
    throw error
  }
}

export async function createExperiment(workspace: Repository, baseDir: string) {
  const revision = workspace.kind === 'local'
    ? await git(workspace.root, ['rev-parse', '--verify', 'HEAD']).then(value => value.trim(), () => null)
    : workspace.revision
  if (!revision || !sha.test(revision)) throw new Error('An experiment needs a committed revision. Commit the version you want to test, then try again.')
  await mkdir(baseDir, { recursive: true, mode: 0o700 })
  const container = await mkdtemp(join(baseDir, 'experiment-'))
  const root = join(container, 'checkout')
  try {
    await mkdir(root)
    await git(root, ['init', '--quiet', '--template='], { isolated: true })
    await git(root, ['-c', 'protocol.file.allow=always', 'fetch', '--quiet', '--no-tags',
      '--no-recurse-submodules', '--', workspace.root, revision + ':refs/runfacet/base'], { isolated: true, timeout: 120_000 })
    await git(root, ['-c', 'core.symlinks=false', 'checkout', '--quiet', '--detach', revision], { isolated: true, timeout: 120_000 })
    await mkdir(join(container, 'scratch'))
    const metadata = { title: workspace.title, revision }
    await writeFile(join(container, 'experiment.json'), JSON.stringify(metadata), { mode: 0o600 })
    return await loadExperiment(baseDir, basename(container))
  } catch (error) {
    await rm(container, { recursive: true, force: true })
    if (error instanceof Error && 'cmd' in error) throw new Error('Git could not create an isolated checkout from this revision.')
    throw error
  }
}

export async function loadExperiment(baseDir: string, id: string) {
  if (!/^experiment-[a-zA-Z0-9]{6}$/.test(id)) throw new Error('Choose a saved Runfacet experiment.')
  const container = join(await realpath(baseDir), id)
  const root = join(container, 'checkout')
  const scratch = join(container, 'scratch')
  if (await realpath(root) !== root || await realpath(scratch) !== scratch) throw new Error('The experiment checkout moved.')
  const metadata = JSON.parse(await readFile(join(container, 'experiment.json'), 'utf8'))
  if (typeof metadata.title !== 'string' || !metadata.title || !sha.test(metadata.revision)) throw new Error('The experiment metadata is invalid.')
  const checkout = await localRepository(root)
  if (checkout.root !== root) throw new Error('The experiment Git checkout moved.')
  return { ...checkout, id, title: metadata.title + ' · Experiment', kind: 'experiment' as const, revision: metadata.revision,
    branch: 'Experiment', scratch }
}

export async function listExperiments(baseDir: string) {
  const entries = await readdir(baseDir, { withFileTypes: true }).catch(() => [])
  const records = await Promise.all(entries.filter(entry => entry.isDirectory()).map(async entry => {
    if (!/^experiment-[a-zA-Z0-9]{6}$/.test(entry.name)) return null
    const file = join(baseDir, entry.name, 'experiment.json')
    try {
      const { title, revision } = JSON.parse(await readFile(file, 'utf8'))
      if (typeof title !== 'string' || !sha.test(revision)) return null
      return { id: entry.name, title, revision, at: (await stat(file)).mtimeMs }
    } catch { return null }
  }))
  return records.filter(record => record !== null).sort((a, b) => b.at - a.at).slice(0, 20)
}

export async function openWorkspaceFile(workspace: Root, value: unknown, maxBytes: number) {
  const path = repositoryPath(value)
  const target = await realpath(resolve(workspace.root, path))
  if (relative(workspace.root, target) !== path.split('/').join(sep)) throw new Error('Choose a file directly in this checkout.')
  const metadata = await stat(target)
  if (!metadata.isFile() || metadata.size > maxBytes) throw new Error('The file exceeds the allowed size.')
  const handle = await open(target, 'r')
  try {
    const data = Buffer.alloc(Math.min(metadata.size + 1, maxBytes + 1))
    const { bytesRead } = await handle.read(data)
    if (bytesRead > maxBytes || bytesRead > metadata.size) throw new Error('The file exceeds the allowed size or changed while reading.')
    return new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, bytesRead))
  } finally { await handle.close() }
}

export async function resolveReference(workspace: Root, reference: Reference) {
  if (reference?.type !== 'source') throw new Error('Choose a file or folder from this checkout.')
  const input = reference.path.replace(/\/+$/, '')
  try {
    const candidate = isAbsolute(input) ? input : resolve(workspace.root, repositoryPath(input))
    const target = await realpath(candidate)
    const path = repositoryPath(relative(workspace.root, target).split(sep).join('/'))
    const info = await stat(target)
    if (!info.isDirectory()) {
      const { first, last } = await readSource(workspace, { ...reference, path })
      return { source: { path, start: first, end: last } }
    }
    const children = await readdir(target, { withFileTypes: true })
    const entries = children.flatMap<Reference>(entry => {
      if (!entry.isFile() && !entry.isDirectory()) return []
      try { return [{ path: repositoryPath(path + '/' + entry.name), type: entry.isDirectory() ? 'directory' : 'source' }] }
      catch { return [] }
    }).sort((a, b) => Number(b.type === 'directory') - Number(a.type === 'directory') || a.path.localeCompare(b.path))
    return { directory: { path, entries: entries.slice(0, 200) } }
  } catch { throw new Error('This citation must point to an available file, line range, or folder in the current checkout.') }
}

export function repositoryPath(path: unknown) {
  if (typeof path !== 'string' || path.length > 500 || /[\\:\u0000-\u001f]/.test(path) || isAbsolute(path) ||
      path.split('/').some(part => !part || part === '.' || part === '..' || secret.test(part))) {
    throw new Error('Choose a source file inside the selected repository.')
  }
  return path
}

export async function readSource(workspace: Root, reference: Reference, wholeFile = false) {
  const path = repositoryPath(reference?.path)
  const target = await realpath(resolve(workspace.root, path))
  const inside = relative(workspace.root, target)
  if (inside !== path.split('/').join(sep)) throw new Error('Source links must refer directly to files in this repository.')
  const metadata = await stat(target)
  if (!metadata.isFile() || metadata.size > 512_000) throw new Error('Only text source files up to 512 KB can be opened.')
  const handle = await open(target, 'r')
  try {
    const buffer = Buffer.alloc(Math.min(metadata.size + 1, 512_001))
    const { bytesRead } = await handle.read(buffer)
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead))
    if (text.includes('\0')) throw new Error('The selected file is binary.')
    const lines = text.split(/\r?\n/)
    const first = reference.start ?? 1
    const last = reference.end ?? first
    if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || first > lines.length ||
        last < first || last > lines.length || last - first > 120) throw new Error('The cited line range is outside the file or too large.')
    if (wholeFile) return { path, first, last, offset: 0, lines }
    const offset = Math.max(0, first - 5)
    return { path, first, last, offset, lines: lines.slice(offset, last + 4) }
  } finally {
    await handle.close()
  }
}

function comparisonRefs({ kind, revision, base }: Repository) {
  if (kind === 'pull' && base && revision) return [base, revision]
  return [kind === 'experiment' && revision ? revision : 'HEAD']
}

async function changedPaths(workspace: Repository) {
  const compare = comparisonRefs(workspace)
  const output = !workspace.revision ? '' : await git(workspace.root, [
    'diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '-z', ...compare, '--',
  ])
  const paths = output.split('\0').filter(Boolean)
  if (['local', 'experiment'].includes(workspace.kind)) {
    const untracked = await git(workspace.root, ['ls-files', '--others', '--exclude-standard', '-z'])
    paths.push(...untracked.split('\0').filter(Boolean))
  }
  return [...new Set(paths)].filter(path => { try { return repositoryPath(path) } catch { return false } }).slice(0, 250)
}

export async function readChanges(workspace: Repository, path?: string) {
  if (!path) return { paths: await changedPaths(workspace) }
  repositoryPath(path)
  if (!(await changedPaths(workspace)).includes(path)) throw new Error('This file is outside the current change set.')
  if (workspace.revision) {
    const compare = comparisonRefs(workspace)
    const patch = await git(workspace.root, [
      '--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--unified=3', ...compare, '--', path,
    ], { maxBuffer: 600_000 })
    if (patch) return { path, patch }
  }
  const source = await readSource(workspace, { path })
  return { path, patch: '', note: 'Untracked working file. Open Source to read it.', reference: { path, start: source.first, end: source.last } }
}

export async function workspacePaths(workspace: Root) {
  const output = await git(workspace.root, ['ls-files', '-zt', '--cached', '--deleted', '--others', '--exclude-standard'], { maxBuffer: 32_000_000 })
  // A removed working file can still be in Git's index. Exclude both its
  // cached entry and its removal marker, including during JS → TS renames.
  const records = output.split('\0').filter(Boolean)
  const absent = new Set(records.filter(row => row.startsWith('R ') || row.startsWith('S ')).map(row => row.slice(2)))
  return [...new Set(records.map(row => row.slice(2)))].filter(path => {
    if (absent.has(path)) return false
    try { return !!repositoryPath(path) } catch { return false }
  })
}

export async function findSources(workspace: Root, query: string) {
  const needle = String(query).trim().toLowerCase().slice(0, 256)
  return (await workspacePaths(workspace)).filter(path => path.toLowerCase().includes(needle))
    .sort((a, b) => a.toLowerCase().indexOf(needle) - b.toLowerCase().indexOf(needle) || a.length - b.length).slice(0, 14)
}
