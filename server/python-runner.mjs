// CPython runs inside a fresh offline browser, never via the Node.js Pyodide
// binding (which would expose Node capabilities through the JS bridge).
import fs from 'node:fs/promises'
import path from 'node:path'
import {chromium} from 'playwright-core'
import {browserLaunchOptions,browserContextOptions} from './web-runner.mjs'
import {clean as relative} from './workspace.mjs'

const origin='https://python.office.invalid'
const runtime=path.join(import.meta.dirname,'../node_modules/pyodide')
const assets=new Map([
  ['pyodide.mjs','application/javascript'],['pyodide.asm.mjs','application/javascript'],
  ['python_stdlib.zip','application/zip'],['pyodide.asm.wasm','application/wasm'],
  ['pyodide-lock.json','application/json']
])
const policy="default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; base-uri 'none'; form-action 'none'; worker-src 'none'; frame-ancestors 'none'; frame-src 'none'; object-src 'none'"
const script=[
  'import runpy, sys, os',
  'sys.path[:0] = [os.path.dirname(_entry), "/project"]',
  'sys.argv = [_entry]',
  'try:',
  '    ns=runpy.run_path(_entry,run_name="__main__")',
  'except SystemExit as exc:',
  '    if exc.code not in (0,None) or _test:',
  '        raise RuntimeError(f"程序提前退出，返回码 {exc.code}") from None',
  'else:',
  '    if _test:',
  '        exec(compile(_test, "<补充测试>", "exec"), ns)'
].join('\n')

// This function is serialized by Playwright and runs only in the renderer.
async function inPage({files,entry,code,script}){
  const {loadPyodide}=await import('/pyodide.mjs')
  let output=''
  const append=text=>{if(output.length<6000)output+=(String(text).slice(0,6000)+'\n').slice(0,6000-output.length)}
  const py=await loadPyodide({indexURL:location.origin+'/',stdout:append,stderr:append,stdin:()=>null})
  const root='/project/'
  py.FS.mkdirTree(root)
  for(const {path,content} of files){
    const name=root+path
    py.FS.mkdirTree(name.slice(0,name.lastIndexOf('/')))
    py.FS.writeFile(name,content)
  }
  py.FS.chdir(root)
  py.globals.set('_entry',root+entry)
  py.globals.set('_test',code)
  try{
    py.runPython(script)
    return {ok:true,output:(output.trim()||'程序正常结束，无标准输出。')+(code?'\n已执行补充测试。':'')}
  }catch(e){
    return {ok:false,output:(output.slice(0,3000)+'\n'+String(e.message).slice(-3000)).trim()}
  }
}

export async function runPython({files,entry,code='',signal,onLine,timeout=20000}){
  signal?.throwIfAborted()
  const fail=message=>({ok:false,output:message})
  if(!Array.isArray(files)||files.length>400||!files.some(f=>f.path===entry)|| !/\.py$/i.test(entry))return fail('请选择项目中的 Python 入口文件。')
  if(typeof code!=='string'||Buffer.byteLength(code)>16384)return fail('补充测试最多 16 KiB。')
  let total=0
  const source=[]
  for(const f of files){
    if(typeof f.content!=='string'||relative(f.path)!==f.path||(total+=Buffer.byteLength(f.content))>6*1024*1024)return fail('Python 项目超出快照范围。')
    source.push({path:f.path,content:f.content})
  }
  let browser,closed,phase='启动本机浏览器',stopped=false
  function close(){
    stopped=true
    if(browser)closed??=browser.close().catch(()=>{})
    return closed
  }
  const deadline=AbortSignal.timeout(Math.min(25000,timeout))
  const stop=signal?AbortSignal.any([deadline,signal]):deadline
  stop.addEventListener('abort',close,{once:true})
  try{
    onLine?.('准备独立的 Python 运行环境')
    browser=await chromium.launch({...browserLaunchOptions(),timeout:Math.min(timeout,10000)})
    stop.throwIfAborted()
    const context=await browser.newContext(browserContextOptions())
    await context.routeWebSocket(/.*/,socket=>socket.close())
    await context.addInitScript(()=>{
      for(const key of ['RTCPeerConnection','webkitRTCPeerConnection','WebTransport','open','Worker','SharedWorker']){
        Object.defineProperty(window,key,{value:undefined,configurable:false,writable:false})
      }
    })
    const allowed=new Set(assets.keys())
    let landing=true
    await context.route('**/*',async route=>{
      try{
        const req=route.request()
        const url=new URL(req.url())
        if(stopped||url.origin!==origin||req.method()!=='GET')return await route.abort()
        if(landing&&url.pathname==='/'&&req.isNavigationRequest()){
          landing=false
          return await route.fulfill({contentType:'text/html; charset=utf-8',headers:{'Content-Security-Policy':policy},
            body:'<!doctype html><html lang="zh"><title>Python</title></html>'})
        }
        const name=url.pathname.slice(1)
        if(req.isNavigationRequest()||!allowed.delete(name))return await route.abort()
        // No user path ever reaches the host filesystem.
        return await route.fulfill({contentType:assets.get(name),body:await fs.readFile(path.join(runtime,name))})
      }catch{await route.abort().catch(()=>{})}
    })
    const page=await context.newPage()
    context.on('page',p=>{if(p!==page)p.close().catch(()=>{})})
    page.on('dialog',d=>d.dismiss().catch(()=>{}))
    await page.goto(origin+'/',{timeout:4500,waitUntil:'domcontentloaded'})
    phase='加载离线 Python 或运行程序'
    onLine?.('python '+entry+' · '+source.length+' 份项目文本')
    const res=await page.evaluate(inPage,{files:source,entry,code,script})
    stop.throwIfAborted()
    if(!res||typeof res.ok!=='boolean'||typeof res.output!=='string')return fail('没有取得 Python 执行结果。')
    return {ok:res.ok,output:res.output.slice(0,6400)}
  }catch(err){
    signal?.throwIfAborted()
    if(deadline.aborted)return fail('Python 执行超时，已关闭本次独立环境。')
    const detail=String(err.message).split('\n')[0].replace(/[a-z]:[\\/].+/i,'').slice(0,220)
    return fail(phase+'失败，请检查浏览器和 Python 运行时。'+detail)
  }finally{
    stop.removeEventListener('abort',close)
    await close()
  }
}
