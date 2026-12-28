import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {Office} from '../server/api.mjs'
import {Store} from '../server/store.mjs'
import {seedTestProjects} from './fixtures.mjs'

// Local scripted replies only. Even a provider named "codex" uses this stub.
function sample(t,reply){
  const base=fs.realpathSync.native(os.tmpdir())
  const dir=fs.mkdtempSync(path.join(base,'office-coop-'))
  const calls=[]
  const office=new Office(seedTestProjects(new Store(dir)),()=>{},async req=>{
    calls.push(req)
    const value=await reply(req,calls)
    return {text:typeof value==='string'?value:JSON.stringify(value),
      usage:req.model==='Max'?undefined:{input:10,output:3}}
  })
  const [team,other]=office.db.teams
  for(const group of [team,other])for(const m of group.members){
    m.provider=m.name==='Max'?'compatible':'codex'
    m.model=m.name
  }
  const wait=fn=>t.waitFor(fn,{interval:8,timeout:12000})
  const act=(action,data={})=>office.action({team:team.id,action,...data})
  const create=(body={})=>office.db.lookup('jobs',act('job',{prompt:'设计计分',extended:true,...body}).id)
  const finish=async j=>{
    await wait(()=>assert.ok(!['running','queued'].includes(j.status)))
    assert.equal(j.status,'done',j.error)
  }
  const ticket=()=>office.state().permissions[0]
  t.after(async()=>{
    office.engine.close()
    await wait(()=>assert.equal(office.engine.live.size,0))
    office.close()
    assert.equal(path.dirname(dir),base)
    assert.match(path.basename(dir),/^office-coop-[a-z0-9]+$/i)
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:3})
  })
  return {office,calls,act,team,other,create,wait,finish,ticket}
}

const assignment=(id,member,after=[])=>({id,member,task:'步骤 '+id,after,deliverable:'规则 '+id})
const plan=(...items)=>({plan:items,summary:'按依赖执行'})
const ok={summary:'已核对'}

test('成员独立讨论、跨模型裁定和交接共用预算，明细按实际提供方记账',async t=>{
  const h=sample(t,({model,prompt,system},calls)=>{
    switch(calls.length){
      case 1:return plan(assignment('rules','Luna'),assignment('code','Max',['rules']))
      case 2:
        assert.match(prompt,/交付要求：规则 rules/)
        return {tool:'ask',member:'Max',question:'分数下限？'}
      case 3:
        assert.match(system,/同事咨询/)
        assert.equal(model,'Max')
        assert.doesNotMatch(system+prompt,/隐藏的聊天|个人存档/)
        return '下限为零'
      case 4:
        assert.match(prompt,/下限为零/)
        return {tool:'debate',member:'Max',question:'扣分怎么办？',position:'扣成负数'}
      case 5:
        assert.equal(model,'Max')
        assert.doesNotMatch(prompt,/扣成负数/)
        return '应该保底'
      case 6:
        assert.equal(model,'Alex')
        assert.match(prompt,/应该保底/)
        assert.match(prompt,/扣成负数/)
        return '决定按零保底'
      case 7:
        assert.match(prompt,/决定按零保底/)
        return {summary:'甲'.repeat(13000)+'中间原文'+'乙'.repeat(13500),handoff:'使用 clampScore'}
      case 8:
        assert.match(prompt,/使用 clampScore/)
        return {tool:'readReport',ref:'rules',offset:12999}
      case 9:
        assert.match(prompt,/中间原文/)
        return ok
      case 10:return ok
      case 11:return '最终建议按零保底'
      default:return '聊天回执'
    }
  })
  h.act('note.save',{title:'步骤 rules',text:'个人存档',member:h.team.members[1].id})
  const j=h.create()
  await h.finish(j)
  assert.equal(j.calls,11)
  assert.equal(j.apiCalls,4)
  const [,a,b]=j.steps
  assert.equal(a.discussions[1].decision,'决定按零保底')
  assert.equal(b.received[0].ref,'rules')
  assert.equal(a.usage.find(x=>x.name==='Max').estimated,2)
  assert.equal(j.input,70)
  assert.equal(j.output,21)
  assert.ok(!h.team.notes.some(n=>n.auto))
  const c=h.office.db.lookup('chats',h.act('chat',{prompt:'隐藏的聊天'}).id)
  await h.wait(()=>assert.ok(!c.pending))
  assert.equal(c.usage[0].input,10)
})

