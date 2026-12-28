import {check,clean,stamp,uid} from './store.mjs'
import {clean as projectPath,listFiles,prepareEdit} from './workspace.mjs'
import {upstream} from './plan.mjs'
import {handoffContext} from './context.mjs'
import {checkFiles} from './checks.mjs'
import {projectView,replaceOnce,searchProject} from './project-view.mjs'
import {asCheck,commandSpec,commandRow,describe,executeCommand} from './terminal.mjs'

const key=p=>process.platform==='win32'?p.toLowerCase():p
const matches=(x,p)=>key(x.path)===key(p)
const clip=(s,n=700)=>s.length<=n?s:s.slice(0,n)+'…'
const pending=(db,j)=>db.drafts.filter(d=>d.job===j.id&&d.status==='pending')
const summary=rows=>rows.map(r=>[r.status,r.kind,r.path,clip(r.message)].join(' · ')).join('\n')
export function checkSummary(s){return summary(s.checks??[])}
export function trace(ctx,kind,path,message,status='done'){
  const {step:s,signal,activity}=ctx
  signal.throwIfAborted()
  const row={time:stamp(),kind,path,status,message:clip(String(message),520)}
  s.trace=[...(s.trace??[]).slice(-39),row]
  const verb=({read:'读取',list:'浏览',stage:'暂存',verify:'验证',handoff:'接收',fix:'修复',submit:'提交',search:'查找',patch:'局部修改',exec:'终端'})[kind]||kind
  activity(verb+' '+(path||row.message))
}

