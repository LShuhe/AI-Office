import path from 'node:path'
import {check, clean, uid, colors, engines, teamFor, stamp} from './store.mjs'
import {applyEdit, listFiles, prepareEdit} from './workspace.mjs'
import {endpoint} from './providers/http.mjs'
import {checkFiles} from './checks.mjs'
import {detectProviders} from './providers.mjs'
import {Engine} from './engine.mjs'
import {editNote,forgetJob} from './knowledge.mjs'
import {ManualTerminals,commandRow,deliverySpecs,executeCommand} from './terminal.mjs'
import {projectView} from './project-view.mjs'
import {historyAction} from './history.mjs'

function int(value,min,max) {
  check(Number.isInteger(value)&&value>=min&&value<=max,'数值范围应在 '+min+' 到 '+max+' 之间。')
  return value
}
function config(b) {
  check(engines.includes(b.provider),'请选择受支持的模型来源。')
  return {provider:b.provider,model:b.provider==='local'?'':clean(b.model,128,false)}
}
const open=j=>['running','queued'].includes(j.status)
export class Office {
  constructor(db,notify,generate) {
    this.db=db
    this.notify=notify
    this.engine=new Engine(db,notify,generate)
    this.terminals=new ManualTerminals(db,notify)
    this.probes={}
  }
  state() {
    const {teams,jobs,chats,drafts,settings}=this.db
    return {teams,jobs,chats,drafts,settings,probes:this.probes,permissions:this.engine.requests.list(),terminals:this.terminals.history,browser:this.terminals.browser,keys:{deepseek:this.engine.keys.has('deepseek'),compatible:this.engine.keys.has('compatible')}}
  }
  async probe(){
    this.probes=await detectProviders()
    this.notify()
    return {}
  }
  // Inform the reviewer if a previously verified dependency was rejected
  // or edited after testing. Only pre-existing server-side commands run.
  async evidence(team,b){
    const j=this.db.lookup('jobs',b.job)
    check(j.team===team.id&&j.status==='done','请先完成当前团队的任务。')
    const specs=deliverySpecs(j)
    const proofs=j.steps.at(-1).proofs
    if(!specs.length||!proofs?.length)return {}
    const replay=b.replay===true
    if(replay)check(!this.replay,'另一项复测正在运行。')
    const ctl=new AbortController()
    if(replay){
      this.replay=ctl
      this.replayJob=j.id
    }
    const revision=j.revision
    const selected=()=>this.db.drafts.filter(d=>d.team===team.id&&d.job===j.id&&d.status==='pending').map(d=>d.id)
    const pending=selected()
    const guard=()=>{
      ctl.signal.throwIfAborted()
      check(j.status==='done'&&j.revision===revision&&pending.join(',')===selected().join(','),'任务或审批已变化，请刷新。')
    }
    try{
      const overlays=pending.map(id=>this.db.content(id))
      const results=[]
      const view=await projectView({root:team.root,overlays,signal:ctl.signal})
      guard()
      const matches=proofs.length===specs.length&&proofs.every(hash=>hash===view.fingerprint)
      if(replay){
        for(const spec of specs){
          const row=commandRow(spec,'manual')
          await executeCommand({row,spec,root:team.root,overlays,signal:ctl.signal,notify:()=>{}})
          guard()
          results.push(row)
          if(row.status!=='pass')break
        }
        const latest=await projectView({root:team.root,overlays,signal:ctl.signal})
        guard()
        check(latest.fingerprint===view.fingerprint,'复测期间项目发生变化，请重新检查。')
      }
      return {matches,results,count:specs.length,omitted:view.omitted}
    }finally{
      if(this.replay===ctl){this.replay=null;this.replayJob=null}
    }
  }
  // Manual tests never invoke a provider or write a project. For an on-disk
  // file, only the exact version the user inspected may be passed to QuickJS.
  async verifyFile(team,b){
    check(!this.checking,'正在执行一次手动验证，请等待完成。')
    let file
    if(b.id){
      const d=this.db.lookup('drafts',b.id)
      check(d.team===team.id,'文件不属于当前团队。')
      file={path:d.path,content:this.db.content(d.id).content}
    }else{
      const item=prepareEdit(team.root,clean(b.path,512),'')
      check(item.before!==null&&item.baseHash===b.revision,'原文件已变化，请刷新并检查最新版本。')
      file={path:item.path,content:item.before}
    }
    check(/\.(?:[cm]?[jt]s|[tj]sx|json)$/i.test(file.path),'此类型不支持本地验证。')
    const code=clean(b.code,16384,false)
    if(code)check(/\.[cm]?js$/i.test(file.path)&&Buffer.byteLength(code)<=16384,'仅支持独立 JS 文件和不超过 16 KiB 的断言。')
    this.checking=new AbortController()
    try{
      return {results:await checkFiles({files:[file],tests:code?[{path:file.path,code}]:[],signal:this.checking.signal})}
    }finally{this.checking=null}
  }
  action(b){
    check(b && typeof b.action==='string','缺少操作类型。')
    const {db,engine:e}=this
    const done=(extra={})=>{this.notify();return extra}
    if(b.action==='probe')return this.probe()
    if(b.action==='settings'){
      const s={id:'main',concurrency:int(b.concurrency,1,8),timeout:int(b.timeout,15,1200),apiLimit:int(b.apiLimit,1,100),
        baseUrl:clean(b.baseUrl,1024),compatibleModel:clean(b.compatibleModel,128,false)}
      endpoint('compatible',s.baseUrl)
      const update=new Map(e.keys)
      const redirect=s.baseUrl!==db.settings.baseUrl
      if(redirect)update.delete('compatible')
      for(const p of ['deepseek','compatible']){
        const value=b[p+'Key']
        if(value===undefined)continue
        check(typeof value==='string'&&!/[\r\n]/.test(value),'请检查密钥格式。')
        const key=clean(value,4096,false)
        if(key)update.set(p,key)
        else update.delete(p)
      }
      if(redirect||s.compatibleModel!==db.settings.compatibleModel)check(!db.jobs.some(open)&&e.live.size===0,'请等任务和对话结束后再切换接口。')
      db.settings=db.save('settings',s)
      e.keys=update;e.pump()
      return done()
    }
    if(b.action==='team.create'||b.action==='team.example'){
      const example=b.action==='team.example'
      let name=example?'示例项目':clean(b.name,40)
      if(example)for(let i=2;db.teams.some(t=>t.name===name);i++)name='示例项目 '+i
      check(!db.teams.some(t=>t.name===name),'项目名称已存在，请检查当前项目和归档。')
      const source=!example&&b.copy?db.lookup('teams',b.copy):null
      const description=example?'体验项目协作与本地巡检':clean(b.description,400,false)
      const t=teamFor(db.dir,name,example?'custom':b.kind,example?'':clean(b.folder,1024,false),db.teams,source,example)
      t.description=description
      db.add('teams',t)
      return done({id:t.id})
    }
    const t=db.lookup('teams',b.team)
    const live=db.jobs.some(j=>j.team===t.id&&(open(j)||j.id===this.replayJob))||
      [...e.live.values()].some(x=>x.team===t.id)||db.chats.some(c=>c.team===t.id&&c.pending)||
      this.terminals.history.some(r=>r.team===t.id&&r.status==='running')
    const save=()=>{db.save('teams',t);return done({id:t.id})}
    if(b.action==='team.remove'){
      check(!live,'请先暂停任务，等待会话、终端和复测结束后再删除项目。')
      check(b.confirm===t.name,'请准确输入项目名称以确认删除。')
      db.removeProject(t)
      this.terminals.history=this.terminals.history.filter(row=>row.team!==t.id)
      return done({id:t.id})
    }
    if(b.action==='team.edit'){
      const name=clean(b.name??t.name,40)
      check(!db.teams.some(x=>x!==t&&x.name===name),'项目名称已存在，请检查当前项目和归档。')
      check(b.archived===undefined||typeof b.archived==='boolean','请选择正确的归档状态。')
      if(b.archived)check(!live,'请先暂停任务，等待会话、终端和复测结束后再归档。')
      const description=clean(b.description??t.description,400,false)
      Object.assign(t,{name,description,archived:b.archived??t.archived})
      return save()
    }
    check(!t.archived,'请先恢复该项目。')
    if(['job.rename','job.remove','chat.remove','chat.clear'].includes(b.action))return done(historyAction(this,t,b))
    if(b.action==='terminal.start')return done(this.terminals.start(t,b))
    if(b.action==='terminal.stop'){this.terminals.cancel(t,b.id);return done()}
    if(b.action==='evidence')return this.evidence(t,b)
    if(['bind','member.save','member.remove'].includes(b.action)){
      check(!live,'请先暂停当前团队的任务，等待对话结束后再调整成员。')
      if(b.action==='bind'){
        const settings=config(b)
        for(const m of t.members)Object.assign(m,settings)
        return save()
      }
      const pos=t.members.findIndex(m=>m.id===b.member)
      check(!b.member||pos>=0,'成员已变化，请重新选择。')
      const list=[...t.members]
      if(b.action==='member.remove'){
        check(pos>0,'项目负责人不能移除。')
        check(!db.jobs.some(j=>j.team===t.id&&['paused','error'].includes(j.status)&&j.steps.some(s=>s.member===b.member)),'成员仍有待恢复的任务，请先结束任务。')
        list.splice(pos,1)
      }else{
        const name=clean(b.name,24)
        check(!list.some((m,i)=>i!==pos&&m.name===name),'同一团队成员不能重名。')
        check(pos>=0||list.length<8,'办公室最多可容纳 8 名成员。')
        const member={id:b.member||uid(),name,role:clean(b.role,40),instructions:clean(b.instructions,3000,false),
          color:colors.includes(b.color)?b.color:(list[pos]?.color||colors[list.length]),review:pos!==0&&!!b.review,...config(b)}
        list[pos<0?list.length:pos]=member
      }
      check(list.filter(x=>x.review).length<=1,'团队只能有一名专职评审。')
      check(list.length===1||list.slice(1).some(x=>!x.review),'请保留至少一位执行成员。')
      t.members=list;return save()
    }
    if(b.action==='memory'){
      t.memory=clean(b.memory,4000,false)
      return save()
    }
    if(b.action==='note.save'||b.action==='note.remove'||b.action==='note.settings'){
      editNote(db,t,b)
      return save()
    }
    if(b.action==='job')return {id:e.newJob(t,b)}
    if(b.action==='tool.decide'){e.requests.answer(t,b);return done()}
    if(b.action==='chat')return {id:e.chat(t,b)}
    if(b.action==='control'){
      const j=db.lookup('jobs',b.job)
      check(j.team===t.id,'任务不属于当前团队。')
      e.control(j,b.cmd,b.note,b.step,b.member);return {}
    }
    if(b.action==='files')return {entries:listFiles(t.root,clean(b.path,512,false)||'.')}
    if(b.action==='read'){
      const item=prepareEdit(t.root,clean(b.path,512),'')
      check(item.before!==null,'没有找到文件，请刷新目录。')
      return {content:item.before,revision:item.baseHash}
    }
    if(b.action==='verifyFile')return this.verifyFile(t,b)
    if(b.action==='scratch'){
      const job=db.lookup('jobs',b.job)
      check(job.team===t.id,'任务不属于当前团队。')
      const step=job.steps.find(x=>x.id===b.step)
      check(step&&step.status!=='done'&&job.status!=='cancelled','暂存区已关闭，请查看文件草稿。')
      const data=db.scratch(step.id)
      const file=data.files.find(f=>f.path===b.path)
      check(file,'这个文件已不在当前暂存区。')
      return {content:file.content,tests:data.tests.filter(x=>x.path===file.path)}
    }
    if(['draft','approve','reject'].includes(b.action)){
      const d=db.lookup('drafts',b.id)
      check(d.team===t.id,'文件不属于当前团队。')
      const edit=db.content(d.id)
      if(b.action==='draft'){
        const preview={before:edit.before,content:edit.content,checks:d.checks??[],tests:edit.tests||[]}
        if(d.status==='pending'){
          try{
            const now=prepareEdit(t.root,d.path,edit.content)
            if(now.baseHash!==edit.baseHash||now.before!==edit.before)Object.assign(preview,{conflict:true,current:now.before,
              conflictReason:'生成草稿后项目中的原件发生了变化。请检查当前文件，调整任务后重新生成。'})
          }catch(err){Object.assign(preview,{conflict:true,conflictReason:err.message})}
        }
        return preview
      }
      check(d.status==='pending','草稿状态已变化。')
      check(db.lookup('jobs',d.job).status==='done','请等本轮任务完成后再处理文件。')
      if(b.action==='approve'){
        check(!d.checks?.some(r=>r.status==='fail'),'验证失败的文件不能写入。')
        applyEdit(t.root,edit,path.join(db.dir,'backups',uid()))
      }
      d.status=b.action==='approve'?'approved':'rejected';d.resolved=stamp()
      db.save('drafts',d)
      if(d.status==='rejected')forgetJob(db,t,db.lookup('jobs',d.job))
      return done()
    }
    throw Error('未知操作。')
  }
  close(){this.checking?.abort();this.replay?.abort();this.terminals.close();this.engine.close();this.db.close()}
}
