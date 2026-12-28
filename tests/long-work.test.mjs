import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {Store} from '../server/store.mjs'
import {seedTestProjects} from './fixtures.mjs'
import {Office} from '../server/api.mjs'
import {parsePlan} from '../server/plan.mjs'

const plan=(...plan)=>({summary:'分配工作',plan})
const task=(id,member,after=[])=>({member,id,after,task:'执行 '+id})
const write=(file,content,tests=[])=>({summary:'文件已准备',edits:[{path:file,content}],tests})
const required=[{path:'sum.js',code:"assert(sum(2,3)===5,'相加结果不正确')"}]
const ok={summary:'已核实'}
function setup(t,respond){
  const base=path.resolve(os.tmpdir())
  const root=fs.mkdtempSync(path.join(base,'ai-office-flow-'))
  const calls=[]
  let service,team
  async function gen(req){
    const n=calls.filter(x=>x.model===req.model).length+1
    calls.push(req)
    const reply=await respond(req.model,n,req)
    return {text:typeof reply==='string'?reply:JSON.stringify(reply),usage:{input:20,output:10}}
  }
  const wait=fn=>t.waitFor(fn,{timeout:25000,interval:12})
  function start(db=new Store(root)){
    service=new Office(db,()=>{},gen)
    team=service.db.teams[0]
    for(const m of team.members)Object.assign(m,{provider:'codex',model:m.name})
    service.db.save('teams',team)
  }
  start(seedTestProjects(new Store(root)))
  t.after(async()=>{
    service.close()
    await wait(()=>assert.equal(service.engine.live.size,0))
    assert.equal(path.dirname(root),base)
    assert.match(path.basename(root),/^ai-office-flow-[a-z0-9]+$/i)
    fs.rmSync(root,{recursive:true,force:true,maxRetries:4})
  })
  const act=(action,b={})=>service.action({action,team:team.id,...b})
  const job=()=>service.db.jobs[0]
  return {
    get team(){return team},get app(){return service},get j(){return job()},calls,act,wait,
    run:(config={})=>act('job',{prompt:'完成长任务',extended:true,...config}),
    direct:(config={})=>act('job',{prompt:'单独委托',member:team.members[1].id,extended:true,...config}),
    control:(cmd,b)=>act('control',{job:job().id,cmd,...b}),
    settled:async(expected='done')=>{
      await wait(()=>assert.ok(!['running','queued'].includes(job().status)&&service.engine.live.size===0))
      assert.equal(job().status,expected,JSON.stringify({error:job().error,steps:job().steps.map(s=>[s.ref,s.status,s.checks])}))
    },
    async reboot(){
      const old=service;old.close()
      await wait(()=>assert.equal(old.engine.live.size,0));start()
    }
  }
}

test('解析多段工作，允许前向引用，拒绝缺失、重复及循环依赖',()=>{
  const people=[{id:'1',name:'Luna'},{id:'2',name:'Max'}]
  const parse=(...a)=>parsePlan(plan(...a),people,true).plan.map(x=>x.ref)
  assert.deepEqual(parse(task('c','Max',['b']),task('b','Luna',['a']),task('a','Luna')),['a','b','c'])
  assert.throws(()=>parse(task('c','Max',['b'])),/不存在/)
  assert.throws(()=>parse(task('a','Luna',['b']),task('b','Max',['a'])),/循环/)
  assert.throws(()=>parse(task('a','Luna'),task('a','Max')),/重复/)
  assert.throws(()=>parse(task('a','Luna',['a'])),/自身/)
  assert.throws(()=>parse(task('a','Nova')),/无效/)
  assert.throws(()=>parse(...Array.from({length:13},(_,i)=>task('a'+i,'Luna'))),/12/)
})

