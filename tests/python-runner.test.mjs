import {test} from 'node:test'
import assert from 'node:assert/strict'
import {runPython} from '../server/python-runner.mjs'
import {browserAvailable} from '../server/web-runner.mjs'
import {executeCommand,commandRow} from '../server/terminal.mjs'

const probe={skip:!browserAvailable()&&'需本机 Edge 或 Chrome',timeout:45000}
const task=(text,options={})=>runPython({files:[
  {path:'lib/student.py',content:'def plus(a,b):\n    return a+b\n'},
  {path:'data.json',content:'{"score":12}'},
  {path:'src/main.py',content:text}
],entry:'src/main.py',...options})

test('Python 标准库、相对目录、导入和补充断言在独立环境中运行',probe,async()=>{
  const first=await task('import json\nfrom lib.student import plus\nv=plus(json.load(open("data.json"))["score"],4)\nprint("score",v)\nopen("temp.txt","w").write("hello")',{code:'assert v==16'})
  assert.ok(first.ok,first.output)
  assert.match(first.output,/score 16/)
  const next=await task('import os,sys\nassert not os.path.exists("temp.txt")\nassert sys.platform=="emscripten"\nprint("fresh")',{code:'assert False,"计分规则不符"'})
  assert.equal(next.ok,false)
  assert.match(next.output,/计分规则不符/)
  assert.match(next.output,/fresh/)
})

test('Python 示例与浏览器示例都经过真实执行器，演示数据不依赖磁盘项目',probe,async()=>{
  for(const spec of [
    {command:'python',entry:'main.py',code:'assert add_score(8,-1)==8'},
    {command:'browser',entry:'index.html',actions:[{kind:'click',selector:'#add'},{kind:'expect',selector:'#score',value:'5 分'}]}
  ]){
    const row=commandRow(spec)
    await executeCommand({row,spec,sample:true,signal:new AbortController().signal,notify:()=>{}})
    assert.equal(row.status,'pass',row.output)
    assert.match(row.output,spec.command==='python'?/13/:/5 分/)
    assert.equal(row.count,6)
  }
})

test('Python 可中断，不接受项目外入口，限制无限循环',probe,async()=>{
  await assert.rejects(task('raise Exception()', {signal:AbortSignal.abort()}),{name:'AbortError'})
  await assert.rejects(runPython({files:[{path:'../host.py',content:'print(1)'}],entry:'../host.py'}),/路径/)
  const controller=new AbortController()
  await assert.rejects(task('while True: pass',{signal:controller.signal,onLine:s=>{
    if(s.startsWith('python '))controller.abort()
  }}),{name:'AbortError'})
  const hung=await task('while True: pass',{timeout:5500})
  assert.equal(hung.ok,false)
  assert.match(hung.output,/超时/)
})
