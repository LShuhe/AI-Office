import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {Office} from '../server/api.mjs'
import {Store} from '../server/store.mjs'
import {seedTestProjects} from './fixtures.mjs'
import {commandSpec} from '../server/terminal.mjs'

const sum={command:'test',entry:'src/math.ts',code:'assert(add(2,3)===5,"错误的求和")'}
const ts=ok=>({path:'src/math.ts',content:'export function add(a: number,b: number){return a'+(ok?'+':'-')+'b}'})
const finish=(...edits)=>({summary:'已提交',edits})
const plan={summary:'执行',plan:[{member:'Luna',id:'math',task:'设计计分'},{member:'Max',id:'use',task:'接入计分',after:['math']}]}
const setup=(t,handler)=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'office-runtime-'))
  let office,team
  const calls=[]
  const wait=fn=>t.waitFor(fn,{timeout:75000,interval:20})
  const job=()=>office.db.jobs.at(-1)
  async function generate(req){
    calls.push(req.model)
    const result=await handler(req.model,calls.filter(m=>m===req.model).length,req.prompt)
    return {text:typeof result==='string'?result:JSON.stringify(result)}
  }
  function start(db=new Store(tmp)){
    office=new Office(db,()=>{},generate)
    team=office.db.teams[0]
    for(const m of team.members)Object.assign(m,{provider:'codex',model:m.name})
    office.db.save('teams',team)
  }
  start(seedTestProjects(new Store(tmp)))
  const act=(action,b={})=>office.action({action,team:team.id,...b})
  const run=(b={})=>act('job',{prompt:'开发计分工具',extended:true,...b})
  const direct=(b={})=>run({member:team.members[1].id,...b})
  const settled=async(status='done')=>{
    await wait(()=>assert.ok(!office.engine.live.size&&!['queued','running'].includes(job().status)))
    assert.equal(job().status,status,job().error)
  }
  const manual=async(spec,source='example',more={})=>{
    const {id}=act('terminal.start',{source,member:team.members[1].id,spec,...more})
    const row=()=>office.state().terminals.find(r=>r.id===id)
    await wait(()=>assert.ok(row()?.status!=='running'))
    return row()
  }
  t.after(async()=>{
    const app=office
    app.close()
    await wait(()=>assert.equal(app.engine.live.size+app.terminals.running.size,0))
    assert.equal(path.dirname(tmp),path.resolve(os.tmpdir()))
    assert.match(path.basename(tmp),/^office-runtime-[a-z0-9]+$/i)
    fs.rmSync(tmp,{recursive:true,force:true,maxRetries:4})
  })
  return {get app(){return office},get team(){return team},get job(){return job()},act,calls,run,direct,settled,wait,manual,
    async reload(){const old=office;old.close();await wait(()=>assert.equal(old.engine.live.size,0));start()}}
}

test('终端协议拒绝主机命令、路径穿越、链接、超量步骤及多余参数',()=>{
  for(const invalid of [
    {command:'cmd',entry:'x.js'},{command:'constructor',entry:'x.ts'},{command:'test',entry:'../x.js'},
    {command:'browser',entry:'https://outside.invalid/a.html'},{command:'run',entry:'a.js',args:[]},
    {...sum,code:'a'.repeat(16385)},{...sum,env:{}},{...sum,entry:'.env'},
    {command:'browser',entry:'a.html',actions:Array(13).fill({kind:'click',selector:'button'})}
  ])assert.throws(()=>commandSpec(invalid))
  assert.deepEqual(commandSpec({...sum,tool:'exec'}),sum)
})

