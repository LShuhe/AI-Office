// A fresh restricted Node process contains a fresh QuickJS runtime for each run.
// Neither the bundle nor the test is evaluated by Node.
import { performance } from 'node:perf_hooks'
import { newQuickJSWASMModuleFromVariant,newVariant,RELEASE_SYNC,DefaultIntrinsics } from 'quickjs-emscripten'

const safe = value => value.slice(0,380).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ')
const reserved = new Set(('assert subject arguments eval await break case catch class const continue debugger default delete do else enum export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield').split(' '))

// Only short strings and boolean test outcomes cross back to the native side.
// Serialize log arguments inside the guest where memory and time are bounded.
const setup = String.raw`
(write, record, expose) => {
  const stringify=JSON.stringify, string=String
  const format=value=>{
    if (typeof value==='string') return value
    try { return stringify(value) ?? string(value) } catch { return '[不可序列化]' }
  }
  const log=prefix=>(...values)=>write((prefix+values.map(format).join(' ')).slice(0,380))
  Object.defineProperty(globalThis,'console',{value:Object.freeze({
    log:log(''), info:log(''), warn:log('警告 · '), error:log('错误 · '), debug:log('')
  })})
  Object.defineProperty(Function.prototype,'constructor',{value:undefined})
  for (const name of ['Promise','eval','Function','SharedArrayBuffer','Atomics']) {
    Object.defineProperty(globalThis,name,{value:undefined})
  }
  const assert=(result,message)=>record(!!result,typeof message==='string'?message.slice(0,180):'')
  if(expose)Object.defineProperty(globalThis,'assert',{value:assert})
  return assert
}`

async function execute({command,source,names,code}){
  const wasmMemory=new WebAssembly.Memory({initial:512,maximum:512})
  const js=await newQuickJSWASMModuleFromVariant(newVariant(RELEASE_SYNC,{wasmMemory}))
  if(js.getWasmMemory()!==wasmMemory)throw Error()
  const runtime=js.newRuntime()
  runtime.setMemoryLimit(32*1024*1024)
  runtime.setMaxStackSize(256*1024)
  const deadline=performance.now()+1000
  let expired=false,attempts=0,failed='',logged=0
  runtime.setInterruptHandler(()=>(expired||=performance.now()>deadline)||attempts>10000)
  const ctx=runtime.newContext({intrinsics:{...DefaultIntrinsics,Date:false}})
  const logs=[],refs=[]
  const hold=handle=>{refs.push(handle);return handle}
  function take(result){
    if(result.error)throw hold(result.error)
    return hold(result.value)
  }
  function result(ok,output){
    if(expired)return {ok:false,output:'程序执行超过 1 秒，已终止。',logs}
    if(attempts>10000)return {ok:false,output:'已超过 10000 条断言。',logs}
    if(failed)return {ok:false,output:failed,logs}
    return {ok,output,logs}
  }
  try{
    const write=hold(ctx.newFunction('log',value=>{
      if(logged>=4096||ctx.typeof(value)!=='string')return
      const line=safe(ctx.getString(value))
      logs.push(line)
      logged+=line.length+1
      if(logs.length>=40||logged>=4096){
        logs.push('…日志已截断')
        logged=4096
      }
    }))
    const record=hold(ctx.newFunction('record',(ok,reason)=>{
      attempts++
      if(!failed&&(ctx.typeof(ok)!=='boolean'||!ctx.getNumber(ok))){
        const why=ctx.typeof(reason)==='string'?safe(ctx.getString(reason)):''
        failed='第 '+attempts+' 条断言失败'+(why?' · '+why:'')
      }
    }))
    const install=take(ctx.evalCode(setup,'setup.js',{type:'global'}))
    const assertion=take(ctx.callFunction(install,ctx.undefined,write,record,code?ctx.false:ctx.true))
    const subject=take(ctx.evalCode(source,'bundle.js',{type:'module'}))
    if(code){
      // Do not concatenate untrusted export names into the test function.
      // Non-identifiers and the default export remain available via subject.
      const keys=names.filter(name=>/^[\p{ID_Start}$_][\p{ID_Continue}$_]*$/u.test(name)&&!reserved.has(name))
      const testSource='(function (assert,subject){ "use strict"; const {'+keys.join(',')+'}=subject;\n'+code+'\n})'
      const test=take(ctx.evalCode(testSource,'assert.js',{type:'global'}))
      take(ctx.callFunction(test,ctx.undefined,assertion,subject))
    }
    if(runtime.hasPendingJob())return result(false,'存在未完成的异步操作。')
    if(command==='test'&&!attempts)return result(false,'未执行 assert 断言，请提供测试代码或包含断言的入口文件。')
    return result(true,attempts?'已通过 '+attempts+' 条断言。':'程序执行完成。')
  }catch(err){
    const reason=refs.includes(err)?safe(ctx.getString(err)):'隔离执行异常。'
    if(/out of memory/i.test(reason))return result(false,'内存超出 32 MiB 限额。')
    if(/stack overflow/i.test(reason))return result(false,'调用栈超出 256 KiB 限额。')
    return result(false,'程序异常 · '+reason)
  }finally{
    for(const ref of refs.reverse())ref.dispose()
    ctx.dispose()
    runtime.dispose()
  }
}

let data=''
process.stdin.setEncoding('utf8')
for await(const part of process.stdin){
  data+=part
  if(data.length>6*1024*1024)process.exit(1)
}
try{
  process.stdout.write(JSON.stringify(await execute(JSON.parse(data))))
}catch{
  process.stdout.write(JSON.stringify({ok:false,output:'未能完成隔离运行，请检查内存和程序规模。'}))
}
