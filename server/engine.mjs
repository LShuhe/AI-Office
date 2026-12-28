import { randomUUID } from 'node:crypto';
import { check, clean, uid, stamp } from './store.mjs';
import { generate } from './providers.mjs';
import { runStep, context, localReport } from './harness.mjs';
import { affectedBy,readySteps,workSteps } from './plan.mjs';
import { transfer } from './coordination.mjs'
import { ToolRequests } from './permissions.mjs'
import { recordUsage } from './usage.mjs'
import { publish,withdraw } from './desk.mjs';
import { findNotes,rememberJob,forgetJob } from './knowledge.mjs';
import {commandSpec,describe} from './terminal.mjs'

const active=j=>['queued','running'].includes(j.status);
const limit=s=>String(s||'').slice(0,160);
const billable = p=>p==='deepseek'||p==='compatible';
function step(m, kind, task){
  return {id:uid(),member:m.id,name:m.name,provider:m.provider,kind,task,status:'queued',notes:[],output:'',activity:'等待分配'};
}
export class Engine {
  constructor(db,notify,generateFn=generate) {
    this.db=db;this.notify=notify;this.generate=generateFn;
    this.requests=new ToolRequests()
    this.live=new Map();this.keys=new Map();this.chatQueue=[];this.closing=false;
  }
  changed(j) {j.updated=stamp();this.db.save('jobs',j);this.notify();}
  record(j,s,text){
    if(j.events.at(-1)?.text!==text||j.events.at(-1)?.member!==s?.member){
      j.events.push({id:uid(),time:stamp(),member:s?.member||'',name:s?.name||'系统',text:limit(text)});
      if(j.events.length>150)j.events.shift();
    }
    if(s)s.activity=limit(text);
    this.changed(j);
  }
  newJob(t,body){
    const prompt=clean(body.prompt,10000);
    const target=body.member? t.members.find(m=>m.id===body.member):null;
    check(!body.member||target,'指定员工已变化。');
    const workers=t.members.slice(1).filter(m=>!m.review);
    const mode=target?'direct':workers.length?'auto':'direct';
    const first=target??t.members[0];
    if(mode==='auto'){
      check(new Set(t.members.map(m=>m.provider==='local')).size===1,'本地巡检和真实模型不能混合派工。请在模型与账号里为全队配置模型，或点名单人。');
    }
    const j={id:uid(),team:t.id,prompt,mode,status:'queued',created:stamp(),events:[],steps:[],result:'',error:'',revision:0,calls:0,apiCalls:0,input:0,output:0,inspection:first.provider==='local'};
    j.extended=body.extended===true&&!j.inspection;
    j.autoSearch=body.autoSearch===true&&!j.inspection
    if(body.acceptance!=null){
      check(j.extended,'交付验收需要使用已连接模型的长任务。')
      j.acceptance=commandSpec(body.acceptance)
    }
    if(j.extended){
      j.budget=body.budget??36;
      check(Number.isInteger(j.budget)&&j.budget>=4&&j.budget<=120,'长任务的请求预算范围为 4 到 120。');
    }
    j.steps.push(step(first,mode==='auto'?'plan':'work',prompt));
    this.db.add('jobs',j);this.record(j,null,'收到任务 · '+limit(prompt));this.pump();
    return j.id;
  }
  cancelStep(s){
    this.live.get(s.id)?.controller.abort()
    for(const row of s.runs||[])if(row.status==='running'){
      row.status='cancelled';row.ms=stamp()-row.start;row.output='本次运行中断，请恢复任务后重新验证。'
    }
  }
  invalidate(j,s,reason){
    this.cancelStep(s);
    withdraw(this.db,s);
    if(s.output){
      (s.past??=[]).push({output:s.output,reason,time:stamp(),checks:s.checks});s.rework=s.output;
    }
    Object.assign(s,{status:'queued',output:'',preview:'',activity:'等待重新执行',error:'',
      trace:[],staged:[],checks:[],runs:[],proofs:[],attempts:[],testCount:0,repairs:0,end:undefined,
      handoff:'',discussions:[],received:[]});
  }
  resetBranch(j,affected,reason,keepCommands=false){
    forgetJob(this.db,this.db.lookup('teams',j.team),j)
    for(const a of [...affected].reverse()){
      this.invalidate(j,a,reason)
      if(keepCommands&&a.kind==='work'&&a.savedCommands?.length){
        this.db.save('scratch',{id:a.id,files:[],tests:[],commands:a.savedCommands})
      }
    }
    j.revision++;j.warning='';j.error='';j.result='';
  }
  control(j,cmd,note,id,target){
    const t=this.db.lookup('teams',j.team);
    check(!t.archived,'请先恢复该团队。');
    if(['revise','resume','extend','transfer'].includes(cmd)){
      const members=j.mode==='direct'?t.members.filter(m=>m.id===j.steps[0].member):t.members;
      check(j.steps.every(s=>members.some(m=>m.id===s.member)),'团队成员已变化，请重新派工。');
      check(members.every(m=>(m.provider==='local')===j.inspection),'执行方式已改变。请切回原方式或创建新任务。');
    }
    if(cmd==='transfer'){
      const s=j.steps.find(x=>x.id===id)
      check(!j.inspection&&j.mode==='auto'&&active(j)&&s?.kind==='work'&&['running','queued'].includes(s.status),'只能改派团队中正在进行或排队的执行步骤。')
      const m=t.members.slice(1).find(x=>!x.review&&x.id===target&&x.id!==s.member)
      check(m,'请选择另一名执行成员。')
      const why=clean(note||'原任务和交付要求不变，保留已有暂存内容。',2200)
      this.cancelStep(s)
      transfer(j,s,m,why,'用户')
      this.record(j,s,'已改派 '+m.name+' 接手 '+s.ref)
    }else if(cmd==='revise'){
      const s=j.steps.find(x=>x.id===id);
      check(s && j.status!=='cancelled','找不到这个步骤。');
      note=clean(note,3000);
      check(s.kind!=='plan'||j.steps.length===1,'任务已经分派，请选中具体执行者进行调整。');
      const affected = affectedBy(j,s);
      check(!j.steps.some(x=>x.status==='error'&&!affected.includes(x)),'请先恢复任务或调整出错的步骤。');
      this.db.transaction(()=>{
        s.notes.push(note);
        this.resetBranch(j,affected,note);
        j.status='queued';j.reviewsUsed=0;j.retried=false;j.acceptanceRepairs=0;
        this.record(j,s,'收到调整 · '+note);
      });
    }else if(cmd==='pause'||cmd==='cancel'){
      check(active(j)||cmd==='cancel'&&['paused','error'].includes(j.status),'已结束的任务不可暂停。');
      j.status=cmd==='pause'?'paused':'cancelled';
      for(const s of j.steps){
        if(s.status==='running'){ this.cancelStep(s);s.status='queued';s.activity='中断，继续时重跑此步'; }
      }
      if(cmd==='cancel'){
        for(const x of [...j.steps].reverse()){withdraw(this.db,x);x.staged=[];}
      }
      this.record(j,null,cmd==='pause'?'已暂停，保留已完成步骤':'已取消');
    }else if(cmd==='resume'||cmd==='extend'){
      check(['error','paused'].includes(j.status),'当前任务无法继续。');
      if(cmd==='extend'){
        check(j.extended&&j.calls>=j.budget,'未达到本轮请求上限。');
        j.budget+=12;
      }
      j.status='queued';j.error='';
      for(const s of j.steps)if(s.status==='error'){s.status='queued';s.error='';}
      this.record(j,null,'继续未完成的步骤');
    }else throw Error('未知任务操作。');
    this.pump();
  }
  pump(){
    if(this.closing)return;
    // A parked approval keeps its member and cancellation signal, not a
    // request slot. Resume through the same limit as a newly scheduled turn.
    let available=this.db.settings.concurrency-[...this.live.values()].filter(l=>!l.parked).length
    for(const lease of this.live.values()){
      if(available<=0)return
      if(lease.resume){lease.resume();available--}
    }
    while(this.chatQueue.length&&available>0){
      this.runChat(this.chatQueue.shift());
      available--
    }
    const waiting=this.db.jobs.filter(active);
    const start=waiting.findIndex(j=>j.id===this.lastJob)+1;
    const ordered=waiting.slice(start).concat(waiting.slice(0,start));
    const eligible=ordered.map(job=>({job,ready:readySteps(job)}));
    for(let i=0;eligible.some(x=>x.ready.length>i);i++){
      for(const {job,ready} of eligible){
        const s=ready[i];
        if(!s||!active(job))continue;
        const team=this.db.lookup('teams',job.team);
        if(available<=0)return;
        if(this.live.has(s.id)||[...this.live.values()].some(l=>l.member===s.member))continue;
        const member=team.members.find(m=>m.id===s.member);
        if(!member){job.status='error';job.error='负责人已离开，无法恢复。';this.changed(job);continue;}
        this.lastJob=job.id;
        const controller=new AbortController();
        this.live.set(s.id,{controller,member:s.member,job:job.id,team:team.id});
        available--
        job.status='running'; Object.assign(s,{status:'running',started:stamp(),end:undefined,provider:member.provider,activity:'准备中',preview:'',error:''});
        const signal=controller.signal;
        const ctx={member,job,team,step:s,signal,engine:this,makeStep:step,workers:team.members.slice(1).filter(m=>!m.review),
          activity:txt=>{if(!signal.aborted)this.record(job,s,txt);}};
        this.record(job,s,({plan:'制定分工',work:'开始执行',review:'检查交付物',summary:'汇总结果'})[s.kind]);
        this.execute(ctx).finally(()=>{this.live.delete(s.id);queueMicrotask(()=>this.pump());});
      }
    }
  }
  // On a failing combined project keep the owner's own changes as editable
  // scratch. Only the dependent branch is reopened. No real file changes.
  returnForRepair(j,row){
    const revisions=j.acceptanceRepairs||0
    const drafts=this.db.drafts.filter(d=>d.job===j.id&&d.status==='pending')
    const target=drafts.find(d=>d.path===row.entry)??drafts.at(-1)
    const owner=j.steps.find(s=>s.id===target?.step)??j.steps.filter(s=>s.kind==='work').at(-1)
    check(j.extended&&revisions<2&&owner,'联合验收未通过，请查看验收记录并调整相关成员的任务。')
    // The owner's version may be behind a successor in the same branch.
    // Recover it before withdrawing the branch (including inherited tests).
    const lineage=new Map(this.db.drafts.filter(d=>d.job===j.id).map(d=>[d.id,d]))
    const edits=[]
    for(let d of drafts){
      while(d&&d.step!==owner.id)d=lineage.get(d.basedOn)
      if(d)edits.push(this.db.content(d.id))
    }
    const reason='联合验收没有通过，请参考输出修改并复测。\n'+describe(row).slice(0,2200)
    this.db.transaction(()=>{
      this.resetBranch(j,affectedBy(j,owner),reason,true)
      if(edits.length||owner.savedCommands?.length){
        const tests=edits.flatMap(e=>e.tests||[])
        const files=edits.map(({path,content,before,baseHash,summary})=>({path,content,before,baseHash,summary}))
        this.db.save('scratch',{id:owner.id,files,tests,commands:owner.savedCommands||[]})
        owner.staged=edits.map(e=>({path:e.path,summary:e.summary,bytes:Buffer.byteLength(e.content)}))
        owner.testCount=tests.length
      }
      owner.notes.push(reason)
      j.acceptanceRepairs=revisions+1
      this.record(j,owner,'联合验收未通过，交回 '+owner.name+' 修复 · '+(revisions+1)+' / 2')
    })
  }
  async execute(ctx){
    const {job:j,team:t,step:s,member:m,signal}=ctx;
    try {
      const res=await runStep(ctx);
      signal.throwIfAborted();
      if(res.rescheduled)return
      if(res.failedAcceptance){this.returnForRepair(j,res.failedAcceptance);return}
      check(res?.summary?.trim(),'模型没有返回可用结果。');
      if(s.kind==='plan'){
        const planned=workSteps(res.plan,t,step)
        j.steps.push(...planned);
        for(const w of t.members.slice(1).filter(x=>x.review))j.steps.push(step(w,'review','按目标、补充指令和验证结果逐项检查交付物。'));
        j.steps.push(step(t.members[0],'summary','整合结果，告知用户待确认的事项。'));
      }
      const edits=res.edits??[];
      if(j.inspection && (s.kind==='summary'||j.mode==='direct'))edits.push(localReport(ctx,res.summary));
      Object.assign(s,{status:'done',output:res.summary,end:stamp(),preview:'',rework:''});
      if(res.handoff)s.handoff=res.handoff
      if(s.kind==='review' && (res.revise?.ref||res.revise?.name)&&res.revise?.reason){
        const {ref,name,reason}=res.revise;
        const targets=j.steps.filter(x=>x.kind==='work'&&(ref?x.ref===ref:x.name===name));
        const fix=targets.length===1&&targets[0];
        const used=j.reviewsUsed??(j.retried?1:0);
        if(fix&&used<(j.extended?3:1)){
          const why='评审反馈：'+String(reason).slice(0,1600);
          this.db.transaction(()=>{
            j.retried=true;j.reviewsUsed=used+1;
            fix.notes.push(why);
            this.resetBranch(j,affectedBy(j,fix),why,true);
            this.record(j,null,'退回 '+fix.name+' 修改，完成后复核');
          });
          return;
        }
        j.warning=fix?'评审仍有意见，请人工检查。':'评审提出了修改意见，无法确定唯一负责人，请人工检查。';
      }
      if(j.steps.every(x=>x.status==='done')){
        j.status='done';j.result=s.output;
      }
      if(s.kind==='work'){
        s.savedCommands=this.db.scratch(s.id).commands||[]
        if(!edits.length)this.db.discard(s.id)
      }
      if(edits.length)publish(this.db,j,s,edits);
      s.staged=[];
      if(j.status==='done')rememberJob(this.db,t,j)
      this.record(j,s,'提交了'+({plan:'分工',work:'工作结果',review:'评审意见',summary:'团队总结'})[s.kind]);
      if(j.status==='done')this.record(j,null,'本轮结束，结果已保存');
    }catch(e){
      if(signal.aborted)return;
      const msg=String(e.message||e).slice(0,800);
      j.error=msg;j.status='error';j.result='';s.status='error';s.error=msg;s.output='';s.end=stamp();
      for(const x of j.steps)if(x.status==='running'){this.cancelStep(x);x.status='queued';x.activity='同批任务暂停';}
      this.record(j,s,'执行中断 · '+msg);
    }
  }
  async turn(ctx,system,prompt){
    const {team,member:m,job:j,step:s,signal,activity}=ctx;signal.throwIfAborted();
    const settings=this.db.settings;
    const provider=m.provider;
    check(provider!=='local','本地巡检不能生成聊天回复。请先为这名成员连接模型。');
    const apiKey=this.keys.get(provider);
    if(provider==='deepseek')check(apiKey,'请先在「模型与账号」中为本次服务填写 DeepSeek API Key。');
    const model=m.model||(provider==='compatible'?settings.compatibleModel:'');
    if(provider==='compatible')check(model,'请填写兼容接口模型名。');
    if(j){
      if(j.extended)check(j.calls<j.budget,'本轮模型请求预算已用完。已保留进度，可追加 12 次请求后继续。');
      if(billable(provider)){
        check(j.apiCalls<settings.apiLimit,'已达任务的接口请求次数上限，可在模型与账号中调整后重试。');
        j.apiCalls++;
      }
      j.calls++;s.calls=(s.calls||0)+1;s.preview='';this.changed(j);
    }
    const timeout=AbortSignal.timeout(settings.timeout*1000);
    let last=0;
    try {
      const out=await this.generate({provider,model,apiKey,baseUrl:provider==='compatible'?settings.baseUrl:undefined,
        system,prompt,cwd:team.root,signal:AbortSignal.any([signal,timeout]),onActivity:activity,
        onDelta:part=>{if(signal.aborted||!s||ctx.guest)return;
          s.preview=((s.preview??'')+part).slice(-2300);
          if(stamp()-last>240){this.notify();last=stamp();}
        }});
      signal.throwIfAborted();
      if(timeout.aborted)throw Error('执行超时。');
      if(typeof out.text==='string')recordUsage(ctx,model,system,prompt,out)
      return clean(out.text,300000);
    }catch(e){
      if(timeout.aborted)throw Error('请求超时，已停止本次执行，未切换其他计费方式。');
      throw e;
    }
  }
  chat(t,b){
    const target=b.member||t.members[0].id;
    const m=t.members.find(a=>a.id===target);
    check(m,'找不到成员。');
    check(m.provider!=='local','本地巡检只检查项目。请先在「模型与账号」连接可对话的模型。');
    const thread=b.member?m.id:'';
    const history=this.db.chats.filter(c=>c.team===t.id&&c.thread===thread);
    check(!history.some(c=>c.pending),'这条对话仍在回复，请稍等。');
    const c={id:randomUUID(),team:t.id,thread,member:m.id,memberName:m.name,prompt:clean(b.prompt,6000),created:stamp(),pending:true,waiting:true,output:'',provider:m.provider};
    this.db.add('chats',c);
    this.chatQueue.push({c,m,t,history,target});
    this.pump();this.notify();
    return c.id;
  }
  runChat({c,m,t,history,target}){
    const own=this.db.jobs.filter(j=>j.team===t.id).slice(-3).flatMap(j=>j.steps.filter(s=>s.member===target)
      .map(s=>({task:s.task,status:s.status,activity:s.activity,report:s.output.slice(0,480)})));
    const brief=JSON.stringify({进度:own,对话:history.slice(-6).map(c=>[c.prompt.slice(0,800),c.output.slice(0,1000)]),用户:c.prompt});
    const controller=new AbortController();
    this.live.set(c.id,{controller,team:t.id,member:'chat:'+target,chat:true});
    c.waiting=false;this.notify();
    this.turn({member:m,team:t,chat:c,signal:controller.signal,activity:()=>{}},
      context(t,m,findNotes(t,m,c.prompt))+'\n这是单独讨论。你只回复消息，不操作工具、不派工、不改变原任务。',brief)
      .then(text=>{c.output=text;},err=>{c.error=String(err.message||err).slice(0,450);})
      .finally(()=>{this.live.delete(c.id);if(this.closing)return;c.pending=false;this.db.save('chats',c);this.notify();this.pump();});
  }
  close(){
    this.closing=true;
    this.chatQueue.length=0;
    for(const x of this.live.values())x.controller.abort();
    this.keys.clear();
  }
}
