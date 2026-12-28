import test from 'node:test'
import assert from 'node:assert/strict'
import {runBuild} from '../server/project-build.mjs'

const file=(path,content)=>({path,content})
const js=(content,opts={})=>runBuild({files:[file('main.js',content)],entry:'main.js',command:'build',...opts})
const page=(content,extra=[])=>runBuild({files:[file('ui/index.html',content),...extra],entry:'ui/index.html',command:'build'})
const asset=(result,path)=>result.webFiles.find(f=>f.path===path)?.content
function failed(result,pattern){
  assert.equal(result.ok,false,result.output)
  assert.match(result.output,pattern)
  assert.equal(result.webFiles,undefined)
}

test('多文件 TS 和 JSON 从同一份快照构建，可运行并看到真实控制台输出',async()=>{
  const files=[
    file('app/main.ts','import score from "../rules.json"; import {add} from "./math"; console.log("score", add(score.value,2));'),
    file('app/math/index.ts','export const add=(a:number,b:number)=>a+b'),
    file('rules.json','{"value":19}'),
    file('tsconfig.json','{"extends":"/not-a-real-config.json"}'),
    file('package.json','{"scripts":{"build":"missing-command"}}')
  ]
  const lines=[]
  const result=await runBuild({files,entry:'app/main.ts',command:'run',onLine:s=>lines.push(s)})
  assert.ok(result.ok,result.output)
  assert.match(result.output,/3 个模块/)
  assert.match(result.output,/score 21/)
  assert.ok(lines.includes('score 21'))
  assert.equal(result.webFiles,undefined)
})

test('模块断言失败后只改依赖文件，复用断言和测试入口复测',async()=>{
  const files=[
    file('entry.mjs','export {add} from "./sum.ts";export default 8'),
    file('sum.ts','export function add(a:number,b:number) {return a-b}'),
    file('tests/test.ts','import {add} from "../entry.mjs"; assert(add(3,4)===7,"should add")')
  ]
  const options={files,entry:'entry.mjs',command:'test',code:'assert(add(2,3)===5,"wrong sum");assert(subject.default===8)'}
  failed(await runBuild(options),/第 1 条断言失败.*wrong sum/)
  files[1]=file('sum.ts',files[1].content.replace('a-b','a+b'))
  const repaired=await runBuild(options)
  assert.ok(repaired.ok,repaired.output)
  assert.match(repaired.output,/2 条断言/)
  const viaFile=await runBuild({files,entry:'tests/test.ts',command:'test'})
  assert.ok(viaFile.ok,viaFile.output)
  assert.match(viaFile.output,/1 条断言/)
})

test('测试不允许零断言通过，异常和捕获断言失败都保留',async()=>{
  failed(await js('console.log("no assertion")',{command:'test'}),/未执行 assert/)
  failed(await js('try{assert(false,"bad")}catch{};assert(true)',{command:'test'}),/断言失败.*bad/)
  failed(await js('throw new Error("run-error")',{command:'run'}),/run-error/)
  const built=await js('throw new Error("build cannot execute scripts")')
  assert.ok(built.ok,built.output)
})

test('包含内联模块、React、CSS 和 SVG 的 HTML 入口可直接交给浏览器，传统脚本不丢失全局语义',async()=>{
  const original='<!doctype html><script src="./legacy.js"></script><script>boot()</script>'+
    '<link rel="stylesheet" href="main.css"><main id="root"></main>'+
    '<script type="module">import "../src/app.tsx"</script><img src="fish.svg">'
  const result=await page(original,[
    file('ui/legacy.js','function boot(){window.booted=true}'),
    file('ui/main.css','body{color: navy}'),
    file('ui/fish.svg','<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
    file('src/app.tsx','import {createRoot} from "react-dom/client"; import "./app.css";createRoot(document.getElementById("root")!).render(<h1>hello</h1>)'),
    file('src/app.css','h1{background-image:url(../ui/fish.svg)}')
  ])
  assert.ok(result.ok,result.output)
  const html=asset(result,'ui/index.html')
  assert.match(html,/<script src="\.\/legacy.js"><\/script><script>boot\(\)<\/script>/)
  assert.match(html,/<script type="module" src="\/office-bundle\/part-\d+.js"><\/script>/)
  assert.equal(html.match(/rel="stylesheet"/g)?.length,2)
  const jsPath=html.match(/type="module" src="\/([^"]+)"/)[1]
  assert.match(asset(result,jsPath),/hello/)
  assert.match(asset(result,jsPath.replace(/\.js$/,'.css')),/data:image\/svg\+xml/)
  assert.match(asset(result,'ui/fish.svg'),/<svg /)
})

