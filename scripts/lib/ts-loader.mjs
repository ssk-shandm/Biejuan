import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const ROOT_URL = new URL('../../', import.meta.url)

export function transpileTs(source) {
  return ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
}

/** Evaluate a dependency-free TypeScript module inside an isolated VM context. */
export function loadSourceModule(relativePath, globals = {}) {
  const source = readFileSync(new URL(relativePath, ROOT_URL), 'utf8')
  const module = { exports: {} }
  runInNewContext(transpileTs(source), {
    module,
    exports: module.exports,
    ...globals,
  }, { filename: relativePath })
  return module.exports
}
