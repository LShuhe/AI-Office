import {createServer} from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {createInterface} from 'node:readline'
import {DatabaseSync} from 'node:sqlite'
import {Store,check} from './store.mjs'
import {Office} from './api.mjs'

const root=path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.svg':'image/svg+xml','.woff2':'font/woff2'}
async function body(req){
  let size=0;const bits=[]
  for await(const bit of req){size+=bit.length;check(size<=256*1024,'请求内容过长。');bits.push(bit)}
  try{return JSON.parse(Buffer.concat(bits).toString('utf8'))}
  catch{throw Error('请求格式有误。')}
}
export function start({dir=process.env.AI_OFFICE_HOME||path.join(root,'.local'),port=Number(process.env.PORT??4317),probe=true,generate}={}){
  const peers=new Set()
  let timer,closing=false
  fs.mkdirSync(dir,{recursive:true})
  const lock=new DatabaseSync(path.join(dir,'instance.sqlite'))
  try{lock.exec('BEGIN EXCLUSIVE')}catch{lock.close();throw Error('同一个数据目录已有服务在运行，请先关闭另一个窗口或服务。')}
  const office=new Office(new Store(dir),()=>{
    if(timer||closing)return
    timer=setTimeout(()=>{
      timer=null
      for(const p of peers)p.write('data: change\n\n')
    },120)
  },generate)
  const server=createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    res.setHeader('Content-Security-Policy',"default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'")
    const json=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data))}
    const host=req.headers.host
    if(closing||!['127.0.0.1:'+server.address().port,'localhost:'+server.address().port].includes(host)||
      (req.headers.origin&&req.headers.origin!=='http://'+host)||req.headers['sec-fetch-site']==='cross-site')return json(403,{error:'仅接受本机同源请求。'})
    try{
      const url=req.url
      if(req.method==='POST'&&url==='/api/action'){
        if(req.headers['x-ai-office']!=='1'||req.headers['content-type']?.split(';')[0]!=='application/json')return json(403,{error:'请求校验失败。'})
        const payload=await body(req)
        check(!closing,'服务已停止。')
        return json(200,await office.action(payload))
      }
      if(req.method!=='GET')return json(405,{error:'请求方式不支持。'})
      if(url==='/api/state')return json(200,office.state())
      if(url==='/api/events'){
        res.writeHead(200,{'Content-Type':'text/event-stream','Connection':'keep-alive'})
        peers.add(res);res.write('retry: 1500\ndata: ready\n\n')
        res.on('close',()=>peers.delete(res));return
      }
      if(url==='/'||url==='/mark.svg'||/^\/assets\/[a-zA-Z0-9_.-]+$/.test(url)){
        const file=path.join(root,'dist',url==='/'?'index.html':url.slice(1))
        if(fs.existsSync(file)&&types[path.extname(file)]){
          const bytes=fs.readFileSync(file)
          res.writeHead(200,{'Content-Type':types[path.extname(file)]})
          return res.end(bytes)
        }
      }
      json(404,{error:url==='/'?'请先运行 npm run build':'资源不存在。'})
    }catch(err){json(400,{error:String(err.message||'操作失败').slice(0,800)})}
  })
  const ping=setInterval(()=>{for(const p of peers)p.write(': keepalive\n\n')},20000)
  ping.unref()
  function close(){
    if(closing)return
    closing=true;clearTimeout(timer);clearInterval(ping)
    for(const p of peers)p.end()
    server.close();server.closeAllConnections()
    office.close();lock.close()
  }
  server.on('error',close)
  server.listen(port,'127.0.0.1',()=>{if(probe)office.probe().catch(()=>{})})
  return {server,office,close}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const {server,close}=start()
  server.once('listening',()=>console.log('AI_OFFICE_URL=http://127.0.0.1:'+server.address().port))
  server.once('error',e=>{console.error(e.message);process.exitCode=1})
  process.once('SIGINT',close);process.once('SIGTERM',close)
  if(process.env.PORT==='0'){
    const reader=createInterface({input:process.stdin})
    reader.on('line',line=>{if(line.trim()==='shutdown'){reader.close();process.stdin.pause()}})
    reader.once('close',close)
  }
}
