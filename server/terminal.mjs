import {check,clean,stamp,uid} from './store.mjs'
import {clean as projectPath} from './workspace.mjs'
import {projectView} from './project-view.mjs'
import {validateWebActions,browserAvailable,runWeb} from './web-runner.mjs'

const names={build:'项目构建',test:'跨文件测试',run:'运行程序',browser:'浏览器',python:'Python',typecheck:'类型检查'}
const source=/\.(?:[cm]?[jt]s|[jt]sx)$/i
const html=/\.html?$/i
export function commandSpec(obj){
  const command=obj?.command
  check(typeof command==='string'&&Object.hasOwn(names,command),'请选择构建、测试、运行、浏览器或 Python。不支持系统命令。')
  check(!Object.keys(obj).some(k=>!['command','entry','code','actions','tool'].includes(k)),'命令只允许入口、测试文本和网页操作。')
  const entry=projectPath(clean(obj.entry,512))
  if(command==='typecheck')check(/\.(?:[cm]?ts|tsx)$/i.test(entry),'类型检查需要 TypeScript 入口。')
  check(command==='browser'?html.test(entry):command==='python'?/\.py$/i.test(entry):source.test(entry)||(command==='build'&&html.test(entry)),'入口扩展名与运行方式不符。')
  const spec={command,entry}
  if(obj.code!==undefined&&obj.code!==''){
    check(['test','python'].includes(command)&&typeof obj.code==='string'&&obj.code.isWellFormed()&&!obj.code.includes('\0')&&Buffer.byteLength(obj.code)<=16384,'测试文本只适用于跨文件测试或 Python，最多 16 KiB。')
    if(obj.code.trim())spec.code=obj.code
  }
  if(command==='browser')spec.actions=validateWebActions(obj.actions)
  else check(obj.actions===undefined,'只有浏览器能执行网页操作。')
  return spec
}

export function commandRow(spec,who='agent'){
  return {id:uid(),command:spec.command,entry:spec.entry,label:names[spec.command],who,
    status:'running',start:stamp(),output:'',ms:0}
}

const clip=(text,n=5200)=>text.length<=n?text:text.slice(0,Math.floor(n/2))+'\n…中间输出已省略…\n'+text.slice(-Math.floor(n/2))
const trim=text=>String(text).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,'').toWellFormed()
export const describe=row=>[row.label,row.entry,row.status==='pass'?'通过':row.status==='fail'?'失败':row.status==='cancelled'?'已取消':'执行中',
  row.ms+' ms',row.omitted?'未装入 '+row.omitted+' 项':'',row.output].filter(Boolean).join(' · ')
export const asCheck=row=>({kind:row.label,path:row.entry,status:row.status,message:clip(row.output,1100),ms:row.ms})

export function deliverySpecs(job){
  const specs=new Map()
  for(const step of job.steps.filter(s=>s.kind==='work')){
    for(const c of step.savedCommands||[])specs.set(JSON.stringify(c),c)
  }
  if(job.acceptance)specs.set(JSON.stringify(job.acceptance),job.acceptance)
  return [...specs.values()]
}

// The active model slot still belongs to its member. Bound the memory-heavy
// browser launches across manual sessions and all teams independently.
let slots=0
const waiters=new Set()
async function withBrowser(signal,fn){
  while(slots>=2){
    signal.throwIfAborted()
    await new Promise((resolve,reject)=>{
      const resume=()=>{waiters.delete(resume);signal.removeEventListener('abort',cancel);resolve()}
      const cancel=()=>{waiters.delete(resume);reject(signal.reason)}
      waiters.add(resume)
      signal.addEventListener('abort',cancel,{once:true})
    })
  }
  signal.throwIfAborted()
  slots++
  try{return await fn()}finally{slots--;for(const resume of [...waiters])resume()}
}

async function invoke(spec,files,signal,onLine,onView){
  const options={...spec,files,signal,onLine,onView}
  if(spec.command==='python')return withBrowser(signal,async()=>{
    const {runPython}=await import('./python-runner.mjs')
    return runPython(options)
  })
  const {runBuild}=await import('./project-build.mjs')
  if(spec.command!=='browser')return runBuild(options)
  const built=await runBuild({...options,command:'build'})
  signal.throwIfAborted()
  if(!built.ok)return built
  check(built.webFiles?.length,'未生成可供浏览器打开的项目。')
  onLine('已完成入口构建，准备浏览器')
  const web=await withBrowser(signal,()=>runWeb({...options,files:built.webFiles}))
  return {ok:web.ok,output:clip(built.output,650)+'\n'+web.output}
}

