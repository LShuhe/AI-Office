import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {Store} from '../server/store.mjs'
import {Office} from '../server/api.mjs'

function example(t){
  const base=fs.realpathSync.native(os.tmpdir())
  const folder=fs.mkdtempSync(path.join(base,'office-history-'))
  function open(){return new Office(new Store(folder),()=>{},async()=>assert.fail('不应发起模型调用'))}
  let office=open()
  const act=(action,body={})=>office.action({action,team:office.db.teams[0]?.id,...body})
  for(const name of ['项目一','项目二'])act('team.create',{name})
  const [current,other]=office.db.teams
  const create=(id,status='done',team=current.id)=>office.db.add('jobs',{
    id,status,team,prompt:'写一份工作笔记',steps:[{id:'step-'+id}],updated:3
  })
  const add=(id,thread='',team=current.id)=>office.db.add('chats',{id,thread,team,pending:false})
  t.after(()=>{
    office.close()
    assert.equal(path.dirname(fs.realpathSync.native(folder)),base)
    assert.match(path.basename(folder),/^office-history-[a-z0-9]+$/i)
    fs.rmSync(folder,{recursive:true,force:true,maxRetries:3})
  })
  return {act,current,other,create,add,get office(){return office},
    reopen(){office.close();office=open();return office.db}}
}

test('任务标题与原始指令分开，拒绝跨项目和多行标题，重启后保留',t=>{
  const h=example(t)
  const j=h.create('x','running')
  const rename={title:'  笔记标题  ',job:j.id}
  assert.throws(()=>h.act('job.rename',{...rename,team:h.other.id}),/当前项目/)
  for(const title of ['',' ', 'x'.repeat(121),'aa\nbb'])assert.throws(()=>h.act('job.rename',{...rename,title}))
  h.act('job.rename',rename)
  assert.equal(j.title,'笔记标题')
  assert.equal(j.status,'running')
  assert.equal(j.prompt,'写一份工作笔记')
  assert.equal(h.reopen().jobs[0].title,'笔记标题')
})

test('任务删除需确认且不移除未结束、关联终端在运行或其他项目的任务',t=>{
  const h=example(t)
  for(const status of ['running','paused','queued','error']){
    h.create(status,status)
    assert.throws(()=>h.act('job.remove',{job:status,confirm:true}),/等待任务/)
  }
  h.create('x','cancelled')
  const req={job:'x',confirm:true}
  assert.throws(()=>h.act('job.remove',{job:'x'}),/确认/)
  assert.throws(()=>h.act('job.remove',{...req,team:h.other.id}),/当前项目/)
  h.office.engine.live.set('step-x',{job:'x',team:h.current.id,controller:new AbortController()})
  assert.throws(()=>h.act('job.remove',req),/等待任务/)
  h.office.engine.live.delete('step-x')
  const terminal={job:'x',team:h.current.id,status:'running'}
  h.office.terminals.history=[terminal]
  assert.throws(()=>h.act('job.remove',req),/终端/)
  terminal.status='done'
  h.office.replay=new AbortController()
  h.office.replayJob='x'
  assert.throws(()=>h.act('job.remove',req),/复测/)
  h.office.replayJob='other'
  h.act('job.remove',req)
  assert.equal(h.office.terminals.history.length,0)
  assert.equal(h.office.db.jobs.length,4)
})

test('删除同步移除草稿内容、暂存区和自动经验，保留手动笔记、其他任务与磁盘文件',t=>{
  const h=example(t)
  const {db}=h.office
  const j=h.create('old')
  h.create('keep')
  h.current.notes=[{id:'auto',auto:true,source:{job:j.id}},{id:'human',text:'保存的约定',source:{job:j.id}}]
  db.save('teams',h.current)
  db.add('drafts',{id:'draft',job:j.id,team:h.current.id,status:'pending'})
  db.save('contents',{id:'draft',content:'草稿'})
  db.save('scratch',{id:j.steps[0].id,files:[{path:'work.txt'}]})
  const file=path.join(h.current.root,'kept.txt')
  fs.writeFileSync(file,'已保存')
  h.act('job.remove',{job:j.id,confirm:true})
  const loaded=h.reopen()
  assert.deepEqual(loaded.jobs.map(j=>j.id),['keep'])
  assert.deepEqual(loaded.teams[0].notes,[{id:'human',text:'保存的约定'}])
  assert.equal(loaded.drafts.length,0)
  assert.throws(()=>loaded.content('draft'))
  assert.equal(loaded.scratch(j.steps[0].id).files.length,0)
  assert.equal(fs.readFileSync(file,'utf8'),'已保存')
})

test('删除单轮和清空会话限制在当前会话，保护新到消息及尚未结束的请求',t=>{
  const h=example(t)
  const thread=h.current.members[1].id
  h.add('public')
  h.add('foreign','',h.other.id)
  h.add('one',thread)
  const msg=h.add('two',thread)
  const target={thread,confirm:true,id:'one'}
  assert.throws(()=>h.act('chat.remove',{...target,id:'public'}))
  assert.throws(()=>h.act('chat.remove',{...target,id:'foreign',thread:''}))
  assert.throws(()=>h.act('chat.remove',{...target,confirm:false}))
  assert.throws(()=>h.act('chat.clear',{thread,last:'one',confirm:true}),/变化/)
  msg.pending=true
  assert.throws(()=>h.act('chat.remove',target),/等待/)
  assert.throws(()=>h.act('chat.clear',{thread,last:'two',confirm:true}),/等待/)
  msg.pending=false
  h.act('chat.remove',target)
  assert.deepEqual(h.office.db.chats.map(c=>c.id),['public','foreign','two'])
  h.act('chat.clear',{thread,last:'two',confirm:true})
  assert.deepEqual(h.reopen().chats.map(c=>c.id),['public','foreign'])
  h.act('chat.clear',{thread:'',last:'public',confirm:true})
  assert.deepEqual(h.reopen().chats.map(c=>c.id),['foreign'])
})

test('成员移除后仍能清理本项目的历史私聊，不能跨项目清空',t=>{
  const h=example(t)
  const thread=h.current.members[1].id
  h.add('public')
  h.add('old',thread)
  h.act('member.remove',{member:thread})
  const req={thread,last:'old',confirm:true}
  assert.throws(()=>h.act('chat.clear',{...req,team:h.other.id}),/当前项目/)
  h.act('chat.clear',req)
  assert.deepEqual(h.reopen().chats.map(c=>c.id),['public'])
})
