import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {Store,archiveLegacyExamples} from '../server/store.mjs'
import {Office} from '../server/api.mjs'

function fixture(t){
  const base=fs.realpathSync.native(os.tmpdir())
  const folder=fs.mkdtempSync(path.join(base,'office-projects-'))
  const home=path.join(folder,'home')
  const open=()=>new Office(new Store(home),()=>{},async()=>assert.fail('没有模型调用'))
  let office=open()
  const act=(action,options={})=>office.action({action,...options})
  const create=options=>office.db.lookup('teams',act('team.create',options).id)
  t.after(()=>{
    office.close()
    assert.equal(path.dirname(fs.realpathSync.native(folder)),base)
    assert.match(path.basename(folder),/^office-projects-[a-z0-9]+$/i)
    fs.rmSync(folder,{recursive:true,force:true,maxRetries:3})
  })
  return {act,create,folder,home,get office(){return office},
    reopen(){office.close();office=open();return office.db}}
}

test('空工作台可新建、编辑、归档及恢复最后一个项目，删除后重启仍为空',t=>{
  const h=fixture(t)
  assert.deepEqual(h.office.state().teams,[])
  assert.equal(fs.existsSync(path.join(h.home,'projects')),false)
  const p=h.create({name:'第一份报告',kind:'writing'})
  assert.equal(p.members[0].role,'主编')
  const team=p.id
  h.act('team.edit',{team,name:'春季报告',description:'  更新封面  ',archived:true})
  assert.throws(()=>h.create({name:'春季报告'}),/名称已存在/)
  assert.throws(()=>h.act('team.remove',{team,confirm:'第一份报告'}),/确认删除/)
  assert.throws(()=>h.act('files',{team}),/恢复/)
  const archived=h.reopen().teams[0]
  assert.equal(archived.archived,true)
  assert.equal(archived.description,'更新封面')
  h.act('team.edit',{team,archived:false})
  assert.equal(archived.archived,false)
  h.act('team.remove',{team,confirm:'春季报告'})
  assert.deepEqual(h.reopen().teams,[])
  assert.ok(fs.existsSync(path.join(p.root,'README.md')))
})

test('示例需主动选择，复用配置只复制成员设置并生成新的成员标识',t=>{
  const h=fixture(t)
  const {id}=h.act('team.example')
  const p=h.office.db.lookup('teams',id)
  h.act('team.example')
  assert.equal(p.example,true)
  assert.equal(h.office.db.teams[1].name,'示例项目 2')
  h.act('memory',{team:id,memory:'一份笔记'})
  const q=h.create({name:'另一个项目',copy:id})
  assert.equal(q.example,false)
  assert.notEqual(q.root,p.root)
  assert.equal(q.memory,'')
  assert.equal(fs.existsSync(path.join(q.root,'requirements.md')),false)
  assert.equal(q.members.length,p.members.length)
  q.members.forEach((m,i)=>{
    assert.notEqual(m.id,p.members[i].id)
    assert.deepEqual({...m,id:p.members[i].id},p.members[i])
  })
})

test('删除项目仅清除本项目的工作台记录，保留指定目录、备份和其他项目',t=>{
  const h=fixture(t)
  const folder=path.join(h.folder,'work')
  fs.mkdirSync(folder)
  const original=path.join(folder,'source.txt')
  fs.writeFileSync(original,'保留原文件')
  const p=h.create({name:'外部项目',folder})
  const q=h.create({name:'另一个项目'})
  const db=h.office.db
  fs.mkdirSync(path.join(h.home,'backups'))
  const backup=path.join(h.home,'backups','test.txt')
  fs.writeFileSync(backup,'备份')
  for(const {id:team} of [p,q]){
    db.add('jobs',{id:team,team,status:'done',steps:[{id:team}]})
    db.add('chats',{id:team,team,thread:'',pending:false})
    db.add('drafts',{id:team,team,job:team,status:'pending'})
    db.save('contents',{id:team,content:team})
    db.save('scratch',{id:team,files:[{path:'demo'}]})
    h.office.terminals.history.push({id:team,team,status:'pass'})
  }
  h.act('team.edit',{team:p.id,archived:true})
  h.act('team.remove',{team:p.id,confirm:p.name})
  assert.deepEqual(h.office.terminals.history.map(x=>x.id),[q.id])
  const after=h.reopen()
  for(const kind of ['teams','jobs','drafts','contents','scratch','chats']){
    assert.equal(after.get.get(kind,p.id),undefined)
    assert.ok(after.get.get(kind,q.id))
  }
  assert.equal(fs.readFileSync(original,'utf8'),'保留原文件')
  assert.equal(fs.readFileSync(backup,'utf8'),'备份')
  assert.deepEqual(fs.readdirSync(folder),['source.txt'])
  assert.equal(h.create({name:p.name,folder}).root,p.root)
})

test('未结束的任务、终端、回复和交付复测阻止误删，其他项目仍可管理',t=>{
  const h=fixture(t)
  const {office}=h
  const {id:team,name:confirm}=h.create({name:'工作中'})
  const blocked=()=>{
    assert.throws(()=>h.act('team.remove',{team,confirm}),/暂停/)
    assert.throws(()=>h.act('team.edit',{team,archived:true}),/暂停/)
  }
  const job=office.db.add('jobs',{id:'one',team,status:'queued',steps:[]})
  blocked()
  job.status='running'
  blocked()
  job.status='done'
  const reply=office.db.add('chats',{id:'msg',team,pending:true})
  blocked()
  reply.pending=false
  office.terminals.history=[{team,status:'running'}]
  blocked()
  office.terminals.history=[]
  office.replayJob=job.id
  blocked()
  const second=h.create({name:'另一个项目'})
  h.act('team.remove',{team:second.id,confirm:second.name})
  office.replayJob=null
  h.act('team.remove',{team,confirm})
  assert.equal(office.db.teams.length,0)
})

test('旧版仅有巡检的出厂样例自动归档一次，有自定义内容的项目保持原样',t=>{
  const h=fixture(t)
  const db=h.office.db
  const legacy=h.create({name:'示例 A'})
  const changed=h.create({name:'示例 B'})
  const signatures=new Set()
  for(const p of [legacy,changed]){
    delete p.example
    p.kind='sample'
    db.save('teams',p)
    const readme='# '+p.name+'\n', requirements='添加任务\n'
    const original=[p.kind,p.name,p.members.map(m=>m.role),readme,requirements]
    signatures.add(createHash('sha256').update(JSON.stringify(original)).digest('hex'))
    fs.writeFileSync(path.join(p.root,'README.md'),readme)
    fs.writeFileSync(path.join(p.root,'requirements.md'),p===changed?'修改任务\n':requirements)
  }
  db.add('jobs',{id:'inspection',team:legacy.id,status:'done',inspection:true,steps:[]})
  archiveLegacyExamples(db,signatures)
  const reopened=h.reopen()
  assert.equal(reopened.teams[0].legacyExample,true)
  assert.equal(reopened.teams[0].archived,true)
  assert.equal(reopened.teams[1].archived,false)
  h.act('team.edit',{team:legacy.id,archived:false})
  archiveLegacyExamples(reopened,signatures)
  assert.equal(h.reopen().teams[0].archived,false)
})