// Each work item has its own SQLite overlay. It never becomes a host path.
// Only accepted upstream work from the same job is mounted into this view.
export class Desk {
  constructor(ctx){
    this.ctx=ctx
    const {engine,job,step:s,team}=ctx
    this.db=engine.db
    this.root=team.root
    this.id=s.id
    this.state=this.db.scratch(this.id)
    this.initial=new Map()
    this.cache=new Map()
    this.parents=upstream(job,s)
    const ids=new Set(this.parents.map(x=>x.id))
    // A sibling may have submitted a new revision before this step was
    // scheduled. Walk back to the latest version on *this* dependency path.
    const lineage=new Map(this.db.drafts.filter(d=>d.job===job.id).map(d=>[d.id,d]))
    this.inherited=[]
    for(let d of lineage.values()){
      if(d.status!=='pending')continue
      while(d&&!ids.has(d.step))d=d.basedOn&&lineage.get(d.basedOn)
      if(d)this.inherited.push(d)
    }
    this.locked=!!s.checks?.some(c=>c.status==='fail')
    this.assertCurrent()
  }
  assertCurrent(){
    this.ctx.signal.throwIfAborted()
    for(const d of this.inherited){
      const base=prepareEdit(this.root,d.path,'')
      check(base.baseHash===this.db.content(d.id).baseHash,'上游文件已被外部修改，请调整对应步骤重新生成。')
    }
    for(const f of this.state.files){
      check(prepareEdit(this.root,f.path,'').baseHash===f.baseHash,'暂存文件对应的原件已变化，请调整本步骤重新生成。')
    }
  }
  handoff(){
    this.ctx.step.received=this.parents.map(p=>({ref:p.ref,name:p.name,files:this.inherited.filter(d=>d.step===p.id).map(d=>d.path)}))
    if(this.parents.length)trace(this.ctx,'handoff','',this.parents.length+' 个上游步骤，'+this.inherited.length+' 个可读文件')
    return handoffContext(this.parents,this.inherited)
  }
  // Capture the revision observed by the model, not just the version at approval.
  snapshot(p,content){
    const edit=prepareEdit(this.root,p,content)
    const k=key(p)
    const previous=this.state.files.find(x=>matches(x,p))
    const parent=this.inherited.find(d=>matches(d,p))
    const saved=previous?.baseHash??this.initial.get(k)??(parent&&this.db.content(parent.id).baseHash)
    check(!saved||saved===edit.baseHash,'读取后文件发生变化，请调整此步骤并重新读取。')
    this.initial.set(k,edit.baseHash)
    return edit
  }
  read(path){
    const p=projectPath(path)
    const local=this.state.files.find(x=>matches(x,p))
    const parent=this.inherited.find(x=>matches(x,p))
    const base=this.snapshot(p,'')
    const content=local?.content??(parent?this.db.content(parent.id).content:base.before)
    check(content!==null,'找不到文件。')
    trace(this.ctx,'read',p,(local?'个人暂存区':parent?'来自 '+parent.author:'项目目录')+' · '+Buffer.byteLength(content)+' 字节')
    return content
  }
  overlays(){
    return [...this.inherited.map(d=>this.db.content(d.id)),...this.state.files]
  }
  async search(obj){
    const {files,omitted}=await projectView({root:this.root,overlays:this.overlays(),signal:this.ctx.signal})
    const result=searchProject(files,obj)
    trace(this.ctx,'search',obj.path||'.','查找 '+obj.query+' · '+files.length+' 份文本')
    return result+(omitted?'\n有 '+omitted+' 项超出快照范围。':'')
  }
  patch(obj){
    const path=projectPath(obj.path)
    const content=replaceOnce(this.read(path),obj)
    this.stage([{path,content}])
    trace(this.ctx,'patch',path,'替换一处匹配，尚未写入原件')
    return '已在暂存区修改 '+path
  }
  // A model may add a check but cannot erase an accepted one on a retry.
  require(specs=[]){
    check(Array.isArray(specs)&&specs.length<=3,'每步最多 3 项运行检查。')
    const required=new Map((this.state.commands||[]).map(c=>[JSON.stringify(c),c]))
    for(const raw of specs){
      const spec=commandSpec(raw)
      required.set(JSON.stringify(spec),spec)
    }
    check(required.size<=3,'每步最多 3 项运行检查，不能覆盖之前的检查。')
    if(required.size!==(this.state.commands||[]).length){
      this.state.commands=[...required.values()]
      this.db.save('scratch',this.state)
      this.checked=false
    }
  }
  async execute(spec,who='agent'){
    const {step:s,signal,engine}=this.ctx
    const row=commandRow(spec,who)
    s.runs=[...(s.runs||[]).slice(-9),row]
    trace(this.ctx,'exec',row.label+' · '+spec.entry,'在独立快照中运行','running')
    await executeCommand({row,spec,root:this.root,overlays:this.overlays(),signal,cache:this.cache,notify:()=>engine.notify()})
    signal.throwIfAborted()
    if(row.reuse)s.runs=s.runs.filter(r=>r!==row)
    trace(this.ctx,'exec',spec.entry,(row.reuse?'沿用本轮同版本结果 · ':'')+describe(row),row.status==='pass'?'done':'error')
    return row
  }
  async terminal(obj){
    const spec=commandSpec(obj)
    if(this.ctx.step.kind==='work')this.require([spec])
    return describe(await this.execute(spec))
  }
  list(path){
    const dir=projectPath(path,true)
    const prefix=dir==='.'?'':dir+'/'
    const items=new Map()
    let failure
    try{for(const entry of listFiles(this.root,dir))items.set(key(entry.path),entry)}
    catch(err){failure=err}
    for(const f of [...this.inherited,...this.state.files]){
      if(!key(f.path).startsWith(key(prefix)))continue
      const rel=f.path.slice(prefix.length)
      const p=prefix+rel.split('/')[0]
      items.set(key(p),{path:p,dir:rel.includes('/'),source:f.author||'个人暂存区'})
    }
    if(failure&&!items.size)throw failure
    trace(this.ctx,'list',dir,items.size+' 个条目')
    return JSON.stringify([...items.values()].slice(0,100))
  }
  stage(edits=[],tests=[]){
    this.ctx.signal.throwIfAborted()
    check(this.ctx.step.kind==='work','此环节不可暂存文件。')
    check(Array.isArray(edits)&&edits.length<=6,'单步可提议最多 6 个文件。')
    check(Array.isArray(tests)&&tests.length<=3,'单步最多 3 份测试。')
    const files=[...this.state.files]
    const seen=new Set()
    for(const change of edits){
      check(change&&typeof change.content==='string','文件草稿格式错误。')
      const path=projectPath(clean(change.path,400))
      check(!seen.has(key(path)),'同一文件出现多份草稿。')
      seen.add(key(path))
      const item=this.snapshot(path,change.content)
      const i=files.findIndex(x=>matches(x,path))
      files[i<0?files.length:i]=item
    }
    check(files.length<=6,'单步暂存区已达 6 个文件。')
    const combined=[...this.state.tests]
    for(const file of files){
      const from=this.inherited.find(d=>matches(d,file.path))
      if(!from)continue
      for(const original of this.db.content(from.id).tests??[]){
        if(!combined.some(t=>t.code===original.code&&matches(t,file.path)))combined.push({path:file.path,code:original.code})
      }
    }
    for(const test of tests){
      const path=projectPath(clean(test?.path,400))
      const file=files.find(x=>matches(x,path))
      check(file&&/\.[cm]?js$/i.test(file.path),'断言只能针对本步骤暂存的独立 JS 文件。')
      const code=clean(test.code,16384)
      check(Buffer.byteLength(code)<=16384,'单份测试最多 16 KiB。')
      if(!combined.some(t=>t.code===code&&matches(t,path)))combined.push({path:file.path,code})
    }
    check(combined.length<=3,'已达 3 份测试上限，不能移除之前的断言。')
    if(!edits.length&&!tests.length)return
    this.state={...this.state,id:this.id,files,tests:combined}
    this.db.save('scratch',this.state)
    const s=this.ctx.step
    s.staged=files.map(({path,summary,content})=>({path,summary,bytes:Buffer.byteLength(content)}))
    s.testCount=combined.length
    this.checked=false
    s.checks=[]
    for(const f of files)if(seen.has(key(f.path)))trace(this.ctx,'stage',f.path,f.summary)
  }
  overview(){
    return [
      ...this.state.files.map(f=>'个人暂存文件 '+f.path+'（可 read） · '+f.summary),
      ...this.state.tests.map(t=>'固定断言 '+t.path+'\n'+clip(t.code,800)),
      ...(this.state.commands||[]).map(c=>'交付前必须通过 '+clip(JSON.stringify(c),800)),
      ...(this.ctx.step.runs||[]).slice(-2).map(r=>'最近终端记录 '+clip(describe(r),1400)),
      checkSummary(this.ctx.step)
    ].filter(Boolean).join('\n')
  }
  async verify(){
    const {signal,step:s}=this.ctx
    const acceptance=this.ctx.job.mode==='direct'?this.ctx.job.acceptance:undefined
    const required=[...(this.state.commands||[])]
    if(acceptance&&!required.some(c=>JSON.stringify(c)===JSON.stringify(acceptance)))required.push(acceptance)
    check(this.state.files.length||required.length,'暂存区还没有文件，先 stage 再验证。')
    if(this.checked&&!required.length)return checkSummary(s)
    const files=this.state.files.map(({path,content})=>({path,content}))
    trace(this.ctx,'verify','',files.length+' 个文件，'+this.state.tests.length+' 份测试','running')
    const rows=files.length?await checkFiles({files,tests:this.state.tests,signal,onLine:line=>{
      if(!signal.aborted)this.ctx.activity('验证 · '+clip(String(line),120))
    }}):[]
    signal.throwIfAborted()
    check(Array.isArray(rows)&&files.every(f=>rows.some(r=>r.path===f.path)),'验证器没有返回完整记录。')
    if(!rows.some(r=>r.status==='fail')){
      s.proofs=[]
      for(const spec of required){
        const row=await this.execute(spec,spec===acceptance?'acceptance':'agent')
        rows.push(asCheck(row))
        if(row.status!=='pass')break
        s.proofs.push(row.fingerprint)
      }
    }
    s.checks=rows.map(r=>({...r,message:clip(String(r.message),1800)}))
    this.checked=true
    const failures=rows.filter(r=>r.status==='fail').length
    const skip=rows.filter(r=>r.status==='skip').length
    this.locked=failures>0
    trace(this.ctx,'verify','',rows.filter(r=>r.status==='pass').length+' 通过，'+failures+' 失败，'+skip+' 未覆盖',failures?'error':'done')
    return summary(s.checks)
  }
  async finish(edits,tests,commands){
    this.stage(edits,tests)
    this.require(commands)
    if(this.state.files.length||this.state.commands?.length||this.ctx.job.mode==='direct'&&this.ctx.job.acceptance)await this.verify()
    if(this.locked)return null
    this.assertCurrent()
    return this.state.files
  }
}

