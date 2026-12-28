import {test} from 'node:test'
import assert from 'node:assert/strict'
import {runBuild} from '../server/project-build.mjs'
const check=(entry,files)=>runBuild({entry,files:Object.entries(files).map(([path,content])=>({path,content})),command:'typecheck'})

test('严格模式沿入口导入检查类型，识别语法合法的错误实参，修复后通过',async()=>{
  const files={'src/math.ts':'export function twice(n:number){return n*2}',
    'src/main.ts':'import {twice} from "./math"; console.log(twice("3"));',
    'unrelated.ts':'const a:string=2;','tsconfig.json':'{"extends":"do-not-load.json"}'}
  const error=await check('src/main.ts',files)
  assert.equal(error.ok,false)
  assert.match(error.output,/src\/main\.ts:1:\d+ · TS2345/)
  files['src/main.ts']=files['src/main.ts'].replace('"3"','3')
  const ok=await check('src/main.ts',files)
  assert.ok(ok.ok,ok.output)
  assert.match(ok.output,/2 个项目文件 · 0 个错误/)
})
test('React 类型可用，不能从本机访问缺失的模块或任意依赖',async()=>{
  const ok=await check('main.tsx',{'main.tsx':'import {useState} from "react"; export function Count(){const [n]=useState(1);return <span>{n}</span>}'})
  assert.ok(ok.ok,ok.output)
  const bad=await check('test.ts',{'test.ts':'import { f } from "./missing"; import {abc} from "esbuild"; console.log(f(abc));'})
  assert.equal(bad.ok,false)
  assert.match(bad.output,/TS2307/)
  assert.match(bad.output,/esbuild/)
})
