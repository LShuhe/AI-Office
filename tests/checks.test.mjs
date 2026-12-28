import test from 'node:test'
import assert from 'node:assert/strict'
import { checkFiles } from '../server/checks.mjs'

const file = (path, content) => ({path, content})
const suite = (path, code) => ({path, code})
const states = rows => rows.map(row => row.status)
const sample = file('calc.js','function add(a,b){return a+b}')

test('独立语法检查区分通过、失败、未支持，禁止执行源码',async()=>{
  const lines=[]
  const files=[
    file('src/one.ts','const x: number = "types are not checked"'),
    file('two.tsx','export const View = () => <main className="ok"/>'),
    file('bad.js','let a: string = "not js"'),
    file('sample.json','{"ok":true}'),file('invalid.json','{"x":true,}'),
    file('main.jsx','throw new Error("syntax only"); const x = <span/>')
  ]
  const rows=await checkFiles({files,onLine:s=>lines.push(s)})
  assert.deepEqual(states(rows),['pass','pass','fail','pass','fail','pass'])
  assert.deepEqual(rows.map(r=>r.path),files.map(f=>f.path))
  assert.deepEqual(rows.map(r=>r.kind),['syntax','syntax','syntax','json','json','syntax'])
  assert.match(rows[2].message,/第 1 行.*TS\d+/)
  assert.equal(lines.length,6)
  assert.ok(rows.every(r=>Number.isInteger(r.ms)&&r.ms>=0))
})

test('普通脚本、ESM 命名导出和 CommonJS 在独立实例内进行同步断言',async()=>{
  const files=[sample,file('a.mjs','export const x=3; export function twice(n){return n*2}'),
    file('b.cjs','module.exports={value:19}')]
  const rows=await checkFiles({files,tests:[
    suite('calc.js','globalThis.localOnly=5; assert(add(1,2)===3); assert(add(2,2)===4)'),
    suite('a.mjs','assert(twice(x)===6); assert(typeof localOnly==="undefined")'),
    suite('b.cjs','assert(module.exports.value===19)')
  ]})
  assert.deepEqual(states(rows),Array(6).fill('pass'))
  assert.ok(rows.slice(3).every(r=>r.kind==='test'))
  assert.match(rows[3].message,/2 条/)
})

test('没有执行 assert、忽略断言失败或抛异常均不能通过',async()=>{
  const tests=[
    suite(sample.path,'if(false){ assert(true) }'),
    suite(sample.path,'try {assert(false,"分数错误")} catch {} assert(true)'),
    suite(sample.path,'assert(true);throw Error("测试失败")')
  ]
  const rows=await checkFiles({files:[sample],tests})
  assert.deepEqual(states(rows),['pass','fail','fail','fail'])
  assert.match(rows[1].message,/没有执行/)
  assert.match(rows[2].message,/分数错误/)
  assert.match(rows[3].message,/测试失败/)
})

test('无宿主 API、外部加载或异步任务，语法检查本身不会解析项目依赖',async()=>{
  const files=[sample,file('imports.js','import {y} from "./unknown.js";export {y}')]
  const tests=[
    suite(sample.path, 'assert([typeof process,typeof fs,typeof require,typeof fetch,typeof WebAssembly,typeof XMLHttpRequest,typeof setTimeout,typeof Promise,typeof eval,typeof Function].every(x=>x==="undefined"));assert(globalThis!==undefined)'),
    suite('imports.js','assert(y)'),
    suite(sample.path,'assert(true); (async()=>42)()')
  ]
  const rows=await checkFiles({files,tests})
  assert.deepEqual(states(rows),['pass','pass','pass','skip','skip'])
  assert.match(rows[3].message,/模块/)
  assert.match(rows[4].message,/同步/)
})

test('只执行有效候选文件对应的测试，错误脚本给出脚本诊断',async()=>{
  const files=[sample,file('invalid.js','const bad = ;')]
  const tests=[suite('invalid.js','assert(true)'),suite(sample.path,'assert((add(1,1)'),
    suite(sample.path,'import("pkg");assert(true)')]
  const rows=await checkFiles({files,tests})
  assert.deepEqual(states(rows),['pass','fail','skip','fail','skip'])
  assert.match(rows[3].message,/测试脚本/)
})

test('阻止无限循环、累计内存超额与栈溢出，保留各自明确的失败报告',async()=>{
  const rows=await checkFiles({files:[sample],tests:[
    suite(sample.path,'assert(true); for(;;){}'),
    suite(sample.path,'assert(true);const a=[];for(let i=0;i<24;i++)a.push(new ArrayBuffer(1024*1024))'),
    suite(sample.path,'assert(true);function recurse(){recurse()}recurse()')
  ]})
  assert.deepEqual(states(rows),['pass','fail','fail','fail'])
  assert.match(rows[1].message,/500 毫秒/)
  assert.match(rows[2].message,/内存/)
  assert.match(rows[3].message,/栈/)
})

test('文件和脚本数目、输入大小、缺失目标与路径异常全部明确跳过',async()=>{
  const files=[file('notes.md',''),file('large.ts','A'.repeat(256*1024+1)),
    file('../outside.js',''),file('nul.js','\x00'),file('',''),file('doc.txt',''),sample]
  const tests=[suite('a.js','A'.repeat(16*1024+1)),suite('none.js','assert(true)'),
    suite('notes.md','assert(true)'),suite(sample.path,'assert(true)')]
  const rows=await checkFiles({files,tests})
  assert.deepEqual(states(rows),Array(files.length+tests.length).fill('skip'))
  assert.match(rows[1].message,/256 KiB/)
  assert.match(rows[6].message,/6 个文件/)
  assert.match(rows[7].message,/16 KiB/)
  assert.match(rows.at(-1).message,/3 份断言/)
})

test('启动前与运行中均能取消，后续进度不会再推送',async()=>{
  const early=AbortSignal.abort()
  await assert.rejects(checkFiles({files:[sample],signal:early}),{name:'AbortError'})
  const ctl=new AbortController(), lines=[]
  await assert.rejects(checkFiles({files:[sample],tests:[suite(sample.path,'while(true){}')],signal:ctl.signal,
    onLine:line=>{lines.push(line);ctl.abort()}
  }),{name:'AbortError'})
  assert.equal(lines.length,1)
})
