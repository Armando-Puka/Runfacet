import { createHash, randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

export interface ProbeFile {
  path: string
  hash: string
  functions: { id: string; start: number; end: number }[]
}

// Insertions preserve source lines, parameter lists, lexical this, and the
// original control flow. Ranges use the same UTF-16 offsets as the indexer.
function instrument(file: ProbeFile, text: string, key: string) {
  const source = ts.createSourceFile(file.path, text, ts.ScriptTarget.Latest)
  const targets = new Map(file.functions.map(fn => [fn.start, fn]))
  const edits: { at: number; code: string }[] = []

  function visit(node: ts.Node) {
    if (ts.isFunctionLike(node) && 'body' in node && node.body) {
      const target = targets.get(node.getStart(source))
      if (target && target.end === node.end) {
        const hit = 'typeof ' + key + '==="function"&&' + key + '(' + JSON.stringify(target.id) + ')'
        const body = node.body
        if (ts.isBlock(body)) {
          // Keep the entire directive prologue, including ASI-terminated strings.
          let at = body.getStart(source) + 1
          for (const statement of body.statements) {
            if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break
            at = statement.end
          }
          edits.push({ at, code: ';' + hit + ';' })
        } else if (ts.isArrowFunction(node)) {
          edits.push({ at: body.getStart(source), code: '(' + hit + ',' }, { at: body.end, code: ')' })
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  if (!edits.length) return text
  let result = '', cursor = 0
  for (const { at, code } of edits.sort((a, b) => a.at - b.at)) {
    result += text.slice(cursor, at) + code
    cursor = at
  }
  return result + text.slice(cursor)
}

/** Install only in the launched Node process, before loading its entry point. */
export function installProbes(root: string, files: ProbeFile[], onEnter: (id: string) => void): () => void {
  const indexed = new Map<string, ProbeFile>()
  const directory = realpathSync(root)
  for (const file of files) {
    if (!file.functions.length || !/\.[cm]?[jt]s$/i.test(file.path) || isAbsolute(file.path) ||
        file.path.split(/[\\/]/).some(part => !part || part === '..' || part === '.' || part === 'node_modules')) continue
    indexed.set(resolve(directory, file.path), file)
  }

  // The generated identifier avoids shadowed globals in application code.
  // The typeof guard lets previously loaded functions survive deregistration.
  const key = '__runfacet_' + randomUUID().replaceAll('-', '')
  const hook = registerHooks({
    load(url, context, next) {
      const loaded = next(url, context)
      if (!url.startsWith('file:') || loaded.source == null ||
          (loaded.format && !/^(module|commonjs)(-typescript)?$/.test(loaded.format))) return loaded
      try {
        const path = fileURLToPath(url)
        const file = indexed.get(path)
        if (!file || realpathSync(path) !== path) return loaded
        const raw = loaded.source
        const text = typeof raw === 'string' ? raw : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw)
        if (text.length > 512_000 || createHash('sha256').update(text).digest('hex') !== file.hash) return loaded
        return { ...loaded, source: instrument(file, text, key) }
      } catch {
        // Observation failures must never stop a module from loading.
        return loaded
      }
    },
  })
  Object.defineProperty(globalThis, key, {
    configurable: true,
    value(id: string) {
      try { onEnter(id) } catch { /* Keep application behavior independent of the observer. */ }
    },
  })
  return () => {
    hook.deregister()
    Reflect.deleteProperty(globalThis, key)
  }
}
