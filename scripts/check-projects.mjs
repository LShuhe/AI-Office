// End-to-end offline rehearsal with four projects, identical paths, different
// expected values, real workers and one service interruption. No CLI accounts.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {Store} from '../server/store.mjs'
import {seedTestProjects} from '../tests/fixtures.mjs'
import {Office} from '../server/api.mjs'
import {browserAvailable} from '../server/web-runner.mjs'

const recipe=[
  ['number','Luna',[]],['design','Max',[]],
  ['calc','Luna',['number']],['html','Max',['design']],
  ['ts','Luna',['calc']],['py','Max',['number']],
  ['app','Max',['ts','html']],['spec','Luna',['calc']],
  ['run','Max',['app','spec']],['smoke','Luna',['py']],
  ['ui','Max',['run']],['deliver','Luna',['smoke','ui']]
].map(([id,member,after])=>({id,member,after,task:'工序 '+id}))

async function until(test,timeout=150000){
  const end=Date.now()+timeout
  while(!test()){
    if(Date.now()>end)throw Error('项目验收超时')
    await delay(35)
  }
}
const base=path.resolve(os.tmpdir())
const dir=fs.mkdtempSync(path.join(base,'office-real-projects-'))
const then=Date.now()
let requests=0,peak=0,app
const data=(path,content)=>({path,content})
const tsCode=n=>'export function score(points:number){return points+'+n+'}'
const browserTest=n=>({command:'browser',entry:'index.html',actions:[
  {kind:'click',selector:'#add'},{kind:'expect',selector:'#score',value:'CHECK-'+n+'-'+(n+1)}
]})
async function respond({system,prompt,signal}){
  signal.throwIfAborted()
  const markers=new Set((system+prompt).match(/CHECK-\d{3}-/g))
  assert.equal(markers.size,1,'上下文包含错误的项目标识')
  const marker=[...markers][0]
  const n=Number(marker.split('-')[1])
  assert.ok(n>=101&&n<=104)
  requests++
  const result=(...edits)=>({summary:'完成 '+marker,edits})
  const execute=spec=>({...result(),commands:[spec]})
  let reply
  if(prompt.includes('可派工成员'))reply={summary:'四项目执行演练',plan:recipe}
  else if(prompt.includes('待评审：'))reply={summary:'核对项目完成'}
  else if(prompt.includes('成员报告和候选文件'))reply=marker+'交付'
  else{
    const step=prompt.match(/我的任务：工序 ([a-z]+)/)?.[1]
    switch(step){
      case 'number':reply=result(data('constants.json',JSON.stringify({value:n})));break
      case 'design':reply=result(data('style.css','button{padding:12px;color:#173f34}'));break
      case 'calc':reply=result(data('math.ts',tsCode(n)));break
      case 'html':reply=result(data('index.html','<!doctype html><title>'+marker+'</title><link rel="stylesheet" href="style.css"><output id="score">0</output><button id="add">+1</button><script type="module" src="./main.ts"></script>'));break
      case 'ts':reply=execute({command:'typecheck',entry:'math.ts'});break
      case 'py':reply=result(data('compute.py','import json\nwith open("constants.json") as f:\n    score=json.load(f)["value"] + 1\nprint(score)'));break
      case 'app':reply=result(data('main.ts',"import {score} from './math';document.querySelector('#add')!.addEventListener('click',()=>{document.querySelector('#score')!.textContent='"+marker+"'+score(1)})"));break
      case 'spec':reply=execute({command:'test',entry:'math.ts',code:'assert(score(3)==='+ (n+3)+')'});break
      case 'run':reply=execute({command:'build',entry:'index.html'});break
      case 'smoke':reply=execute({command:'python',entry:'compute.py',code:'assert score == '+(n+1)});break
      case 'ui':reply=execute(browserTest(n));break
      case 'deliver':reply=result(data('review.md',marker+'工具复核完成'));break
      default:throw Error('未知工序')
    }
  }
  return {text:typeof reply==='string'?reply:JSON.stringify(reply)}
}
function open(){
  app=new Office(new Store(dir),()=>{peak=Math.max(peak,app.engine.live.size)},respond)
}
const act=(t,action,body={})=>app.action({team:t.id,action,...body})
function check(){
  const stopped=app.db.jobs.find(j=>j.status==='error')
  if(stopped){
    const broken=stopped.steps.find(s=>s.status==='error')
    throw Error(broken?.task+' · '+stopped.error+' · '+JSON.stringify(broken?.checks??[]).slice(-600))
  }
}