test('真实 JS 断言失败后修复，下游读取上游结果且继承测试，只有末版可审批',async t=>{
  const h=setup(t,(m,n,req)=>{
    if(m==='Alex')return n===1?plan(task('use','Max',['make']),task('make','Luna')):'汇报'
    if(m==='Luna'){
      if(n===1)return write('sum.js','function sum(a,b){return a-b}',required)
      assert.match(req.prompt,/相加结果不正确/)
      return write('sum.js','function sum(a,b){return a+b}')
    }
    if(m==='Max'){
      assert.match(req.prompt,/上游候选文件 sum\.js/)
      if(n===1)return {tool:'read',path:'sum.js'}
      assert.match(req.prompt,/return a\+b/)
      return write('sum.js','function sum(a,b){return a+b}\nconst ready=true;')
    }
    assert.match(req.prompt,/pass · test · sum.js/)
    return ok
  })
  h.run();await h.settled()
  const [first,last]=h.app.db.drafts
  const [,w1,w2]=h.j.steps
  assert.equal(w1.repairs,1)
  assert.equal(w1.attempts[0].checks.at(-1).status,'fail')
  assert.equal(w2.checks.at(-1).kind,'test')
  assert.equal(w2.checks.at(-1).status,'pass')
  assert.deepEqual(w2.after,[w1.id])
  assert.equal(first.status,'superseded')
  assert.equal(last.basedOn,first.id)
  assert.equal(fs.existsSync(path.join(h.team.root,'sum.js')),false)
  assert.throws(()=>h.act('approve',{id:first.id}),/已变化/)
  assert.equal(h.act('draft',{id:last.id}).tests.length,1)
  h.act('approve',{id:last.id})
  assert.match(fs.readFileSync(path.join(h.team.root,'sum.js'),'utf8'),/const ready/)
  assert.deepEqual(h.calls.map(r=>r.model),['Alex','Luna','Luna','Max','Max','Nova','Alex'])
  assert.equal(h.j.calls,7)
})

test('上游修改只重跑传递依赖及复核，独立工作和草稿不变',async t=>{
  const h=setup(t,(m,n,req)=>{
    if(m==='Alex')return n===1?plan(task('a','Luna'),task('x','Max'),task('b','Luna',['a']),task('c','Luna',['b'])):'完成'
    if(m==='Max')return write('other.md','独立文件')
    if(m==='Luna')return write('work.md','第 '+n+' 版')
    return ok
  })
  h.run();await h.settled()
  const start=h.j.steps.find(s=>s.ref==='a')
  h.control('revise',{step:start.id,note:'方向变更'})
  await h.settled()
  assert.equal(h.calls.filter(c=>c.model==='Max').length,1)
  assert.equal(h.calls.filter(c=>c.model==='Luna').length,6)
  assert.equal(h.calls.filter(c=>c.model==='Nova').length,2)
  const drafts=h.app.db.drafts
  assert.deepEqual(drafts.filter(d=>d.path==='work.md').map(d=>d.status),['obsolete','obsolete','obsolete','superseded','superseded','pending'])
  assert.equal(drafts.filter(d=>d.status==='pending').length,2)
  assert.match(h.act('draft',{id:drafts.at(-1).id}).content,/第 6 版/)
})

test('分支后执行也要看见自己的上游版本，不能被并列成员的新版替换',async t=>{
  const h=setup(t,(m,n,req)=>{
    if(m==='Alex')return n===1?plan(task('base','Luna'),task('rewrite','Max',['base']),task('refer','Luna',['base'])):'汇报'
    if(m==='Max')return write('note.md','另一个分支的修订')
    if(m==='Luna'){
      if(n===1)return write('note.md','最初交付')
      if(n===2)return {tool:'read',path:'note.md'}
      assert.match(req.prompt,/最初交付/)
      assert.doesNotMatch(req.prompt,/另一个分支的修订/)
    }
    if(m==='Nova')assert.match(req.prompt,/另一个分支的修订/)
    return ok
  })
  h.app.db.settings.concurrency=1
  h.run();await h.settled()
  assert.deepEqual(h.app.db.drafts.map(d=>d.status),['superseded','pending'])
})