test('成员检索 → 精确修改 → 真实跨文件断言 → 评审再运行，所有操作先于写入',async t=>{
  const h=setup(t,(member,n,prompt)=>{
    if(member==='Alex')return n===1?plan:'用户可审批'
    if(member==='Luna'){
      if(n===1)return {tool:'search',query:'return a-b',path:'src'}
      if(n===2){
        assert.match(prompt,/src\/math.ts:1:/)
        return {tool:'patch',path:'src/math.ts',before:'return a-b',after:'return a+b'}
      }
      if(n===3)return {tool:'exec',...sum}
      assert.match(prompt,/跨文件测试 · src\/math.ts · 通过/)
      return finish()
    }
    if(member==='Max')return {...finish({path:'main.ts',content:"import {add} from './src/math'; console.log('分数',add(3,9))"}),
      commands:[{command:'run',entry:'main.ts'}]}
    if(n===1){
      assert.match(prompt,/分数 12/)
      return {tool:'exec',command:'run',entry:'main.ts'}
    }
    return finish()
  })
  const file=path.join(h.team.root,'src','math.ts')
  fs.mkdirSync(path.dirname(file))
  fs.writeFileSync(file,ts(false).content)
  h.run()
  await h.settled()
  const [,a,b,r]=h.job.steps
  assert.deepEqual(a.trace.filter(t=>['search','patch'].includes(t.kind)).map(r=>r.kind),['search','patch'])
  assert.equal(a.runs.length,1)
  assert.equal(a.runs[0].status,'pass')
  assert.match(b.runs[0].output,/分数 12/)
  assert.equal(r.runs[0].status,'pass')
  assert.equal(h.app.db.drafts.length,2)
  assert.equal(fs.readFileSync(file,'utf8'),ts(false).content)
  assert.equal(fs.existsSync(path.join(h.team.root,'main.ts')),false)
  const runs=h.calls.length
  const manual=await h.manual({command:'run',entry:'main.ts'},'drafts',{job:h.job.id})
  assert.match(manual.output,/分数 12/)
  assert.equal(manual.status,'pass')
  assert.equal(h.calls.length,runs)
  assert.equal(h.job.calls,runs)
  assert.throws(()=>h.act('terminal.start',{team:h.app.db.teams[1].id,member:h.app.db.teams[1].members[0].id,source:'drafts',spec:sum,job:h.job.id}),/本团队/)
  fs.writeFileSync(file,'// 外部同步后发生变化')
  const stale=await h.manual(sum,'drafts',{job:h.job.id})
  assert.equal(stale.status,'fail')
  assert.match(stale.output,/变化/)
})

test('上游曾通过的命令也要在所有成员合并后复测，下游破坏被导入文件不能交付',async t=>{
  const h=setup(t,(member,n)=>{
    if(member==='Alex')return n===1?plan:'不应到达汇总'
    if(member==='Luna')return {...finish(ts(true),{path:'entry.ts',content:"export {add} from './src/math'"}),commands:[{...sum,entry:'entry.ts'}]}
    if(member==='Max')return finish(ts(false))
    return finish()
  })
  h.run({extended:false})
  await h.settled('error')
  assert.match(h.job.error,/联合验收未通过/)
  assert.equal(h.job.steps[1].runs[0].status,'pass')
  assert.equal(h.job.acceptanceRuns.at(-1).status,'fail')
  assert.throws(()=>h.act('approve',{id:h.app.db.drafts.at(-1).id}),/任务完成/)
})

test('单人交付必须执行用户验收，错误结果反馈给成员，修改后通过',async t=>{
  const h=setup(t,(_,i,prompt)=>{
    if(i===1)return finish(ts(false))
    assert.match(prompt,/错误的求和/)
    return finish(ts(true))
  })
  h.direct({acceptance:sum})
  await h.settled()
  const s=h.job.steps[0]
  assert.equal(s.repairs,1)
  assert.deepEqual(s.runs.map(r=>r.status),['fail','pass'])
  assert.equal(h.app.db.drafts.length,1)
  assert.equal(h.app.db.content(h.app.db.drafts[0].id).content,ts(true).content)
  assert.ok(s.runs.every(row=>row.who==='acceptance'))
})

test('最终联合验收失败后仅返工入口负责人的分支，恢复原草稿，再合并验收',async t=>{
  const h=setup(t,(m,n,prompt)=>{
    if(m==='Alex')return n===1?plan:'通过'
    if(m==='Luna')return finish(ts(true))
    if(m==='Max'&&n===1)return finish({path:'score.ts',content:"import {add} from './src/math'; export const score = add(2,2)"},{path:'usage.md',content:'未修改的说明仍要有新版草稿。'})
    if(m==='Max'&&n===2){
      assert.match(prompt,/联合验收没有通过/)
      assert.match(prompt,/个人暂存文件 score.ts/)
      return {tool:'patch',path:'score.ts',before:'add(2,2)',after:'add(2,3)'}
    }
    return finish()
  })
  h.run({acceptance:{command:'test',entry:'score.ts',code:'assert(score===5,"分数应为 5")'}})
  await h.settled()
  assert.deepEqual(h.job.acceptanceRuns.map(r=>r.status),['fail','pass'])
  assert.equal(h.job.acceptanceRepairs,1)
  assert.equal(h.calls.filter(x=>x==='Luna').length,1)
  assert.equal(h.calls.filter(x=>x==='Alex').length,2)
  assert.equal(h.app.db.drafts.filter(x=>x.status==='pending').length,3)
  assert.equal(h.app.db.drafts.filter(x=>x.status==='obsolete').length,2)
  const docs=h.app.db.drafts.filter(d=>d.path==='usage.md')
  assert.equal(docs.length,2)
  for(const d of docs)assert.equal(h.app.db.content(d.id).id,d.id)
  assert.equal(fs.existsSync(path.join(h.team.root,'score.ts')),false)
})