try{
  assert.ok(browserAvailable(),'需要本机 Edge 或 Chrome。')
  open()
  seedTestProjects(app.db)
  app.action({action:'settings',...app.db.settings,concurrency:4,apiLimit:60})
  for(let i=2;i<4;i++)app.action({action:'team.create',name:'临时团队 '+i})
  for(const [i,t] of app.db.teams.entries()){
    act(t,'bind',{provider:'codex'}) // injected provider above, never opens the CLI
    act(t,'memory',{memory:'CHECK-'+(i+101)+'-'})
    act(t,'job',{prompt:'对临时计分台做并行联调',extended:true,budget:36,acceptance:browserTest(i+101)})
  }
  await until(()=>{
    check()
    return app.db.jobs.some(j=>j.steps.some(s=>s.runs?.some(r=>r.status==='running'&&r.command==='python')))
  })
  const before=app.db.jobs.flatMap(j=>j.steps.filter(s=>s.status==='done').map(s=>s.id))
  const old=app
  old.close()
  await until(()=>old.engine.live.size===0)
  open()
  assert.equal(app.db.jobs.length,4)
  assert.ok(app.db.jobs.some(j=>j.status==='paused'))
  assert.ok(app.db.jobs.every(j=>['paused','done'].includes(j.status)))
  assert.equal(app.engine.live.size,0)
  const prior=app.db.jobs.flatMap(j=>j.steps.filter(s=>before.includes(s.id)).map(s=>[s.id,s.calls]))
  assert.equal(prior.length,before.length)
  for(const j of app.db.jobs)if(j.status==='paused')act({id:j.team},'control',{job:j.id,cmd:'resume'})
  await until(()=>{check();return !app.engine.live.size&&app.db.jobs.every(j=>j.status==='done')})
  assert.equal(peak,4)
  let completed=0,passes=0,drafts=0
  for(const [i,t] of app.db.teams.entries()){
    const j=app.db.jobs.find(j=>j.team===t.id)
    const marker='CHECK-'+(101+i)+'-'
    const work=j.steps.filter(s=>s.kind==='work')
    const pending=app.db.drafts.filter(d=>d.team===t.id&&d.status==='pending')
    assert.equal(j.result,marker+'交付')
    assert.equal(work.length,12)
    assert.ok(work.every(s=>s.status==='done'))
    for(const s of j.steps){
      const count=prior.find(([id])=>id===s.id)
      if(count)assert.equal(s.calls,count[1],'重启后重复执行已完成步骤')
    }
    const gates=j.steps.at(-1).checks
    assert.equal(gates.length,5)
    assert.ok(gates.every(r=>r.status==='pass'))
    assert.ok(j.acceptanceRuns.some(r=>r.command==='browser'&&r.views.at(-1).text.includes(marker+(102+i))))
    assert.equal(pending.length,7)
    assert.ok((await act(t,'evidence',{job:j.id})).matches)
    assert.ok(!fs.existsSync(path.join(t.root,'index.html')))
    for(const d of pending)act(t,'approve',{id:d.id})
    assert.match(fs.readFileSync(path.join(t.root,'review.md'),'utf8'),new RegExp(marker))
    assert.equal(fs.readFileSync(path.join(t.root,'math.ts'),'utf8'),tsCode(101+i))
    assert.ok((await act(t,'evidence',{job:j.id})).matches)
    completed+=work.length;passes+=gates.length;drafts+=pending.length
  }
  console.log(JSON.stringify({teams:4,completed,peak,retained:before.length,passes,drafts,simulatedModelRequests:requests,elapsedMs:Date.now()-then}))
}finally{
  if(app&&!app.engine.closing)app.close()
  if(app)await until(()=>!app.engine.live.size,35000)
  assert.equal(path.dirname(dir),base)
  assert.match(path.basename(dir),/^office-real-projects-[a-z0-9]+$/i)
  fs.rmSync(dir,{recursive:true,force:true,maxRetries:4})
}
