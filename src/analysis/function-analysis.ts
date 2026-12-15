import { posix } from 'node:path'
import ts from 'typescript'

export interface FunctionInfo {
  id: string
  path: string
  name: string
  kind: 'function' | 'method' | 'arrow' | 'callback' | 'constructor' | 'module'
  line: number
  end: number
  /** Half-open UTF-16 range in the original file. Synthetic module nodes have no range. */
  startOffset?: number
  endOffset?: number
  signature: string
  exported: boolean
  async: boolean
}

export interface CallLink { from: string; to: string; lines: number[] }
export interface FunctionAnalysis { functions: FunctionInfo[]; calls: CallLink[] }

type Resolve = (from: string, specifier: string) => string | undefined
type Invocation = ts.CallExpression | ts.NewExpression | ts.TaggedTemplateExpression |
  ts.JsxOpeningElement | ts.JsxSelfClosingElement

// Use a virtual filesystem. Even triple-slash references and package lookups
// can only see the source strings admitted by the checkout scanner.
function project(sources: ReadonlyMap<string, string>, resolve: Resolve) {
  const host: ts.CompilerHost = {
    getCurrentDirectory: () => '/',
    getCanonicalFileName: name => name,
    getNewLine: () => '\n',
    getDefaultLibFileName: () => 'lib.d.ts',
    useCaseSensitiveFileNames: () => true,
    fileExists: name => sources.has(name.slice(1)),
    readFile: name => sources.get(name.slice(1)),
    writeFile() {},
    getSourceFile(name, language) {
      const text = sources.get(name.slice(1))
      if (text !== undefined) return ts.createSourceFile(name, text, language, true)
    },
    resolveModuleNameLiterals(literals, from) {
      return literals.map(literal => {
        const path = resolve(from.slice(1), literal.text)
        const resolvedModule = path && sources.has(path)
          ? { resolvedFileName: '/' + path, extension: posix.extname(path) } : undefined
        return { resolvedModule }
      })
    },
    resolveTypeReferenceDirectiveReferences: refs => refs.map(() => ({ resolvedTypeReferenceDirective: undefined })),
  }
  return ts.createProgram([...sources.keys()].map(path => '/' + path), {
    allowJs: true, checkJs: true, jsx: ts.JsxEmit.Preserve, noEmit: true, noLib: true, types: [],
    // Unrelated scripts with identically named globals must not bind to each other.
    moduleDetection: ts.ModuleDetectionKind.Force, target: ts.ScriptTarget.Latest,
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
  }, host)
}

function implementation(node: ts.Node): node is ts.FunctionLikeDeclaration {
  return ts.isFunctionLike(node) && 'body' in node && !!node.body
}

function invocation(node: ts.Node): node is Invocation {
  return ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isTaggedTemplateExpression(node) ||
    ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)
}

function line(file: ts.SourceFile, position: number) {
  return file.getLineAndCharacterOfPosition(position).line + 1
}

function unalias(checker: ts.TypeChecker, symbol: ts.Symbol) {
  return symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
}

function exportsOf(file: ts.SourceFile, checker: ts.TypeChecker) {
  const symbol = checker.getSymbolAtLocation(file)
  const exported = new Set<ts.Node>()
  const mark = (item?: ts.Symbol) => {
    if (item) for (const decl of unalias(checker, item).declarations ?? []) exported.add(decl)
  }
  if (symbol) {
    for (const item of checker.getExportsOfModule(symbol)) mark(item)
  }
  // CommonJS often exports a shorthand object instead of a named symbol.
  // Resolve each binding so a shadowed local with the same name stays private.
  for (const statement of file.statements) {
    let value: ts.Expression
    if (ts.isExportAssignment(statement)) value = statement.expression
    else if (ts.isExpressionStatement(statement) && ts.isBinaryExpression(statement.expression) &&
      statement.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      /^(module\.)?exports($|\.)/.test(statement.expression.left.getText())) value = statement.expression.right
    else continue
    if (ts.isIdentifier(value)) mark(checker.getSymbolAtLocation(value))
    if (ts.isObjectLiteralExpression(value)) {
      for (const member of value.properties) {
        if (ts.isShorthandPropertyAssignment(member)) mark(checker.getShorthandAssignmentValueSymbol(member))
        if (ts.isPropertyAssignment(member) && ts.isIdentifier(member.initializer)) mark(checker.getSymbolAtLocation(member.initializer))
      }
    }
  }
  return exported
}

function wrapper(node: ts.Node) {
  return ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) ||
    ts.isTypeAssertionExpression(node) || ts.isNonNullExpression(node)
}

function unwrap(expr: ts.Expression) {
  while (wrapper(expr)) expr = expr.expression
  return expr
}

