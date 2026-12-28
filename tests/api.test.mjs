import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {start} from '../server/main.mjs'
import {seedTestProjects} from './fixtures.mjs'

async function app(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ai-office-test-'))
  const svc=start({dir,port:0,probe:false,generate:async()=>({text:JSON.stringify({summary:'文件提议',edits:[{path:'README.md',content:'写入测试'}]})})})
  seedTestProjects(svc.office.db)
  await once(svc.server,'listening')
  const url='http://127.0.0.1:'+svc.server.address().port
  const post=(b,headers={})=>fetch(url+'/api/action',{method:'POST',headers:{'Content-Type':'application/json','X-AI-Office':'1',Origin:url,...headers},body:JSON.stringify(b)})
  const get=()=>fetch(url+'/api/state').then(r=>r.json())
  t.after(()=>{
    svc.close()
    assert.equal(path.dirname(dir),path.resolve(os.tmpdir()))
    assert.match(path.basename(dir),/^ai-office-test-[A-Za-z0-9]+$/)
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:3})
  })
  return {dir,post,get,svc,url}
}
test('只允许同源写入，服务拒绝共享数据库和将密钥返回页面',async t=>{
  const {post,get,dir,url}=await app(t)
  assert.throws(()=>start({dir,port:0,probe:false}),/已有服务/)
  const s=await get(),team=s.teams[0].id
  const memory={team,action:'memory',memory:'单独记录'}
  assert.equal((await post(memory,{Origin:'https://example.org'})).status,403)
  assert.equal((await post(memory,{'X-AI-Office':''})).status,403)
  assert.equal((await post(memory)).status,200)
  assert.equal((await get()).teams[1].memory,'')
  assert.equal((await fetch(url+'/.local/office.sqlite')).status,404)
  const settings={action:'settings',...s.settings,compatibleKey:'test-only-value',deepseekKey:'test-only-key'}
  assert.equal((await post(settings)).status,200)
  const updated=await get()
  assert.deepEqual(updated.keys,{compatible:true,deepseek:true})
  assert.doesNotMatch(JSON.stringify(updated),/test-only-/)
  assert.equal((await post({...s.settings,action:'settings',baseUrl:'https://another.example/v1'})).status,200)
  assert.equal((await get()).keys.compatible,false)
  assert.equal((await post({...settings,baseUrl:'http://another.example/v1'})).status,400)
  for(const file of fs.readdirSync(dir).filter(x=>x.includes('office.sqlite')))assert.equal(fs.readFileSync(path.join(dir,file)).includes('test-only-'),false)
})
test('团队使用独立成员与目录，预览内容匹配批准内容，备份和冲突检查有效',async t=>{
  const {post,get,dir}=await app(t)
  const [a,b]=(await get()).teams
  const team=a.id
  const create=await post({action:'team.create',name:'独立团队',kind:'custom',copy:team})
  assert.equal(create.status,200)
  const c=(await get()).teams[2]
  assert.notEqual(c.root,a.root)
  assert.notEqual(c.members[0].id,a.members[0].id)
  assert.equal((await post({action:'bind',team,provider:'codex'})).status,200)
  async function proposal(){
    const reply=await post({action:'job',team,member:a.members[1].id,prompt:'改写说明'})
    const {id}=await reply.json()
    return t.waitFor(async()=>{
      const data=await get()
      assert.equal(data.jobs.find(j=>j.id===id).status,'done')
      const d=data.drafts.find(d=>d.job===id)
      assert.ok(d)
      return d.id
    },{timeout:4000})
  }
  const file=path.join(a.root,'README.md')
  const before=fs.readFileSync(file,'utf8')
  const id=await proposal()
  assert.equal(fs.readFileSync(file,'utf8'),before)
  assert.equal((await post({action:'draft',id,team:b.id})).status,400)
  const preview=await (await post({action:'draft',id,team})).json()
  assert.equal(preview.before,before)
  assert.equal((await post({action:'approve',id,team,content:'另一个内容'})).status,200)
  assert.equal(fs.readFileSync(file,'utf8'),preview.content)
  const backups=path.join(dir,'backups')
  assert.equal(fs.readFileSync(path.join(backups,fs.readdirSync(backups)[0],'README.md'),'utf8'),before)
  assert.equal((await post({action:'approve',id,team})).status,400)
  const next=await proposal()
  fs.writeFileSync(file,'另一人修改的内容')
  assert.equal((await post({action:'approve',id:next,team})).status,400)
  assert.equal(fs.readFileSync(file,'utf8'),'另一人修改的内容')
  assert.equal((await post({action:'reject',id:next,team})).status,200)
})
