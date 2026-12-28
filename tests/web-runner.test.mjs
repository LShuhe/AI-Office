import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {browserAvailable,browserContextOptions,browserLaunchOptions,runWeb} from '../server/web-runner.mjs'

const page=(content,actions=[])=>({entry:'demo.html',files:[{path:'demo.html',content}],actions})
const web={skip:browserAvailable()?false:'未安装支持的桌面浏览器',timeout:30000}

test('离线网页只接受快照内 HTML 入口和有限的 CSS 操作',async()=>{
  const basic=page('<h1>Hello</h1>')
  const click={kind:'click',selector:'button'}
  const invalid=[
    {entry:'https://example.invalid/app.html'},{entry:'../app.html'},{entry:'other.html'},
    {entry:'C:\\Users\\demo.html'},{entry:'file:///app.html'},
    {files:[...basic.files,...basic.files]},{files:[{path:'demo.html',content:'a'.repeat(4*1024*1024+1)}]},
    {actions:Array(13).fill(click)},{actions:[{...click,kind:'evaluate'}]},{actions:[{...click,script:'1'}]},
    {actions:[{...click,kind:'press',value:'Control+V'}]},{actions:[{...click,selector:'button >> xpath=..'}]},
    {actions:[{...click,kind:'fill',value:'a'.repeat(1001)}]},{actions:[{...click,kind:'expect',value:''}]}
  ]
  for(const bad of invalid){
    const result=await runWeb({...basic,...bad,onLine:()=>assert.fail('无效请求不得启动浏览器')})
    assert.equal(result.ok,false)
    assert.ok(result.output.length)
  }
  await assert.rejects(runWeb({...basic,signal:AbortSignal.abort()}),{name:'AbortError'})
  assert.equal(browserContextOptions().offline,true)
  assert.equal(browserContextOptions().acceptDownloads,false)
  assert.equal(browserContextOptions().serviceWorkers,'block')
  if(browserAvailable()){
    assert.equal(browserLaunchOptions().chromiumSandbox,true)
    assert.ok(!browserLaunchOptions().args.includes('--no-sandbox'))
  }
})

test('真实浏览器执行模块和 CSS、同源 JSON、表单填写、回车、点击及可见文本断言',web,async()=>{
  const lines=[],views=[]
  const result=await runWeb({
    entry:'页面/开始页.html',
    files:[
      {path:'页面/开始页.html',content:'<!doctype html><title>计分练习</title><link rel="stylesheet" href="app.css"><form><input id="name" placeholder="姓名"><button>加入</button></form><button id="add">加分</button><b id="score">尚未开始</b><script type="module" src="./app.js"></script>'},
      {path:'页面/app.css',content:'#score{color:rgb(5, 10, 15)}'},
      {path:'页面/app.js',content:[
        'import {next} from "../math.js";',
        'const score=document.getElementById("score");',
        'if(getComputedStyle(score).color!=="rgb(5, 10, 15)")throw Error("CSS 未加载");',
        'document.querySelector("form").onsubmit=e=>{e.preventDefault(); score.innerText=document.querySelector("#name").value+" · 已加入"};',
        'document.querySelector("#add").onclick=async()=>{const res=await (await fetch("./data.json?v=1")).json();setTimeout(()=>score.innerText="当前得分 "+next(res.base),80)};'
      ].join('\n')},
      {path:'页面/data.json',content:'{"base":7}'},
      {path:'math.js',content:'export const next = x => x+1'}
    ],
    actions:[
      {kind:'fill',selector:'#name',value:'Luna'},
      {kind:'press',selector:'#name',value:'Enter'},
      {kind:'expect',selector:'#score',value:'Luna · 已加入'},
      {kind:'click',selector:'#add'},
      {kind:'expect',selector:'#score',value:'当前得分 8'}
    ],
    onLine:line=>lines.push(line),onView:view=>views.push(view)
  })
  assert.equal(result.ok,true,result.output)
  assert.equal(result.output,lines.join('\n'))
  assert.match(result.output,/首屏 · 计分练习 .*尚未开始/)
  assert.match(result.output,/控件 .*#name/)
  assert.match(result.output,/第 5 步.*通过/)
  assert.match(result.output,/终态 .*当前得分 8/)
  assert.deepEqual(views.map(v=>v.phase),['首屏','终态'])
  assert.match(views[1].text,/当前得分 8/)
  assert.match(views[0].controls,/#name/)
})

test('可见文本断言失败会报告实际文字，隐藏后代不能让断言误通过',web,async()=>{
  const result=await runWeb(page('<b id="score">3<span hidden>8</span></b>',[
    {kind:'expect',selector:'#score',value:'8'},
    {kind:'click',selector:'#next'}
  ]))
  assert.equal(result.ok,false,result.output)
  assert.match(result.output,/期望包含「8」.*实际为「3」/)
  assert.doesNotMatch(result.output,/#next/)
})

test('浏览器报告真正的 JS 异常，并对控制台和 DOM 摘要限长',web,async()=>{
  const result=await runWeb(page('<script>for(let i=0;i<75;i++)console.log("x".repeat(1000));console.assert(false,"断言失败");throw Error("计分失败")</script><p>'+'a'.repeat(9000)+'</p>'))
  assert.equal(result.ok,false,result.output)
  assert.match(result.output,/JavaScript .*计分失败/)
  assert.match(result.output,/控制台 .*断言失败/)
  assert.ok(result.output.length<8000)
})

test('死循环网页会在指定时限内中断，不产生通过记录',web,async()=>{
  const result=await runWeb(page('<script>while(true){}</script>'))
  assert.equal(result.ok,false,result.output)
  assert.match(result.output,/超时|已停止/)
  assert.doesNotMatch(result.output,/网页检查通过/)
})

test('网页无法请求本机服务或使用 WebSocket，也不能导航到离线工作区外',web,async t=>{
  let requests=0
  const server=createServer((req,res)=>{requests++;res.end('不应读取')})
  server.on('upgrade',(req,socket)=>{requests++;socket.destroy()})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.close();server.closeAllConnections()})
  const host='127.0.0.1:'+server.address().port
  const result=await runWeb(page('<script>'+
    'fetch("http://'+host+'/api").catch(()=>{});'+
    'try{new WebSocket("ws://'+host+'/push")}catch{};'+
    'console.log(typeof RTCPeerConnection+" / "+typeof WebTransport);'+
    '</script><img src="http://'+host+'/example"><script>location.href="http://'+host+'/next"</script>'))
  assert.equal(requests,0)
  assert.equal(result.ok,false,result.output)
  assert.match(result.output,/阻止|网页错误/)
  assert.match(result.output,/undefined \/ undefined/)
  assert.doesNotMatch(result.output,/不应读取/)
})

test('预览运行时可取消，后续不再发出事件，新工作区不沿用上次存储',web,async()=>{
  const ctl=new AbortController(),lines=[]
  const one=page('<script>localStorage.setItem("project","one")</script><h1>办公室一</h1>',[
    {kind:'expect',selector:'#missing',value:'未完成'}])
  await assert.rejects(runWeb({...one,signal:ctl.signal,onLine:line=>{
    lines.push(line)
    if(line.startsWith('首屏'))ctl.abort()
  }}),{name:'AbortError'})
  assert.match(lines.at(-1),/办公室一/)
  const count=lines.length
  const result=await runWeb(page('<script>if(localStorage.getItem("project"))throw Error("串项目")</script><h1>办公室二</h1>'))
  assert.equal(result.ok,true,result.output)
  assert.match(result.output,/办公室二/)
  assert.equal(lines.length,count)
})
