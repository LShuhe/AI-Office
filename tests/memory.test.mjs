import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {Store} from '../server/store.mjs'
import {seedTestProjects} from './fixtures.mjs'
import {adjustmentContext,excerpt,handoffContext,history,previousContext,recentContext} from '../server/context.mjs'
import {editNote,findNotes,forgetJob,noteContext,rememberJob} from '../server/knowledge.mjs'

function database(t){
  const base=path.resolve(os.tmpdir())
  const root=fs.mkdtempSync(path.join(base,'ai-office-memory-'))
  let db=seedTestProjects(new Store(root))
  t.after(()=>{
    db.close()
    assert.equal(path.dirname(root),base)
    assert.match(path.basename(root),/^ai-office-memory-[a-z0-9]+$/i)
    fs.rmSync(root,{recursive:true,force:true,maxRetries:3})
  })
  return {
    get db(){return db},
    reload(){db.close();db=new Store(root)},
    edit(change){
      const team=db.teams[0]
      editNote(db,team,{action:'note.save',...change})
      db.save('teams',team)
    }
  }
}
function finished(team,id='job'){
  const check={kind:'test',path:'score.js',status:'pass',message:'不要保存原始记录'}
  return {id,team:team.id,revision:0,status:'done',prompt:'完善计分模块 '+id,result:'结论是每次计分后检查上限。',
    steps:[{id:'work',status:'done',kind:'work',checks:[check],attempts:[{checks:[{...check,status:'fail'}]}]}]}
}

test('十二段长交接保留每位成员、文件清单、补充要求和末次验证，不修改原始内容',()=>{
  const parents=Array.from({length:12},(_,i)=>({
    id:'s'+i,ref:'ref-'+i,name:'成员'+i,status:'done',kind:'work',task:'跟进'.repeat(1500),
    notes:['注意'.repeat(1500),'最新要求'+i],deliverable:'交付说明'+i,handoff:'看这里'+i,
    output:'开场'+i+'。'+'背景。'.repeat(1000)+'约定版本'+i+'。'+'细节。'.repeat(1000)+'完成'+i,
    checks:[{kind:'test',path:'早期',message:'很长'.repeat(1000),status:'pass'},
      {kind:'test',path:'最后验证'+i,message:'提交',status:'pass'}]
  }))
  const drafts=parents.flatMap(s=>Array.from({length:6},(_,i)=>({
    id:s.id+'/'+i,step:s.id,job:'j',team:'a',status:'pending',author:s.name,path:s.id+'/file'+i+'.ts'
  })))
  const before=JSON.stringify(parents)
  const hand=handoffContext(parents,drafts)
  assert.ok(hand.length<=14000)
  const review={id:'r',kind:'review',status:'running'}
  const job={id:'j',team:'a',steps:[...parents,review]}
  const db={drafts:[...drafts,...[{status:'obsolete'},{job:'unrelated'},{team:'b'}].map(change=>({...drafts[0],path:'不可见.txt',...change}))],
    content:id=>({content:'原文'+id+'内容'.repeat(1000)})}
  const overview=previousContext({db},job,review)
  assert.ok(overview.length<23000)
  assert.ok(!overview.includes('不可见'))
  for(const output of [hand,overview]){
    assert.ok(output.isWellFormed())
    for(const [i,p] of parents.entries()){
      for(const part of [p.ref,p.handoff,p.deliverable,p.notes[1],'开场'+i,'约定版本'+i,'完成'+i,'最后验证'+i])
        assert.ok(output.includes(part),'缺少 '+part)
    }
    for(const d of drafts)assert.ok(output.includes(d.path),'缺少 '+d.path)
  }
  assert.equal(JSON.stringify(parents),before)
})

test('压缩保留旧工具身份和中间决定，最近一轮可完整读取，调整以最新指令为准',()=>{
  assert.equal(recentContext(['a','b']),'a\nb')
  assert.equal(adjustmentContext([]),'')
  const calls=Array.from({length:12},(_,i)=>'read file'+i+'.txt 结果\n'+'x'.repeat(9000))
  const recent=recentContext(calls)
  assert.ok(recent.length<=28500)
  assert.ok(recent.endsWith(calls.at(-1)))
  for(const item of calls)assert.ok(recent.includes(item.split('\n')[0]))
  const notes=['a'.repeat(3000),'b'.repeat(3000),'c'.repeat(3000),'改用小写'+('😎'.repeat(1450))]
  const text=adjustmentContext(notes)
  assert.ok(text.length<=6000&&text.endsWith(notes.at(-1))&&text.isWellFormed())
  const digest=excerpt('开头'+('🙂'.repeat(600))+'。决定保持排序。'+('🦋'.repeat(600))+'末尾',150)
  assert.ok(digest.length<=150&&digest.isWellFormed())
  assert.ok(digest.startsWith('开头')&&digest.endsWith('末尾')&&digest.includes('决定保持排序'))
})