test('验收退回入口负责人时，也还原该成员被下游修改过的初稿',async t=>{
  const h=setup(t,(m,n,prompt)=>{
    if(m==='Alex')return n===1?plan:'完成'
    if(m==='Luna'&&n===1)return finish({path:'index.ts',content:'export const score=2'},ts(true))
    if(m==='Luna'&&n===2){
      assert.match(prompt,/个人暂存文件 src\/math.ts/)
      return {tool:'read',path:'src/math.ts'}
    }
    if(m==='Luna'){
      assert.match(prompt,/return a\+b/)
      return finish({path:'index.ts',content:'export const score=3'})
    }
    if(m==='Max')return finish(ts(false))
    return finish()
  })
  h.run({acceptance:{command:'test',entry:'index.ts',code:'assert(score===3)'}})
  await h.settled()
  assert.deepEqual(h.job.acceptanceRuns.map(r=>r.status),['fail','pass'])
  assert.equal(h.app.db.drafts.filter(d=>d.status==='pending').length,2)
})

test('预算耗尽和服务重启后保留命令要求，失败的断言不能通过省略指令绕过',async t=>{
  const h=setup(t,(_,n)=>{
    if(n===1)return {tool:'stage',...ts(false)}
    if(n===2)return {tool:'exec',...sum}
    if(n<=4)return {tool:'list',path:'.'}
    return finish()
  })
  h.direct({budget:4});await h.settled('error')
  assert.match(h.job.error,/预算/)
  await h.reload()
  h.act('control',{job:h.job.id,cmd:'extend'})
  await h.settled('error')
  assert.match(h.job.error,/验证失败/)
  assert.equal(h.job.steps[0].repairs,2)
  assert.equal(h.app.db.drafts.length,0)
})

test('手动运行可以取消、重复、区分成员，不消耗模型请求',async t=>{
  const h=setup(t,()=>assert.fail('manual command leaked to model'))
  const b={spec:{command:'run',entry:'main.ts'},source:'example',member:h.team.members[0].id}
  const {id}=h.act('terminal.start',b)
  assert.throws(()=>h.act('terminal.start',b),/已经有/)
  assert.throws(()=>h.act('terminal.stop',{id,team:h.app.db.teams[1].id}),/找不到/)
  h.act('terminal.stop',{id})
  await h.wait(()=>assert.equal(h.app.terminals.running.size,0))
  assert.equal(h.app.state().terminals[0].status,'cancelled')
  const row=await h.manual(b.spec)
  assert.match(row.output,/13/)
  assert.equal(row.status,'pass')
  assert.equal(h.app.state().terminals[0].member,h.team.members[1].id)
  assert.equal(h.calls.length,0)
  assert.equal(h.app.db.jobs.length,0)
})

test('审批时核对合并版本，拒绝依赖、改动磁盘均能检测，复测只用服务端固定命令',async t=>{
  const h=setup(t,()=>finish(ts(true),{path:'demo.ts',content:"import {add} from './src/math'; export const n=add(3,4)"}))
  h.direct({acceptance:{command:'test',entry:'demo.ts',code:'assert(n===7)'}})
  await h.settled()
  const info=(replay=false)=>h.act('evidence',{job:h.job.id,replay})
  assert.ok((await info()).matches)
  const more=path.join(h.team.root,'other.md')
  fs.writeFileSync(more,'新的项目说明')
  assert.equal((await info()).matches,false)
  assert.equal((await info(true)).results[0].status,'pass')
  const proofCount=h.job.steps.at(-1).proofs.length
  assert.equal(proofCount,1)
  const d=h.app.db.drafts.find(d=>d.path==='src/math.ts')
  h.act('reject',{id:d.id})
  const r=await info(true)
  assert.equal(r.matches,false)
  assert.equal(r.results[0].status,'fail')
  assert.match(r.results[0].output,/找不到快照模块/)
  await assert.rejects(h.act('evidence',{job:h.job.id,team:h.app.db.teams[1].id,replay:true}),/当前团队/)
  assert.equal(h.calls.length,1)
})
