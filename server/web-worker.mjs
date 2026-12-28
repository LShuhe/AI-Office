// One process and one temporary Chromium profile per run. No page-supplied
// script, CSS expression or test text is ever evaluated in the Node process.
import {chromium} from 'playwright-core'
import {setTimeout as delay} from 'node:timers/promises'
import {extname} from 'node:path'
import {browserLaunchOptions,browserContextOptions} from './web-runner.mjs'

const shell='https://frame.invalid/'
const project='https://project.invalid'
const mime=new Map(Object.entries({
  '.htm':'text/html','.html':'text/html','.css':'text/css','.js':'text/javascript',
  '.mjs':'text/javascript','.cjs':'text/javascript','.json':'application/json','.svg':'image/svg+xml',
  '.txt':'text/plain','.csv':'text/csv','.xml':'application/xml'
}))
const common={
  'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
  'X-DNS-Prefetch-Control':'off','Permissions-Policy':'camera=(), microphone=(), geolocation=(), display-capture=(), clipboard-read=(), clipboard-write=(), usb=(), payment=()'
}
// A separate origin owns the top frame so even user gestures inside the
// sandboxed app cannot navigate the host page or open native protocols.
const headers={...common,'Content-Security-Policy':[
  "default-src 'none'","base-uri 'none'","form-action 'none'","object-src 'none'",
  "frame-src 'none'","frame-ancestors https://frame.invalid","worker-src 'none'",
  "script-src 'self' 'unsafe-inline'","style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:","font-src 'self'","connect-src 'self'","sandbox allow-scripts allow-same-origin allow-forms"
].join('; ')}
const tidy=(s,n=200)=>String(s??'').replace(/[\s\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+/gu,' ').trim().slice(0,n)
let browser,stopped=false
const send=value=>{if(!stopped)process.stdout.write(JSON.stringify(value)+'\n')}
const log=line=>send({line:tidy(line,1000)})

async function wire(context,files,entry,issue){
  const store=new Map(files.map(file=>[file.path,file.content]))
  const src=project+'/'+entry.split('/').map(encodeURIComponent).join('/')
  const wrapper='<!doctype html><style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style>'+
    '<iframe sandbox="allow-scripts allow-same-origin allow-forms" src="'+src+'"></iframe>'
  let opened=false,count=0,bytes=0
  await context.routeWebSocket(/.*/,async ws=>{
    issue('已阻止 WebSocket 连接。')
    await ws.close().catch(()=>{})
  })
  await context.route(/.*/,async route=>{
    const request=route.request()
    const block=async message=>{
      issue(message)
      await route.abort('blockedbyclient').catch(()=>{})
    }
    try{
      if(++count>160)return block('页面资源请求超过 160 次。')
      const url=new URL(request.url())
      if(!opened&&url.href===shell&&request.isNavigationRequest()){
        opened=true
        return await route.fulfill({contentType:'text/html; charset=utf-8',body:wrapper,headers:{...common,
          'Content-Security-Policy':"default-src 'none'; frame-src https://project.invalid; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"}})
      }
      if(url.origin!==project||url.username||url.password||request.method()!=='GET')
        return block('已阻止离线项目以外的访问或写入请求。')
      let path=decodeURIComponent(url.pathname.slice(1))
      if(!path||path.endsWith('/'))path+='index.html'
      if(!store.has(path))return block('快照中找不到网页资源 '+tidy(path,120))
      const type=mime.get(extname(path).toLowerCase())||'text/plain'
      if(request.isNavigationRequest()&&type!=='text/html')return block('只允许打开快照中的 HTML 页面。')
      const body=store.get(path)
      if((bytes+=Buffer.byteLength(body))>24*1024*1024)return block('页面加载资源累计超过 24 MiB。')
      await route.fulfill({status:200,headers,body,contentType:type+'; charset=utf-8'})
    }catch{return block('无法加载快照中的资源。')}
  })
  await context.addInitScript(()=>{
    // WebRTC, WebTransport and direct sockets need separate attention because
    // they aren't ordinary HTTP traffic intercepted by the route handler.
    for(const k of ['RTCPeerConnection','webkitRTCPeerConnection','WebTransport','TCPSocket','UDPSocket','TCPServerSocket',
      'showOpenFilePicker','showDirectoryPicker','showSaveFilePicker']){
      try{Object.defineProperty(window,k,{value:undefined,configurable:false,writable:false})}catch{}
    }
    const report=console.error.bind(console)
    document.addEventListener('securitypolicyviolation',e=>report('离线网页策略阻止 '+e.effectiveDirective),true)
  })
}

async function report(frame,phase){
  const data=await frame.locator('body').evaluate(body=>{
    const controls=[]
    for(const e of body.querySelectorAll('button,input,textarea,select,a[href],[role="button"],[contenteditable]')){
      if(!e.getClientRects().length||getComputedStyle(e).visibility==='hidden')continue
      const text=e.getAttribute('aria-label')||e.placeholder||e.innerText||e.name||e.type
      const id=e.id?'#'+e.id.slice(0,30):e.localName
      controls.push(id+(text?' '+text.slice(0,30):''))
      if(controls.length>=14)break
    }
    return {title:document.title.slice(0,120),text:body.innerText.slice(0,900),controls:controls.join(' · ')}
  })
  log(phase+' · '+tidy(data.title||'未命名页面',110)+' · '+(tidy(data.text,750)||'无可读文字'))
  if(data.controls)log('可用控件 · '+tidy(data.controls,490))
  // Only plain text crosses this boundary. No HTML or scripts from the
  // application under test are injected into the user's workbench.
  send({view:{phase,title:tidy(data.title||'未命名页面',110),
    text:String(data.text).replace(/[\x00-\x09\x0b-\x1f\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,900),
    controls:tidy(data.controls,490)}})
}

const labels={click:'点击',fill:'填写',press:'按键',expect:'断言'}
async function perform(frame,action,index){
  const {kind,selector,value}=action
  const label='第 '+(index+1)+' 步 · '+labels[kind]+' '+tidy(selector,88)
  const target=frame.locator('css='+selector)
  try{
    if(kind==='expect'){
      const deadline=Date.now()+2450
      let actual=''
      do{
        await target.waitFor({state:'visible',timeout:Math.max(1,deadline-Date.now())})
        const result=await target.evaluate((elem,expected)=>{
          const text=elem.innerText??elem.textContent??''
          return {matched:text.includes(expected),preview:text.slice(0,120)}
        },value)
        if(result.matched===true){log(label+' 包含「'+tidy(value,80)+'」 · 通过');return true}
        actual=tidy(result.preview,110)
        await delay(60)
      }while(Date.now()<deadline)
      log(label+' 失败 · 期望包含「'+tidy(value,100)+'」，实际为「'+actual+'」')
      return false
    }
    if(kind==='click')await target.click()
    if(kind==='fill')await target.fill(value)
    if(kind==='press')await target.press(value)
    log(label+(kind==='press'?' '+value:'')+' · 完成')
    return true
  }catch(error){
    const message=error.name==='TimeoutError'?'控件不可见、不可操作或等待超时。':
      /strict mode violation/.test(error.message)?'匹配多个元素，请细化选择器。':'请检查 CSS 选择器及控件类型。'
    log(label+' 失败 · '+message)
    return false
  }
}

async function run({files,entry,actions}){
  let issues=0,logs=0
  function issue(message){
    if(++issues<=5)log('网页错误 · '+tidy(message,250))
  }
  log('启动离线浏览器 · '+tidy(entry,160))
  const options=browserLaunchOptions()
  options.args.push('--js-flags=--max-old-space-size=128')
  browser=await chromium.launch(options)
  if(stopped)return false
  const context=await browser.newContext(browserContextOptions())
  context.setDefaultTimeout(2500)
  context.setDefaultNavigationTimeout(4800)
  await wire(context,files,entry,issue)
  const page=await context.newPage()
  context.on('page',other=>{
    issue('已阻止弹窗。')
    other.close().catch(()=>{})
  })
  page.on('pageerror',error=>{
    const location=error.stack?.match(/https:\/\/project\.invalid\/([^()\s?#]+):(\d+):(\d+)/)
    const where=location?tidy(location[1],90)+':'+location[2]+':'+location[3]+' · ':''
    issue('JavaScript · '+where+tidy(error.message))
  })
  page.on('console',msg=>{
    if(msg.type()==='error'||msg.type()==='assert')issue('控制台 · '+tidy(msg.text()))
    else if(logs++<6&&['log','warn','warning','info'].includes(msg.type()))log('控制台 · '+tidy(msg.text(),155))
  })
  page.on('dialog',d=>{issue('已关闭脚本弹窗。');d.dismiss().catch(()=>{})})
  page.on('download',d=>{issue('已阻止下载。');d.cancel().catch(()=>{})})
  page.on('filechooser',()=>issue('已阻止选择本机文件。'))
  page.on('crash',()=>issue('渲染进程已退出。'))
  await page.goto(shell,{waitUntil:'load'})
  const frame=page.mainFrame().childFrames()[0]
  if(!frame||!frame.url().startsWith(project+'/')){issue('未能打开 HTML 入口。');return false}
  await report(frame,'首屏')
  let completed=0
  for(const [index,action] of actions.entries()){
    if(issues||stopped||!await perform(frame,action,index))break
    completed++
  }
  // Flush animation callbacks and browser policy/console reports after the
  // final action. Tests requiring an async result should use an expect step.
  await delay(90)
  if(!frame.url().startsWith(project+'/')){issue('页面离开离线项目。');return false}
  await report(frame,'终态')
  const passed=completed===actions.length&&!issues
  log('网页检查'+(passed?'通过':'未通过')+' · 完成 '+completed+'/'+actions.length+' 项操作 · '+issues+' 条页面错误')
  return passed
}

async function main(data){
  let ok=false
  try{ok=await run(data)}
  catch(e){
    log(!browser?'无法启动隔离浏览器，请检查本机 Edge 或 Chrome。':
      e.name==='TimeoutError'?'页面加载或渲染超时，请检查脚本和资源。':'页面未完成加载，请检查入口、脚本和资源。')
  }finally{
    await browser?.close().catch(()=>{})
    send({ok})
    process.stdin.destroy()
  }
}
let raw=''
process.stdin.setEncoding('utf8')
process.stdin.on('data',part=>{
  raw+=part
  if(raw.endsWith('\n')){
    const data=JSON.parse(raw)
    raw=''
    void main(data)
  }
})
process.stdin.on('end',()=>{
  stopped=true
  void browser?.close().catch(()=>{})
})