test('成功经验自动提取并落库，按相关性引用，停用和删除能跨重启保留',t=>{
  const h=database(t)
  const first=h.db.teams[0]
  const job=h.db.add('jobs',finished(first))
  rememberJob(h.db,first,job)
  rememberJob(h.db,first,job)
  assert.equal(first.notes.length,1)
  const note=first.notes[0]
  assert.equal(note.source.job,job.id)
  assert.match(note.text,/曾失败并修复/)
  assert.match(note.text,/模型建议，待核实/)
  assert.doesNotMatch(note.text,/不要保存原始记录/)
  h.reload()
  const [team,other]=h.db.teams
  const query=()=>findNotes(team,team.members[1],'重写计分模块')
  assert.match(noteContext(query()),/自动经验/)
  assert.equal(findNotes(team,team.members[1],'布料颜色').length,0)
  assert.equal(findNotes(other,other.members[1],'计分').length,0)
  h.edit({id:note.id,disabled:true})
  assert.equal(query().length,0)
  assert.equal(history(h.db,team),'')
  h.edit({id:note.id,disabled:false})
  assert.equal(query().length,1)
  h.edit({action:'note.remove',id:note.id})
  h.reload()
  const source=h.db.jobs[0]
  source.revision++
  rememberJob(h.db,h.db.teams[0],source)
  assert.equal(h.db.teams[0].notes.length,0)
})

test('返工撤销派生记录，手动编辑受保护，自动记忆开关独立于手动笔记',t=>{
  const h=database(t)
  const team=h.db.teams[0]
  const j=h.db.add('jobs',finished(team))
  rememberJob(h.db,team,j)
  forgetJob(h.db,team,j)
  assert.equal(team.notes.length,0)
  j.revision++
  rememberJob(h.db,team,j)
  assert.equal(team.notes[0].source.revision,1)
  h.edit({job:j.id,title:'手动约定',text:'计分时复查'})
  assert.equal(team.notes.length,1)
  assert.ok(!team.notes[0].auto)
  forgetJob(h.db,team,j)
  rememberJob(h.db,team,j)
  h.edit({action:'note.settings',enabled:false})
  rememberJob(h.db,team,finished(team,'skip'))
  assert.equal(team.notes.length,1)
  assert.equal(findNotes(team,team.members[0],'计分')[0].title,'手动约定')
  h.edit({action:'note.settings',enabled:true})
  for(let i=0;i<52;i++)rememberJob(h.db,team,finished(team,'task'+i))
  assert.equal(team.notes.length,41)
  assert.equal(team.notes.filter(n=>!n.auto).length,1)
  assert.equal(team.notes[0].source.job,'task51')
  h.edit({action:'note.settings',enabled:false})
  assert.equal(findNotes(team,team.members[0],'计分').length,1)
  assert.throws(()=>h.edit({action:'note.settings',enabled:'yes'}))
})

test('自动经验排除其他团队、失败、待处理、个人笔记、被拒稿件和常见秘密',t=>{
  const {db}=database(t)
  const [team,other]=db.teams
  const done=finished(team)
  const data=[{team:other.id},{inspection:true},{status:'paused'},{warning:'有异议'},{error:'没有结果'},
    {steps:[{status:'done',checks:[{status:'fail'}]}]},{steps:[{status:'done',references:[{member:'私人笔记'}]}]},
    {prompt:'密码不应进入长期经验'},{result:'建议设置 API_KEY="1234567890abcde"'},{id:'declined'}]
  db.drafts.push({team:team.id,job:'declined',status:'rejected'})
  for(const patch of data)rememberJob(db,team,{...done,...patch})
  assert.equal(team.notes,undefined)
  db.jobs.push(finished(team,'old'),finished(team,'prior'),finished(team,'latest'),finished(other,'foreign'),
    {...done,result:'不能分享',steps:[{references:[{member:'私有'}]}]})
  assert.match(history(db,team),/prior/)
  assert.match(history(db,team),/latest/)
  assert.doesNotMatch(history(db,team),/old|foreign|不能分享/)
})
