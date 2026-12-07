#!/usr/bin/env node
// Read-only audit; reports existing exceptions, not a CI gate.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { posix as path } from 'node:path'
import { parse } from 'vue/compiler-sfc'
import ts from 'typescript'

const layers = new Set(['src', 'server', 'shared'])
const layer = file => file.split('/')[0]
const isTest = file => /(?:^|\/)(?:__tests__|e2e)\/|\.(?:test|spec)\.[^.]+$/.test(file)
const files = new Set(execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'src', 'server', 'shared', 'e2e'], { encoding: 'utf8' })
  .split('\0').filter(file => /\.(?:[cm]?[jt]sx?|vue)$/.test(file) && !file.startsWith('src/content/') && existsSync(file)))
const extensions = ['.ts', '.tsx', '.js', '.mjs', '.cjs', '.vue']
const cross = []
const graph = new Map([...files].filter(file => layers.has(layer(file)) && !isTest(file)).map(file => [file, new Set()]))
const opaqueCalls = []
const unresolved = []

function resolve(file, spec) {
  const clean = spec.split('?')[0]
  const base = clean.startsWith('@/') ? 'src/' + clean.slice(2)
    : clean.startsWith('.') ? path.normalize(path.join(path.dirname(file), clean)) : null
  if (!base) return
  return [base, base.replace(/\.js$/, '.ts'), ...extensions.map(ext => base + ext),
    ...extensions.map(ext => base + '/index' + ext)].find(candidate => files.has(candidate))
}

function scan(file, body, suffix, lineOffset) {
  const ast = ts.createSourceFile(file + suffix, body, ts.ScriptTarget.Latest, true)
  const lineOf = node => ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1 + lineOffset
  function add(node, literal, kind) {
    if (!literal || !ts.isStringLiteralLike(literal)) {
      opaqueCalls.push({ file, line: lineOf(node), kind })
      return
    }
    const to = resolve(file, literal.text)
    if (!to) {
      if (/^(?:\.{1,2}\/|@\/)/.test(literal.text)) unresolved.push({ file, line: lineOf(node), spec: literal.text })
      return
    }
    if (layer(file) !== layer(to)) cross.push({ from: file, line: lineOf(node), to, kind, test: isTest(file) || isTest(to) })
    if (kind === 'import' || kind === 'reexport' || kind === 'require') {
      if (graph.has(to)) graph.get(file)?.add(to)
    }
  }
  function visit(node) {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause
      const bindings = clause?.namedBindings
      const inlineTypeOnly = !clause?.name && bindings && ts.isNamedImports(bindings) &&
        bindings.elements.length > 0 && bindings.elements.every(item => item.isTypeOnly)
      add(node, node.moduleSpecifier, clause?.isTypeOnly || inlineTypeOnly ? 'type-import' : 'import')
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      const entries = node.exportClause
      const inlineTypeOnly = entries && ts.isNamedExports(entries) &&
        entries.elements.length > 0 && entries.elements.every(item => item.isTypeOnly)
      add(node, node.moduleSpecifier, node.isTypeOnly || inlineTypeOnly ? 'type-reexport' : 'reexport')
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      add(node, node.argument.literal, 'inline-type')
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(node, node.moduleReference.expression, node.isTypeOnly ? 'type-import' : 'require')
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression
      if (callee.kind === ts.SyntaxKind.ImportKeyword) add(node, node.arguments[0], 'dynamic-import')
      else if (ts.isIdentifier(callee) && callee.text === 'require') add(node, node.arguments[0], 'require')
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
}

for (const file of [...files].sort()) {
  const source = readFileSync(file, 'utf8')
  if (!file.endsWith('.vue')) scan(file, source, '', 0)
  else {
    const { descriptor, errors } = parse(source, { filename: file })
    if (errors.length) throw new Error(`Cannot parse ${file}: ${errors.map(String).join('; ')}`)
    for (const block of [descriptor.script, descriptor.scriptSetup]) {
      if (!block) continue
      if (block.src) throw new Error(`External SFC script needs auditing: ${file}`)
      scan(file, block.content, '.' + (block.lang || 'js'), block.loc.start.line - 1)
    }
  }
}

// Tarjan: static runtime edges only (deferred literal imports are listed separately).
const order = new Map()
const low = new Map()
const stack = []
const active = new Set()
const cycles = []
function visit(file) {
  order.set(file, order.size)
  low.set(file, order.get(file))
  stack.push(file)
  active.add(file)
  for (const to of graph.get(file)) {
    if (!order.has(to)) {
      visit(to)
      low.set(file, Math.min(low.get(file), low.get(to)))
    } else if (active.has(to)) low.set(file, Math.min(low.get(file), order.get(to)))
  }
  if (low.get(file) !== order.get(file)) return
  const members = []
  let member
  do {
    member = stack.pop()
    active.delete(member)
    members.push(member)
  } while (member !== file)
  if (members.length > 1 || graph.get(file).has(file)) {
    const set = new Set(members)
    cycles.push(members.sort().flatMap(from => [...graph.get(from)].filter(to => set.has(to)).sort().map(to => [from, to])))
  }
}
for (const file of [...graph.keys()].sort()) if (!order.has(file)) visit(file)
console.log(JSON.stringify({ cross, cycles, opaqueCalls, unresolved }, null, 2))