test('停机后恢复工作区，独立成员和其他团队无法读取私有暂存文件',async t=>{
  const h=setup(t,async(m,n,req)=>{
    if(m==='Alex')return n===1?plan(task('a','Luna'),task('b','Max')):'汇总'
    if(m==='Luna'){
      if(n===1)return {tool:'stage',path:'out/note.md',content:'临时交付材料'}
      if(n===2)return sleep(30000,'无效结果',{signal:req.signal})
      if(n===3){assert.match(req.prompt,/个人暂存文件 out\/note.md/);return {tool:'read',path:'out/note.md'}}
      assert.match(req.prompt,/临时交付材料/)
      return {summary:'继续完成'}
    }
    if(m==='Max'){
      if(n===1)return {tool:'read',path:'out/note.md'}
      assert.doesNotMatch(req.prompt,/临时交付材料/)
      assert.match(req.prompt,/工具拒绝/)
    }
    return ok
  })
  h.run()
  await h.wait(()=>assert.ok(h.j.steps[1]?.staged?.length&&h.j.steps[2]?.status==='done'&&h.calls.filter(c=>c.model==='Luna').length===2))
  const query={job:h.j.id,step:h.j.steps[1].id,path:'out/note.md'}
  assert.equal(h.act('scratch',query).content,'临时交付材料')
  assert.throws(()=>h.act('scratch',{...query,team:h.app.db.teams[1].id}),/不属于/)
  assert.throws(()=>h.act('scratch',{...query,step:h.j.steps[2].id}),/关闭/)
  assert.equal(fs.existsSync(path.join(h.team.root,'out')),false)
  await h.reboot()
  assert.equal(h.j.status,'paused')
  assert.equal(h.act('scratch',query).content,'临时交付材料')
  h.control('resume');await h.settled()
  assert.equal(h.app.db.drafts.length,1)
  assert.equal(h.app.db.scratch(query.step).files.length,0)
  assert.equal(h.calls.filter(c=>c.model==='Max').length,2)
})

test('断言不能通过反复提交空结果移除，失败文件只在暂存区，取消后清理',async t=>{
  const h=setup(t,(_,n)=>n===1?write('sum.js','function sum(a,b){return a-b}',required):ok)
  h.direct();await h.settled('error')
  assert.equal(h.calls.length,3)
  assert.equal(h.app.db.drafts.length,0)
  const s=h.j.steps[0]
  assert.equal(s.checks.at(-1).status,'fail')
  assert.equal(h.app.db.scratch(s.id).tests.length,1)
  h.control('cancel')
  assert.equal(h.app.db.scratch(s.id).files.length,0)
})

test('请求预算到达后停止，明确追加额度后继续',async t=>{
  const h=setup(t,(_,n)=>n<=4?{tool:'list',path:'.'}:ok)
  h.direct({budget:4});await h.settled('error')
  assert.equal(h.j.calls,4);assert.match(h.j.error,/预算/)
  h.control('extend');await h.settled()
  assert.equal(h.j.budget,16);assert.equal(h.j.calls,5)
})

test('工作笔记按团队和收件人隔离，相关笔记优先且不会复制到新项目',async t=>{
  const h=setup(t,()=>ok)
  const designer=h.team.members[1].id
  h.act('note.save',{member:designer,title:'长任务计分例外',text:'策划岗位示例'})
  for(let i=0;i<6;i++)h.act('note.save',{title:'色彩约定'+i,text:'用暖色'})
  h.act('note.save',{title:'单独委托',text:'团队交接数据'})
  h.direct()
  await h.settled()
  assert.match(h.calls[0].system,/策划岗位示例/)
  assert.match(h.calls[0].system,/团队交接数据/)
  assert.equal(h.j.steps[0].references.length,4)
  h.act('note.save',{title:'这次要记住',text:'团队已记录',job:h.j.id})
  const note=h.team.notes[0]
  assert.equal(note.source.job,h.j.id)
  h.act('chat',{member:h.team.members[2].id,prompt:'单独委托，看看这次要记住什么'})
  await h.wait(()=>assert.equal(h.app.db.chats[0].pending,false))
  assert.doesNotMatch(h.calls[1].system,/策划岗位示例/)
  assert.match(h.calls[1].system,/团队已记录/)
  const other=h.act('team.create',{copy:h.team.id,name:'新项目'}).id
  assert.equal(h.app.db.lookup('teams',other).notes,undefined)
  assert.throws(()=>h.act('note.remove',{team:other,id:note.id}),/不存在/)
  assert.throws(()=>h.act('note.save',{team:other,job:h.j.id,title:'错用',text:'禁止复制'}),/其他团队/)
  h.act('note.remove',{id:note.id})
  assert.ok(!h.team.notes.some(n=>n.id===note.id))
})

