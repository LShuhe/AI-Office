import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {spawn} from 'node:child_process'
import {clean} from './workspace.mjs'

// Launch only installed browser binaries at standard system locations. Never
// accept a project-supplied executable, profile, URL or command line.
function executable(){
  const binaries=process.platform==='win32'?[
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
  ]:process.platform==='darwin'?[
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  ]:['/usr/bin/chromium','/usr/bin/google-chrome','/usr/bin/chromium-browser']
  return binaries.find(p=>existsSync(p))
}
const unavailable='未检测到支持的本机浏览器，请安装 Edge 或 Chrome。'
const env=()=>Object.fromEntries(['SystemRoot','WINDIR','TEMP','TMP','TMPDIR','LANG'].flatMap(k=>
  process.env[k] ? [[k,process.env[k]]] : []))
export const browserAvailable=()=>!!executable()
export function browserLaunchOptions(){
  const executablePath=executable()
  if(!executablePath)throw Error(unavailable)
  return {executablePath,headless:true,chromiumSandbox:true,env:env(),timeout:7000,
    args:['--disable-background-networking','--dns-prefetch-disable','--host-resolver-rules=MAP * ~NOTFOUND',
      '--proxy-server=http://offline.invalid:9','--proxy-bypass-list=<-loopback>',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp','--disable-sync','--disable-extensions']}
}
export function browserContextOptions(){
  return {offline:true,serviceWorkers:'block',acceptDownloads:false,permissions:[],viewport:{width:1280,height:800}}
}

const keys=/^(?:Enter|Space|Tab|Escape|Backspace|Delete|Home|End|Arrow(?:Up|Down|Left|Right)|[a-zA-Z0-9])$/
const skipChars=/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/
export function validateWebActions(actions=[]){
  if(!Array.isArray(actions)||actions.length>12)throw Error('网页操作最多 12 步。')
  return actions.map((action,i)=>{
    const {kind,selector,value=''}=action??{}
    const where='第 '+(i+1)+' 步'
    if(!['click','fill','expect','press'].includes(kind)||Object.keys(action).some(k=>!['kind','selector','value'].includes(k)))
      throw Error(where+' 只接受点击、填写、按键或文本断言。')
    if(typeof selector!=='string'||!selector.trim()||selector.length>200||skipChars.test(selector)||
        selector.includes('>>')||/:(?:text-matches|has-text|text-is|text|light)\s*\(/i.test(selector))
      throw Error(where+' 需要 1 至 200 字符的 CSS 选择器。')
    if(typeof value!=='string'||value.length>1000||!value.isWellFormed()||value.includes('\0'))throw Error(where+' 请输入不超过 1000 字符的文本。')
    if(kind==='press'&&!keys.test(value))throw Error(where+' 仅允许常规单键，不能使用组合键。')
    if(kind==='expect'&&!value.trim())throw Error(where+' 请填写期望看到的文字。')
    return {kind,selector:selector.trim(),value}
  })
}
function input(files,entry,actions){
  if(!Array.isArray(files)||files.length>600)throw Error('网页工作区最多支持 600 份文本。')
  const selected=clean(entry)
  if(!/\.html?$/i.test(selected))throw Error('网页入口应为 HTML 文件。')
  let size=0
  const seen=new Set(),snapshot=[]
  for(const file of files){
    const path=clean(file?.path)
    if(seen.has(path))throw Error('网页快照含有重复路径。')
    seen.add(path)
    if(typeof file.content!=='string')throw Error('网页快照仅支持文本。')
    const n=Buffer.byteLength(file.content)
    if(n>4*1024*1024||(size+=n)>12*1024*1024)throw Error('网页快照单文件限 4 MiB，总计限 12 MiB。')
    snapshot.push({path,content:file.content})
  }
  if(!seen.has(selected))throw Error('未找到网页入口，请检查路径。')
  return {files:snapshot,entry:selected,actions:validateWebActions(actions)}
}

const abort=()=>new DOMException('网页运行已取消。','AbortError')
const worker=join(import.meta.dirname,'web-worker.mjs')

// Keep the browser and all page events away from the SQLite/server process.
// Closing stdin asks the worker to close Chromium (including on parent exit).
// A hung renderer or a stalled driver must not hold an agent slot indefinitely.
export async function runWeb({files,entry,actions=[],signal,onLine,onView}){
  if(signal?.aborted)throw abort()
  let payload
  try{payload=input(files,entry,actions)}
  catch(err){return {ok:false,output:err.message}}
  if(!browserAvailable())return {ok:false,output:unavailable}
  return new Promise((resolve,reject)=>{
    const proc=spawn(process.execPath,['--max-old-space-size=192',worker],{
      cwd:import.meta.dirname,env:env(),shell:false,windowsHide:true,stdio:['pipe','pipe','ignore']
    })
    let buffer='',fault='',finished,stopTimer,observerError
    const lines=[]
    const views=[]
    const stop=message=>{
      if(fault)return
      fault=message
      proc.stdin.end()
      stopTimer=setTimeout(()=>{
        if(proc.exitCode!==null||proc.signalCode!==null||!proc.pid)return
        if(process.platform==='win32'){
          const kill=spawn(join(process.env.SystemRoot,'System32','taskkill.exe'),['/PID',String(proc.pid),'/T','/F'],
            {windowsHide:true,stdio:'ignore',timeout:1800})
          kill.on('error',()=>proc.kill('SIGKILL'))
          kill.on('exit',code=>{if(code)proc.kill('SIGKILL')})
        }else proc.kill('SIGKILL')
      },2000)
    }
    const cancel=()=>stop('网页运行已取消。')
    const deadline=setTimeout(()=>stop('网页运行超过 20 秒，已停止。'),20000)
    signal?.addEventListener('abort',cancel,{once:true})
    proc.on('error',()=>stop('启动网页进程失败。'))
    proc.stdin.on('error',()=>stop('无法向浏览器发送网页快照。'))
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data',chunk=>{
      if(fault)return
      buffer+=chunk
      if(buffer.length>32768)return stop('网页进程输出过长。')
      const rows=buffer.split('\n')
      buffer=rows.pop()
      for(const row of rows){
        if(fault)return
        let record
        try{record=JSON.parse(row)}catch{return stop('网页进程返回格式有误。')}
        if(finished)return stop('网页进程重复结束。')
        if(typeof record?.ok==='boolean'){finished=record;continue}
        if(record.view){
          if(views.length>=2||!['phase','title','text','controls'].every(k=>typeof record.view[k]==='string'&&record.view[k].length<=1000))
            return stop('网页视图超过限制。')
          views.push(record.view)
          try{onView?.(record.view)}catch(e){observerError=e;return stop('无法记录网页视图。')}
          continue
        }
        if(typeof record?.line!=='string'||lines.length>=64||record.line.length>1100)return stop('网页进程输出超限。')
        const line=record.line.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ')
        lines.push(line)
        try{onLine?.(line)}catch(e){observerError=e;return stop('无法记录网页进度。')}
      }
    })
    proc.on('close',code=>{
      clearTimeout(deadline)
      clearTimeout(stopTimer)
      signal?.removeEventListener('abort',cancel)
      if(signal?.aborted)return reject(abort())
      if(observerError)return reject(observerError)
      if(!fault&&(code!==0||!finished||buffer))fault='网页运行未正常结束，未确认通过。'
      if(fault)lines.push(fault)
      const output=lines.join('\n')
      resolve({ok:!fault&&finished?.ok===true,output:output.length<=8000?output:output.slice(0,3000)+'\n…\n'+output.slice(-4900)})
    })
    proc.stdin.write(JSON.stringify(payload)+'\n')
  })
}