test('纯 HTML 和内联传统脚本可用，错误网页脚本和外部样式表必须失败',async()=>{
  const source='<main>hello</main>'
  assert.equal(asset(await page(source),'ui/index.html'),source)
  failed(await page('<script>let broken=;</script>'),/inline.*:1:/)
  failed(await page('<script type="module" src="https://outside.invalid/module.js"></script>'),/不允许外部路径/)
  failed(await page('<script type="text/babel">1</script>'),/不支持的网页脚本/)
  failed(await page('<link rel="stylesheet" href="missing.css">'),/missing.css/)
  failed(await page('<style>@import "https://outside.invalid/style.css";</style>'),/不允许外部路径/)
})

test('导入失败定位文件和行号，禁止读取磁盘、Node 模块及动态路径',async()=>{
  const bad=await runBuild({files:[file('main.ts','import "./dependency"'),file('dependency.ts','// line 1\nconst wrong=;')],entry:'main.ts',command:'build'})
  failed(bad,/dependency.ts:2:\d+/)
  failed(await js('import "./workspace.mjs"'),/找不到快照模块/)
  failed(await js('import "../outside.ts"'),/越过项目边界/)
  failed(await js('import "node:fs"'),/不允许外部路径/)
  failed(await js('import "typescript"'),/仅允许快照内/)
  failed(await js('const x="x";import("./"+x+".js")'),/动态拼接/)
  failed(await js('const x="x";require("./"+x+".js")'),/动态拼接/)
  failed(await js('async function test(){}',{command:'run'}),/仅支持同步/)
})

test('QuickJS 没有宿主文件或网络接口，运行实例互相隔离',async()=>{
  const first=await js('globalThis.deskFlag=1;console.log({ok:true})',{command:'run'})
  assert.ok(first.ok,first.output)
  assert.match(first.output,/{"ok":true}/)
  const second=await js('module.exports={value:42}',{command:'test',code:
    'assert(subject.default.value===42);assert([typeof require,typeof deskFlag,typeof process,typeof fetch,typeof XMLHttpRequest,typeof WebAssembly,typeof eval,typeof setTimeout].every(t=>t==="undefined"))'})
  assert.ok(second.ok,second.output)
})

test('限制快照、控制台、循环和内存，失败后仍能运行新程序',async()=>{
  failed(await js('x'.repeat(262145)),/256 KiB/)
  failed(await js('for(;;){}',{command:'run'}),/1 秒/)
  failed(await js('const mem=[];for(let i=0;i<64;i++)mem.push(new ArrayBuffer(1024*1024))',{command:'run'}),/内存/)
  const after=await js('for(let i=0;i<100;i++) console.log(i)',{command:'run'})
  assert.ok(after.ok,after.output)
  assert.match(after.output,/日志已截断/)
  assert.ok(after.output.length<1024)
})

test('启动前、执行中均可取消，取消后不再回传日志',async()=>{
  await assert.rejects(js('1',{signal:AbortSignal.abort()}),{name:'AbortError'})
  const ctl=new AbortController(),lines=[]
  await assert.rejects(js('while(true){}',{command:'run',signal:ctl.signal,onLine:line=>{
    lines.push(line)
    if(line.includes('启动程序'))setTimeout(()=>ctl.abort(),80)
  }}),{name:'AbortError'})
  assert.match(lines.at(-1),/启动程序/)
})