test('验证文件只读当前版本，禁止跨团队取草稿，不调用模型',async t=>{
  const h=setup(t,()=>write('sum.js','function sum(a,b){return a+b}'))
  const file=path.join(h.team.root,'sum.js')
  fs.writeFileSync(file,'function sum(a,b){return a-b}')
  const {revision}=h.act('read',{path:'sum.js'})
  const verify={path:'sum.js',revision,code:required[0].code}
  assert.equal((await h.act('verifyFile',verify)).results.at(-1).status,'fail')
  fs.writeFileSync(file,'function sum(a,b){return a+b}')
  await assert.rejects(h.act('verifyFile',verify),/文件已变化/)
  assert.equal(h.calls.length,0)
  h.direct();await h.settled()
  const id=h.app.db.drafts[0].id
  await assert.rejects(h.act('verifyFile',{...verify,id,team:h.app.db.teams[1].id}),/不属于/)
  const r=await h.act('verifyFile',{...verify,id})
  assert.equal(r.results.at(-1).status,'pass')
  assert.equal(h.calls.length,1)
})

test('本地巡检自动检查根目录代码的语法，零模型调用',async t=>{
  const h=setup(t,()=>{throw Error('不得联网')})
  h.act('bind',{provider:'local'})
  fs.writeFileSync(path.join(h.team.root,'config.json'),'{oops')
  fs.writeFileSync(path.join(h.team.root,'app.ts'),'const x:number=1')
  h.run();await h.settled()
  assert.equal(h.calls.length,0)
  assert.match(h.j.result,/config.json · 失败/)
  assert.match(h.j.result,/app.ts · 通过/)
  assert.match(h.j.warning,/语法错误/)
})

test('相同文件的并行提交拒绝后到者，用户可以只调整出错步骤',async t=>{
  const h=setup(t,(m,n,req)=>{
    if(m==='Alex')return n===1?plan(task('a','Luna'),task('b','Max')):'汇总'
    if(m==='Nova')return ok
    return write(n===1?'shared.md':'changed.md',m)
  })
  h.run();await h.settled('error')
  assert.match(h.j.error,/同时改动/)
  assert.equal(h.app.db.drafts.length,1)
  h.control('revise',{note:'改用另一个文件',step:h.j.steps.find(s=>s.status==='error').id})
  await h.settled()
  assert.deepEqual(h.app.db.drafts.map(d=>d.path),['shared.md','changed.md'])
})

test('读到的版本和提交时不同则中止，审批时也检测冲突且展示当前文件',async t=>{
  const h=setup(t,(_,n)=>{
    if(n===1)return {tool:'read',path:'README.md'}
    if(n===2)fs.writeFileSync(file,'外部修改')
    return write('README.md','准备提交')
  })
  const file=path.join(h.team.root,'README.md')
  h.direct();await h.settled('error')
  assert.match(h.j.error,/读取后/)
  assert.equal(h.app.db.drafts.length,0)
  h.control('resume');await h.settled()
  const d=h.app.db.drafts[0]
  fs.writeFileSync(file,'又有新内容')
  const preview=h.act('draft',{id:d.id})
  assert.equal(preview.conflict,true)
  assert.equal(preview.current,'又有新内容')
  assert.throws(()=>h.act('approve',{id:d.id}),/冲突/)
  assert.equal(fs.readFileSync(file,'utf8'),'又有新内容')
})
