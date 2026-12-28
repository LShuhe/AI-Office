// Stress the real HTTP adapter on loopback. No remote model, stored login
// or real API secret is needed. Four independent teams run 12-step plans.
import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {start} from '../server/main.mjs'
import {seedTestProjects} from './fixtures.mjs'

test('四队接力 · 48 项工作与 60 次本机流式请求，无越队、无重复、遵守并发限制',async t=>{
  let busy=0,maxBusy=0,hits=0
  const running=new Set(),done=new Set(),errors=[]
  const root=path.resolve(os.tmpdir())
  const dir=fs.mkdtempSync(path.join(root,'ai-office-relay-'))
  const list=Array.from({length:12},(_,i)=>({
    id:'step'+i,member:i%2?'Luna':'Max',task:'负责第'+i+'项',
    after:i<2?[]:['step'+(i-(i%2)-2),'step'+(i-(i%2)-1)]
  }))
  const endpoint=createServer(async(req,res)=>{
    let actor
    try{
      busy++;hits++;maxBusy=Math.max(maxBusy,busy)
      assert.equal(req.url,'/v1/chat/completions')
      assert.equal(req.headers.authorization,undefined)
      let body=''
      req.setEncoding('utf8')
      for await(const chunk of req)body+=chunk
      const {messages,stream,model}=JSON.parse(body)
      assert.equal(model,'local-fixture')
      assert.equal(stream,true)
      const [context,task]=messages.map(m=>m.content)
      const marker=context.match(/RUN-[0-3]-SAMPLE/)[0]
      assert.equal(new Set(body.match(/RUN-[0-3]-SAMPLE/g)).size,1)
      const member=context.match(/身份为 (.+?)（/)[1]
      actor=marker+member
      assert.ok(!running.has(actor),'同一成员同时领了两份工作')
      running.add(actor)
      const index=Number(task.match(/我的任务：负责第(\d+)项/)?.[1])
      let answer
      if(task.includes('可派工成员'))answer=JSON.stringify({summary:'准备分工',plan:[...list].reverse()})
      else if(task.includes('待评审：')){
        assert.equal([...done].filter(key=>key.startsWith(marker)).length,12)
        answer=JSON.stringify({summary:'复核完毕'})
      }else if(task.includes('成员报告和候选文件'))answer=marker+' 已汇总'
      else{
        const step=list[index]
        assert.equal(step.member,member)
        assert.ok(!done.has(marker+step.id),'工作重复')
        for(const parent of step.after){
          assert.ok(done.has(marker+parent),'上游还未完成')
          assert.ok(task.includes(marker+parent+' 的交付'),'缺少上游报告')
        }
        answer=JSON.stringify({summary:marker+step.id+' 的交付'})
      }
      res.writeHead(200,{'Content-Type':'text/event-stream'})
      const part=content=>'data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\n'
      res.write(part(answer.slice(0,5)))
      await delay(5+(hits%3))
      res.write(part(answer.slice(5)))
      if(Number.isInteger(index))done.add(marker+list[index].id)
      res.end('data: '+JSON.stringify({usage:{prompt_tokens:10,completion_tokens:4}})+'\n\ndata: [DONE]\n\n')
    }catch(err){errors.push(err);res.end('data: {"error":"fixture failure"}\n\n')}
    finally{busy--;running.delete(actor)}
  })
  endpoint.listen(0,'127.0.0.1')
  await once(endpoint,'listening')
  const state=start({dir,port:0,probe:false})
  seedTestProjects(state.office.db)
  await once(state.server,'listening')
  t.after(()=>{
    state.close();endpoint.close();endpoint.closeAllConnections()
    assert.equal(path.dirname(dir),root)
    assert.match(path.basename(dir),/^ai-office-relay-[a-z0-9]+$/i)
    fs.rmSync(dir,{force:true,recursive:true,maxRetries:3})
  })
  const office=state.office
  office.action({action:'settings',...office.db.settings,baseUrl:'http://127.0.0.1:'+endpoint.address().port+'/v1',compatibleModel:'local-fixture',concurrency:4})
  for(let i=2;i<4;i++)office.action({action:'team.create',name:'临时团队'+i})
  const teams=office.db.teams
  for(const [i,team] of teams.entries()){
    office.action({action:'bind',team:team.id,provider:'compatible'})
    office.action({action:'memory',team:team.id,memory:'RUN-'+i+'-SAMPLE'})
  }
  for(const [i,team] of teams.entries())office.action({action:'job',team:team.id,extended:true,prompt:'开始 RUN-'+i+'-SAMPLE 的工作'})
  await t.waitFor(()=>assert.ok(!office.engine.live.size),{timeout:20000,interval:20})
  if(errors.length)throw errors[0]
  for(const [i,j] of office.db.jobs.entries()){
    assert.equal(j.status,'done',j.error);assert.equal(j.steps.length,15)
    assert.equal(j.result,'RUN-'+i+'-SAMPLE 已汇总')
    assert.deepEqual([j.calls,j.apiCalls,j.input,j.output],[15,15,150,60])
  }
  assert.equal(done.size,48)
  assert.equal(hits,60)
  assert.equal(maxBusy,4)
})