// Keep the full source and generated bundles out of state, model logs and SSE.
// Reuse a successful check only within the same work attempt and identical view.
export async function executeCommand({row,spec,root,overlays,signal,notify,sample,cache}){
  const onLine=text=>{
    if(signal.aborted)return
    row.output=clip((row.output?row.output+'\n':'')+trim(text),2400)
    row.ms=stamp()-row.start
    notify()
  }
  try{
    signal.throwIfAborted()
    onLine('准备项目快照')
    const view=sample?{files:example(),omitted:0,fingerprint:'office-demo-1'}:
      await projectView({root,overlays,entry:spec.entry,signal})
    signal.throwIfAborted()
    row.count=view.files.length
    row.omitted=view.omitted
    row.revision=view.fingerprint.slice(0,12)
    row.fingerprint=view.fingerprint
    const key=view.fingerprint+JSON.stringify(spec)
    const earlier=cache?.get(key)
    if(earlier){
      row.reuse=earlier.id
      row.status='pass'
      row.output=earlier.output
      return row
    }
    onLine('已装入 '+row.count+' 份文本'+(row.omitted?'，另有 '+row.omitted+' 项未装入':''))
    const result=await invoke(spec,view.files,signal,onLine,frame=>{
      if(!signal.aborted){(row.views??=[]).push(frame);notify()}
    })
    signal.throwIfAborted()
    row.status=result.ok?'pass':'fail'
    row.output=clip(trim(result.output||'没有返回输出。'))
    if(result.ok)cache?.set(key,row)
  }catch(err){
    if(signal.aborted){
      row.status='cancelled'
      row.output='本次运行已取消。'
      signal.throwIfAborted()
    }
    row.status='fail'
    row.output=clip(trim(err.message||'运行失败。'),1200)
  }finally{
    row.ms=stamp()-row.start
    if(!signal.aborted)notify()
  }
  return row
}

function example(){
  return [
    {path:'score.ts',content:'export function addScore(n: number, delta: number) { return n + Math.max(0, delta) }'},
    {path:'main.ts',content:"import {addScore} from './score'; console.log('初始 8 分，增加 5 分后的得分',addScore(8,5))"},
    {path:'index.html',content:'<!doctype html><html lang="zh"><meta charset="utf-8"><title>计分台</title><h1>计分台</h1><output id="score">0 分</output><button id="add">加 5 分</button><script type="module" src="./counter.ts"></script></html>'},
    {path:'counter.ts',content:"import {addScore} from './score'; let n=0; document.querySelector('#add')!.addEventListener('click',()=>{n=addScore(n,5);document.querySelector('#score')!.textContent=n+' 分'})"},
    {path:'score.py',content:'def add_score(n, delta):\n    return n + max(0, delta)\n'},
    {path:'main.py',content:"from score import add_score\nprint('初始 8 分，增加 5 分后的得分',add_score(8,5))\n"}
  ]
}

export class ManualTerminals {
  constructor(db,notify){
    this.db=db
    this.notify=notify
    this.running=new Map()
    this.history=[]
    this.closed=false
    this.browser=browserAvailable()
  }
  start(team,b){
    check(team.members.some(m=>m.id===b.member),'请选择当前团队的成员。')
    check(this.running.size<3,'已有三个手动终端在运行，请稍后重试。')
    check(!this.history.some(r=>r.member===b.member&&r.status==='running'),'这位成员已经有一项手动验证在运行。')
    const spec=commandSpec(b.spec)
    check(['example','project','drafts'].includes(b.source),'请选择要运行的项目版本。')
    const overlays=[]
    if(b.source==='drafts'){
      const job=this.db.lookup('jobs',b.job)
      check(job.team===team.id&&job.status==='done','请先完成本团队的任务。')
      for(const d of this.db.drafts)if(d.job===job.id&&d.team===team.id&&d.status==='pending')overlays.push(this.db.content(d.id))
      check(overlays.length,'此任务已经没有待审批草稿。')
    }
    const row={...commandRow(spec,'manual'),member:b.member,team:team.id,source:b.source,spec,job:b.source==='drafts'?b.job:undefined}
    const ctl=new AbortController()
    this.running.set(row.id,ctl)
    // Only the current service keeps these user-initiated commands. In
    // particular they never become part of an agent's model context.
    let kept=0
    this.history=[row,...this.history].filter(r=>r.member!==row.member||++kept<=5)
    if(this.history.length>60)this.history=this.history.filter((r,i)=>i<60||r.status==='running')
    executeCommand({row,spec,root:team.root,overlays,sample:b.source==='example',signal:ctl.signal,notify:this.notify})
      .catch(()=>{}).finally(()=>{this.running.delete(row.id);if(!this.closed)this.notify()})
    return {id:row.id}
  }
  cancel(team,id){
    check(this.history.some(r=>r.team===team.id&&r.id===id&&r.status==='running')&&this.running.has(id),'找不到正在执行的手动验证。')
    this.running.get(id).abort()
  }
  close(){
    this.closed=true
    for(const c of this.running.values())c.abort()
  }
}