// A single final version may be submitted for each path. Independent siblings
// must reconcile collisions explicitly rather than silently choosing a writer.
export function publish(db,j,s,edits){
  const ancestors=new Set(upstream(j,s).map(x=>x.id))
  const rows=edits.map(edit=>{
    const source=pending(db,j).find(d=>matches(d,edit.path))
    if(source){
      check(ancestors.has(source.step),'与 '+source.author+' 同时改动了 '+edit.path+'。请调整分工或改用不同文件。')
      check(db.content(source.id).baseHash===edit.baseHash,'上游文件的原件已变化。')
    }
    const draft={id:uid(),team:j.team,job:j.id,step:s.id,author:s.name,path:edit.path,
      summary:edit.summary,status:'pending',time:stamp(),basedOn:source?.id,
      checks:(s.checks??[]).filter(c=>matches(c,edit.path))}
    return {draft,source,edit}
  })
  const superseded=[]
  db.transaction(()=>{
    for(const {draft,source,edit} of rows){
      if(source){
        const saved={...source,status:'superseded',supersededBy:draft.id}
        db.save('drafts',saved);superseded.push([source,saved])
      }
      const tests=db.scratch(s.id).tests.filter(t=>matches(t,draft.path))
      db.save('contents',{...edit,id:draft.id,tests})
      db.save('drafts',draft)
    }
    db.discard(s.id)
    db.save('jobs',{...j,steps:j.steps.map(x=>x===s?{...x,staged:[]}:x)})
  })
  for(const [d,saved] of superseded)Object.assign(d,saved)
  db.drafts.push(...rows.map(x=>x.draft))
}

export function withdraw(db,s){
  db.discard(s.id)
  for(const d of db.drafts)if(d.step===s.id&&d.status==='pending'){
    d.status='obsolete';db.save('drafts',d)
    const parent=d.basedOn&&db.drafts.find(p=>p.id===d.basedOn&&p.status==='superseded'&&p.supersededBy===d.id)
    if(parent){parent.status='pending';delete parent.supersededBy;db.save('drafts',parent)}
  }
}
