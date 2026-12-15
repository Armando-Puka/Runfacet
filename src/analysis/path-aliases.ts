import { posix } from 'node:path'
import jsonc, { type ParseError } from 'jsonc-parser'

export const isRelativeImport = (name: string) => /^\.\.?(?:\/|$)/.test(name)

interface Alias {
  prefix: string
  suffix?: string
  targets: string[]
}

interface Config {
  base: string
  useBaseUrl: boolean
  aliases: Alias[]
  output?: { prefix: string; source: string; allowJs: boolean }
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

// Only read declared paths. Never load the checkout's compiler, plugins or
// parent configs. The selected target must also be present in the file index.
function configFor(directory: string, text: string): Config | null {
  const errors: ParseError[] = []
  const data: unknown = jsonc.parse(text, errors, { allowTrailingComma: true })
  if (errors.length || !record(data)) return null
  const options = record(data.compilerOptions) ? data.compilerOptions : {}
  const baseUrl = typeof options.baseUrl === 'string' ? options.baseUrl : undefined
  if (baseUrl && posix.isAbsolute(baseUrl)) return null
  const base = posix.join(directory, baseUrl ?? '.')
  if (base === '..' || base.startsWith('../')) return null
  const aliases: Alias[] = []
  if (record(options.paths)) {
    for (const [key, values] of Object.entries(options.paths)) {
      if (!Array.isArray(values)) continue
      const [prefix, suffix, extra] = key.split('*')
      if (extra !== undefined) continue
      const targets = values.filter((value): value is string =>
        typeof value === 'string' && !posix.isAbsolute(value) && value.split('*').length <= 2)
      if (targets.length) aliases.push({ prefix, suffix, targets })
    }
  }
  // Exact names beat patterns. Otherwise the longest matching prefix wins.
  aliases.sort((a, b) => Number(a.suffix !== undefined) - Number(b.suffix !== undefined) || b.prefix.length - a.prefix.length)
  const config: Config = { base, aliases, useBaseUrl: baseUrl !== undefined }
  const { rootDir, outDir } = options
  if (!options.noEmit && !options.emitDeclarationOnly && typeof rootDir === 'string' && typeof outDir === 'string' &&
      !posix.isAbsolute(rootDir) && !posix.isAbsolute(outDir)) {
    const prefix = posix.join(directory, outDir, '/')
    const source = posix.join(directory, rootDir)
    if (prefix !== './' && !prefix.startsWith('../') && source !== '..' && !source.startsWith('../')) {
      config.output = { prefix, source, allowJs: options.allowJs === true }
    }
  }
  return config
}

export async function loadImportPaths(files: Set<string>, read: (file: string) => Promise<string>) {
  const configs = new Map<string, Config | null>()
  for (const file of files) {
    if (!/^(tsconfig|jsconfig)\.json$/.test(posix.basename(file))) continue
    const directory = posix.dirname(file)
    if (posix.basename(file) === 'jsconfig.json' && files.has(posix.join(directory, 'tsconfig.json'))) continue
    try { configs.set(directory, configFor(directory, await read(file))) }
    catch { configs.set(directory, null) }
  }
  return (file: string, name: string): string[] => {
    if (!name || posix.isAbsolute(name) || name.includes(':')) return []
    let directory = posix.dirname(file)
    while (configs.size && !configs.has(directory) && directory !== '.') directory = posix.dirname(directory)
    const config = configs.get(directory)
    if (isRelativeImport(name)) {
      const path = posix.join(posix.dirname(file), name)
      // A test or CLI can import built JS. Prefer a real tracked target, then
      // try its source only if the project explicitly declares both roots.
      const output = config?.output
      if (output && path.startsWith(output.prefix) && /\.[cm]?jsx?$/.test(path)) {
        const source = posix.join(output.source, path.slice(output.prefix.length))
        return [path, output.allowJs ? source : source.replace(/\.([cm]?)js(x?)$/, '.$1ts$2')]
      }
      return [path]
    }
    if (!config) return []
    for (const { prefix, suffix, targets } of config.aliases) {
      if (suffix === undefined) {
        if (name !== prefix) continue
        return targets.map(target => posix.join(config.base, target))
      }
      if (name.length < prefix.length + suffix.length || !name.startsWith(prefix) || !name.endsWith(suffix)) continue
      const match = name.slice(prefix.length, name.length - suffix.length)
      return targets.map(target => posix.join(config.base, target.replace('*', () => match)))
    }
    // A baseUrl can resolve a bare name locally. Unmatched package names
    // should not count as missing relative imports.
    return config.useBaseUrl ? [posix.join(config.base, name)] : []
  }
}