// An inner function does not inherit the export of its enclosing one.
function binding(node: ts.Node) {
  let parent = node.parent
  while (wrapper(parent)) parent = parent.parent
  return parent
}

function brief(text: string, limit: number) {
  const value = text.replace(/\s+/g, ' ').trim()
  return value.length > limit ? value.slice(0, limit - 1) + '…' : value
}

function describe(fn: ts.FunctionLikeDeclaration, exported: Set<ts.Node>, enclosing?: FunctionInfo) {
  const parent = binding(fn)
  const property = ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent)
  const assignment = ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
  let name = fn.name?.getText()
  let visible = exported.has(fn)
  let kind: FunctionInfo['kind'] = ts.isArrowFunction(fn) ? 'arrow' : 'function'
  if (ts.isConstructorDeclaration(fn)) {
    name = 'constructor'
    kind = 'constructor'
  } else if (ts.isMethodDeclaration(fn) || ts.isAccessor(fn)) {
    kind = 'method'
  } else if (ts.isVariableDeclaration(parent) || property) {
    name = parent.name.getText()
    visible = exported.has(parent)
  } else if (ts.isExportAssignment(parent)) {
    name ??= 'default'
    visible = true
  } else if (assignment) {
    const left = parent.left.getText()
    visible = /^(module\.)?exports($|\.)/.test(left)
    name ??= left === 'module.exports' ? 'default' : left.replace(/^(module\.)?exports\./, '')
  } else if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) {
    if (unwrap(parent.expression) === fn) {
      name ??= 'IIFE'
    } else {
      kind = 'callback'
      const callee = parent.expression
      const label = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : ''
      // Many DOM listeners have the same callee. Label inline handlers by
      // their control and literal event when those are available in source.
      const args = parent.arguments
      if (!name && label === 'addEventListener' && args?.[1] && unwrap(args[1]) === fn &&
          ts.isStringLiteralLike(args[0]) && /^[\w:-]{1,40}$/.test(args[0].text)) {
        const target = ts.isPropertyAccessExpression(callee) ? unwrap(callee.expression) : undefined
        let owner = target && ts.isIdentifier(target) ? target.text : undefined
        if (target && ts.isCallExpression(target) && ts.isPropertyAccessExpression(target.expression) &&
            ['querySelector', 'getElementById'].includes(target.expression.name.text)) {
          const value = target.arguments[0]
          if (value && ts.isStringLiteralLike(value) && /^[#.]?[\w-]{1,40}$/.test(value.text)) {
            owner = value.text.replace(/^[#.]/, '')
          }
        }
        owner ??= enclosing?.name
        name = (owner ? brief(owner, 28) + ' › ' : '') + args[0].text + ' handler'
      }
      if (!name && label) name = enclosing ? brief(enclosing.name, 28) + ' › ' + label : label + ' callback'
      name ??= 'callback'
    }
  } else if (ts.isJsxExpression(parent) && ts.isJsxAttribute(parent.parent)) {
    kind = 'callback'
    name ??= parent.parent.name.getText() + ' callback'
  }
  const owner = property ? parent.parent : parent
  if (ts.isClassLike(owner) || ts.isObjectLiteralExpression(owner)) {
    const bound = binding(owner)
    const variable = ts.isVariableDeclaration(bound) ? bound : undefined
    const prefix = ts.isClassLike(owner) && owner.name?.text || variable?.name.getText()
    if (prefix) name = prefix + '.' + name
    const flags = ts.getCombinedModifierFlags(property ? parent : fn)
    const hidden = flags & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected) || name?.includes('#')
    visible = !hidden && (exported.has(owner) || !!variable && exported.has(variable) ||
      ts.isExportAssignment(bound) || ts.isBinaryExpression(bound) && bound.left.getText() === 'module.exports')
  }
  const async = !!(ts.getCombinedModifierFlags(fn) & ts.ModifierFlags.Async)
  const accessor = ts.isGetAccessor(fn) ? 'get ' : ts.isSetAccessor(fn) ? 'set ' : ''
  const label = brief(accessor + (name ?? (visible ? 'default' : 'anonymous')), 80)
  const params = fn.parameters.map(param => {
    const label = ts.isIdentifier(param.name) ? param.name.text : ts.isArrayBindingPattern(param.name) ? '[…]' : '{…}'
    return (param.dotDotDotToken ? '...' : '') + label + (param.questionToken || param.initializer ? '?' : '')
  })
  const prefix = async ? 'async ' : ''
  const signature = brief(prefix + label + '(' + params.join(', ') + ')', 120)
  return { name: label, kind, signature, exported: visible, async }
}

function ambiguous(expression: ts.Expression) {
  const node = unwrap(expression)
  return ts.isConditionalExpression(node) || ts.isBinaryExpression(node) &&
    (node.operatorToken.kind === ts.SyntaxKind.BarBarToken || node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
      node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
}

function resolveCall(site: Invocation, checker: ts.TypeChecker, functions: Map<ts.Node, FunctionInfo>, writes: Set<ts.Symbol>) {
  const callee = ts.isTaggedTemplateExpression(site) ? site.tag :
    ts.isJsxOpeningElement(site) || ts.isJsxSelfClosingElement(site) ? site.tagName : site.expression
  if (ts.isJsxNamespacedName(callee)) return
  // TypeScript can pick a representative signature for a union, even when
  // the runtime function is unknown. Do not display it as a concrete call.
  if (ambiguous(callee) || checker.getNonNullableType(checker.getTypeAtLocation(callee)).isUnion()) return
  const symbol = checker.getSymbolAtLocation(unwrap(callee))
  if (symbol?.declarations?.some(ts.isTypeOnlyImportOrExportDeclaration)) return
  const value = symbol && unalias(checker, symbol)
  if (value && writes.has(value)) return
  const declaration = value?.valueDeclaration
  if (declaration && ts.isParameter(declaration)) return
  if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer && ambiguous(declaration.initializer)) return
  const signature = checker.getResolvedSignature(site)?.declaration
  const target = (signature && functions.get(signature)) ?? (declaration && functions.get(declaration))
  if (!target) return
  // For a multi-line method chain, each call should open its own method name.
  const token = ts.isPropertyAccessExpression(callee) ? callee.name :
    ts.isElementAccessExpression(callee) ? callee.argumentExpression : callee
  const file = site.getSourceFile()
  return { target, file, start: line(file, token.getStart(file)) }
}

export function analyzeFunctions(sources: ReadonlyMap<string, string>, resolve: Resolve): FunctionAnalysis {
  if (!sources.size) return { functions: [], calls: [] }
  const program = project(sources, resolve)
  const checker = program.getTypeChecker()
  const functions: FunctionInfo[] = []
  const implementations = new Map<ts.Node, FunctionInfo>()
  const writes = new Set<ts.Symbol>()
  const sites: { site: Invocation; owner?: FunctionInfo }[] = []
  const id = () => 'fn-' + functions.length
  for (const path of sources.keys()) {
    const file = program.getSourceFile('/' + path)!
    const exported = exportsOf(file, checker)
    const walk = (node: ts.Node, owner?: FunctionInfo) => {
      if (implementation(node)) {
        const startOffset = node.getStart(file)
        owner = { id: id(), path, ...describe(node, exported, owner), line: line(file, startOffset),
          end: line(file, node.end), startOffset, endOffset: node.end }
        functions.push(owner)
        implementations.set(node, owner)
        // Overload signatures and type-annotated const arrows can be the
        // signature's declaration even when a separate body exists.
        if (ts.isConstructorDeclaration(node)) {
          for (const decl of node.parent.members) if (ts.isConstructorDeclaration(decl)) implementations.set(decl, owner)
        } else if (node.name) {
          for (const decl of checker.getSymbolAtLocation(node.name)?.declarations ?? []) {
            if (ts.isFunctionLike(decl) && !implementation(decl)) implementations.set(decl, owner)
          }
        }
        const parent = binding(node)
        if (ts.isVariableDeclaration(parent) || ts.isPropertyDeclaration(parent) || ts.isPropertyAssignment(parent)) {
          implementations.set(parent, owner)
        }
      } else if (invocation(node)) sites.push({ site: node, owner })
      else if (ts.isBinaryExpression(node) && ts.isIdentifier(node.left) &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
        const symbol = checker.getSymbolAtLocation(node.left)
        if (symbol) writes.add(symbol)
      }
      ts.forEachChild(node, child => walk(child, owner))
    }
    walk(file)
  }

  const calls = new Map<string, CallLink>()
  for (const { site, owner } of sites) {
    const resolved = resolveCall(site, checker, implementations, writes)
    if (!resolved) continue
    const { target, file, start } = resolved
    let caller = owner ?? implementations.get(file)
    if (!caller) {
      caller = { id: id(), path: file.fileName.slice(1), name: 'Module scope', kind: 'module',
        line: start, end: start, signature: 'Module scope', exported: false, async: false }
      implementations.set(file, caller)
      functions.push(caller)
    } else if (!owner) caller.line = caller.end = Math.min(caller.line, start)
    const key = caller.id + ':' + target.id
    const link = calls.get(key) ?? { from: caller.id, to: target.id, lines: [] }
    link.lines.push(start)
    calls.set(key, link)
  }
  for (const call of calls.values()) if (call.lines.length > 1) call.lines.sort((a, b) => a - b)
  return { functions, calls: [...calls.values()] }
}
