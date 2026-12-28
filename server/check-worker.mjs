// Entry point for checks.mjs. Do not load project modules, tsconfig or package scripts.
import { performance } from 'node:perf_hooks'
import { newQuickJSWASMModuleFromVariant, newVariant, RELEASE_SYNC, DefaultIntrinsics } from 'quickjs-emscripten'
import ts from 'typescript'

const pass = message => ({status:'pass', message})
const fail = message => ({status:'fail', message})
const skip = message => ({status:'skip', message})
const short = s => s.slice(0,180).replace(/[\u0000-\u001f\u007f]/g,' ')

// Compiler diagnostics only. A virtual host makes imports and triple-slash
// references inert. All inputs get a synthetic name, independent of the project.
function parse(text, ext) {
  const name = 'candidate' + ext
  const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, false)
  const host = {
    getSourceFile: file => file === name ? source : undefined,
    getDefaultLibFileName: () => 'lib.d.ts', getCurrentDirectory: () => '',
    getCanonicalFileName: file => file, useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n', fileExists: file => file === name,
    readFile: file => file === name ? text : undefined, writeFile: () => {}
  }
  const program = ts.createProgram([name], {
    target:ts.ScriptTarget.Latest, allowJs:true, jsx:ts.JsxEmit.Preserve,
    noEmit:true, noResolve:true, noLib:true, types:[]
  }, host)
  const [d] = program.getSyntacticDiagnostics(source)
  if (d) {
    const {line,character} = source.getLineAndCharacterOfPosition(d.start ?? 0)
    const detail = ts.flattenDiagnosticMessageText(d.messageText,' ')
    return {error:'第 ' + (line+1) + ' 行，第 ' + (character+1) + ' 列 · TS' + d.code + ' ' + short(detail)}
  }
  return {source}
}

function restriction(node) {
  if (ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node) ||
      node.kind === ts.SyntaxKind.ImportKeyword || (ts.isExportDeclaration(node) && node.moduleSpecifier) ||
      (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require')) {
    return '只支持自包含脚本，禁止加载其他模块。'
  }
  if (node.kind === ts.SyntaxKind.AsyncKeyword || ts.isAwaitExpression(node) ||
      node.kind === ts.SyntaxKind.AwaitKeyword) return '仅支持同步断言。'
  return ts.forEachChild(node, restriction)
}

const setup = [
  'globalThis.module = {exports:{}}; globalThis.exports = module.exports;',
  'Object.defineProperty(Function.prototype,"constructor",{value:undefined});',
  'for (const k of ["Promise","SharedArrayBuffer","Atomics","eval","Function"])',
  '  Object.defineProperty(globalThis,k,{value:undefined});',
  'globalThis.console = Object.freeze({log(){},warn(){},info(){},error(){}});'
].join('\n')

async function execute(source, code) {
  // QuickJS's allocator does not always account for cumulative allocations in
  // Emscripten. Give each test a new, fixed 16 MiB WebAssembly memory as well.
  const wasmMemory = new WebAssembly.Memory({initial:256,maximum:256})
  const js = await newQuickJSWASMModuleFromVariant(newVariant(RELEASE_SYNC, {wasmMemory}))
  if (js.getWasmMemory() !== wasmMemory) return fail('本次验证无法启用内存上限。')
  const rt = js.newRuntime()
  rt.setMemoryLimit(16*1024*1024)
  rt.setMaxStackSize(256*1024)
  const deadline = performance.now() + 500
  let expired = false, attempts = 0, failure = ''
  rt.setInterruptHandler(() => (expired ||= performance.now() > deadline) || attempts > 10000)
  const ctx = rt.newContext({intrinsics:{...DefaultIntrinsics,Date:false}})
  const handles = []
  function take(result) {
    if (result.error) {
      handles.push(result.error)
      throw result.error
    }
    handles.push(result.value)
    return result.value
  }
  try {
    take(ctx.evalCode(setup,'setup.js',{type:'global'}))
    // The assertion callback is a parameter only to the test function. It is never
    // put on the global object or made available while initializing candidate code.
    const makeAssert = take(ctx.evalCode(
      'record => (condition,message) => record(!!condition, typeof message==="string" ? message.slice(0,150) : "")',
      'assert.js', {type:'global'}))
    const suite = source + '\n;export function __officeTest(assert){\n' + code + '\n}'
    const mod = take(ctx.evalCode(suite,'candidate.js',{type:'module'}))
    const test = ctx.getProp(mod,'__officeTest')
    handles.push(test)
    const record = ctx.newFunction('record', (ok, reason) => {
      ++attempts
      if (!failure && (!ok || ctx.typeof(ok) !== 'boolean' || !ctx.getNumber(ok))) {
        const message = reason && ctx.typeof(reason) === 'string' ? short(ctx.getString(reason)) : ''
        failure = '第 ' + attempts + ' 条断言失败' + (message ? ' · ' + message : '')
      }
    })
    handles.push(record)
    const assertion = take(ctx.callFunction(makeAssert,ctx.undefined,record))
    take(ctx.callFunction(test,ctx.undefined,assertion))
    if (attempts > 10000) return fail('超出 10000 次断言上限。')
    if (rt.hasPendingJob()) return fail('存在未完成的异步操作。')
    if (failure) return fail(failure)
    return attempts ? pass('已执行 ' + attempts + ' 条同步断言。') : fail('没有执行任何 assert 断言。')
  } catch (error) {
    if (expired) return fail('执行超过 500 毫秒，已终止。')
    if (attempts > 10000) return fail('超出 10000 次断言上限。')
    // No host stack, source dump or arbitrary object serialization in diagnostics.
    if (handles.includes(error)) {
      const detail = short(ctx.getString(error))
      if (expired) return fail('执行超过 500 毫秒，已终止。')
      if (/out of memory/i.test(detail)) return fail('内存超出 16 MiB 限额。')
      if (/stack overflow/i.test(detail)) return fail('调用栈超出 256 KiB 限额。')
      return fail(detail ? '执行异常 · ' + detail : '执行异常。')
    }
    return fail('隔离执行异常。')
  } finally {
    for (const handle of handles.reverse()) handle.dispose()
    ctx.dispose()
    rt.dispose()
  }
}

const sources = new Map()
async function run(job) {
  const {kind,text,index} = job
  if (kind === 'json') {
    try { JSON.parse(text); return pass('JSON 解析成功。') }
    catch { return fail('无效的 JSON 文本。') }
  }
  if (kind === 'syntax') {
    const {source,error} = parse(text,job.ext)
    if (error) return fail(error)
    sources.set(index, {text, restriction:restriction(source)})
    return pass('语法检查通过，未检查类型和依赖。')
  }
  const entry = sources.get(job.target)
  if (!entry) return skip('候选文件未通过语法检查。')
  if (entry.restriction) return skip(entry.restriction)
  const test = parse(text,'.js')
  if (test.error) return fail('测试脚本 · ' + test.error)
  const unsupported = restriction(test.source)
  if (unsupported) return skip(unsupported)
  return execute(entry.text, text)
}

let data=''
process.stdin.setEncoding('utf8')
for await (const part of process.stdin) {
  data += part
  if (data.length > 10 * 1024 * 1024) process.exit(1)
}
for (const job of JSON.parse(data)) {
  const start = performance.now()
  let result
  try { result = await run(job) }
  catch { result = fail('文件解析或隔离运行异常，请简化候选代码。') }
  process.stdout.write(JSON.stringify({...result, ms:Math.ceil(performance.now()-start)})+'\n')
}