test('重排插入前置工作并改派，保留原依赖、后继和已完成的其他分支',async t=>{
  const h=sample(t,({prompt,system,model})=>{
    if(system.includes('计划调整'))return {summary:'加上边界',owner:'Max',plan:[assignment('limits','Luna')]}
    if(prompt.includes('可派工成员'))return plan(assignment('base','Luna'),assignment('peer','Max'),assignment('code','Luna',['base']),assignment('test','Max',['code']))
    if(prompt.includes('我的任务：步骤 code')){
      if(model==='Luna')return {tool:'replan',reason:'缺少边界'}
      assert.match(prompt,/已明确边界/)
      assert.match(prompt,/原始约定/)
      return {summary:'组合完成'}
    }
    if(prompt.includes('我的任务：步骤 limits'))return {summary:'已明确边界'}
    if(prompt.includes('我的任务：步骤 base'))return {summary:'原始约定'}
    if(prompt.includes('我的任务：步骤 test'))assert.match(prompt,/组合完成/)
    return model==='Alex'?'已完成':ok
  })
  const j=h.create()
  await h.finish(j)
  const node=ref=>j.steps.find(x=>x.ref===ref)
  assert.equal(node('base').calls,1)
  assert.equal(node('peer').calls,1)
  assert.deepEqual(node('limits').after,[node('base').id])
  assert.deepEqual(node('code').after,[node('limits').id])
  assert.deepEqual(node('test').after,[node('code').id])
  assert.equal(node('code').name,'Max')
  assert.equal(j.moves[0].request,'缺少边界')
})

test('自动重排拒绝重复代号且不污染原图',async t=>{
  const h=sample(t,({system,prompt})=>{
    if(system.includes('计划调整'))return {summary:'无效',plan:[assignment('code','Luna')]}
    if(prompt.includes('可派工成员'))return plan(assignment('code','Luna'))
    return {tool:'replan',reason:'需要帮助'}
  })
  const j=h.create()
  await h.wait(()=>assert.equal(j.status,'error'))
  assert.match(j.error,/重复/)
  assert.equal(j.steps.filter(x=>x.kind==='work').length,1)
  assert.ok(!j.moves)
})

test('人工改派保留草稿，原成员不能再获得晚到的授权',async t=>{
  const h=sample(t,({prompt,model})=>{
    if(prompt.includes('可派工成员'))return plan(assignment('doc','Luna'))
    if(model==='Luna')return prompt.includes('个人暂存文件 draft.md')?{tool:'web',query:'software'}:{tool:'stage',path:'draft.md',content:'未写入磁盘'}
    if(model==='Max'){
      assert.match(prompt,/个人暂存文件 draft.md/)
      assert.match(prompt,/接着写/)
    }
    return model==='Alex'?'完成':ok
  })
  const j=h.create()
  await h.wait(()=>assert.ok(h.ticket()))
  const {id}=h.ticket()
  h.act('control',{cmd:'transfer',job:j.id,step:j.steps[1].id,member:h.team.members[2].id,note:'接着写'})
  assert.throws(()=>h.act('tool.decide',{job:j.id,id,allow:true}),/失效/)
  await h.finish(j)
  assert.equal(h.office.db.drafts[0].author,'Max')
  assert.equal(h.office.db.content(h.office.db.drafts[0].id).content,'未写入磁盘')
})

test('本机命令需逐次批准，等待期间释放席位，拒绝回传不泄露输出，重复提交和跨队授权无效',async t=>{
  const marker='HOST_REPLY_410'
  const h=sample(t,({model,prompt})=>{
    if(model==='Luna')return ok
    if(prompt.includes('未分享结果')){
      assert.doesNotMatch(prompt,/HOST_REPLY_410/)
      return ok
    }
    return {tool:'shell',command:process.platform==='win32'?"Write-Output 'HOST_REPLY_410'":'echo HOST_REPLY_410'}
  })
  h.office.db.settings.concurrency=1
  const j=h.create({member:h.team.members[2].id})
  await h.wait(()=>assert.equal(h.ticket()?.phase,'execute'))
  const payload={job:j.id,id:h.ticket().id,allow:true}
  assert.throws(()=>h.act('tool.decide',{...payload,team:h.other.id}),/不属于/)
  const another=h.create({member:h.team.members[1].id})
  await h.finish(another)
  h.act('tool.decide',{...payload,spec:{command:'invalid'}})
  assert.throws(()=>h.act('tool.decide',payload),/失效/)
  await h.wait(()=>assert.equal(h.ticket()?.phase,'share'))
  assert.equal(h.ticket().output,marker)
  assert.equal(JSON.stringify(j).includes(marker),false)
  h.act('tool.decide',{job:j.id,id:h.ticket().id,allow:false})
  await h.finish(j)
  assert.ok(!h.ticket())
})

test('未勾选自动搜索时必须由用户决定，拒绝后无联网动作',async t=>{
  const h=sample(t,({prompt})=>prompt.includes('用户已拒绝')?ok:{tool:'web',query:'software'})
  const j=h.create({member:h.team.members[1].id})
  await h.wait(()=>assert.equal(h.ticket()?.spec.query,'software'))
  h.act('tool.decide',{job:j.id,id:h.ticket().id,allow:false})
  await h.finish(j)
  assert.equal(j.calls,2)
})
