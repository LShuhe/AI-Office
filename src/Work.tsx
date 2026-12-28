import {useEffect,useState} from 'react'
import {ArrowLeft, ChevronRight, ClipboardList, ClipboardCheck, FileText, Folder, Pause, Play, RefreshCw, Square, ArrowUp, MessageCircle, History, TriangleAlert, Search, FolderInput, X} from 'lucide-react'
import type {Team,Job,Draft,Run,Step,CheckRow,Permission} from './types'
import {Collaboration,UsageDetails,Handoff,Transfer} from './Collaboration'
import {TaskFilters,TaskTools} from './HistoryControls'
import {FlaskConical} from 'lucide-react'
import {active,clock,dateLabel,stage,providers} from './types'
import {Badge, CopyText, Rich, Icon} from './ui'
import {Changes,FullText,type Proposal} from './Changes'
import {CheckList, Operations, JobMap, ScratchFiles, impact,parents} from './Progress'
import {SaveResult} from './Notes'
import {AcceptanceReport,RunHistory} from './Terminal'
import {type ConsoleRun} from './types'

type Preview=(kind:'draft'|'file',id:string)=>void
type Entries={dir:boolean;path:string;size:number}[]

export function PreviewPane({draft:d,file,run,canWrite,close}:{draft?:Draft;file:string;run:Run;canWrite:boolean;close:()=>void}){
  const [value,set]=useState<Proposal>()
  const [busy,lock]=useState(false)
  const [failed,fail]=useState(false)
  const [revision,refresh]=useState(0)
  const [code,setCode]=useState('')
  const [results,setResults]=useState<CheckRow[]>([])
  const [checking,setChecking]=useState(false)
  const [proof,showProof]=useState<{count:number;matches:boolean;omitted:number;results:ConsoleRun[]}>()
  const [comparing,compare]=useState(false)
  const [replaying,replay]=useState(false)
  const path=d?.path||file
  const js=/\.[cm]?js$/i.test(path)
  const supported=/\.(?:[cm]?[jt]s|[tj]sx|json)$/i.test(path)
  async function validate(){
    setChecking(true)
    try{
      const data=await run('verifyFile',{path,id:d?.id,revision:value?.revision,code})
      setResults(data.results)
    }catch{}finally{setChecking(false)}
  }
  const retry=()=>refresh(n=>n+1)
  useEffect(()=>{
    showProof(undefined);compare(false)
    if(!d||!canWrite||d.status!=='pending')return
    let current=true
    compare(true)
    run('evidence',{job:d.job}).then(data=>{if(current&&data.count)showProof(data)})
      .catch(()=>{}).finally(()=>{if(current)compare(false)})
    return ()=>{current=false}
  },[d?.id,d?.job,d?.status,canWrite,run,revision])
  async function retest(){
    if(!d||replaying)return
    replay(true)
    try{showProof(await run('evidence',{job:d.job,replay:true}))}
    catch{retry()}
    finally{replay(false)}
  }
  useEffect(()=>{
    let alive=true
    set(undefined);fail(false);setResults([])
    const get=d?run('draft',{id:d.id}):run('read',{path:file})
    get.then(result=>{
      if(!alive)return
      if(typeof result?.content!=='string'||(d&&result.before!==null&&typeof result.before!=='string'))fail(true)
      else set(d?result:{before:null,content:result.content,revision:result.revision})
    }).catch(()=>{if(alive)fail(true)})
    return ()=>{alive=false}
  },[run,file,d?.id,d?.status,canWrite,revision])
  function decide(action:'approve'|'reject'){
    if(!d||busy)return
    lock(true)
    run(action,{id:d.id}).then(close).catch(()=>{lock(false);retry()})
  }
  const failures=[...results.filter(r=>r.status==='fail'),...(proof?.results||[]).filter(r=>r.status==='fail').map(r=>({
    status:'fail' as const,kind:'交付复测',path:r.entry,message:r.output.slice(-450),ms:r.ms
  }))]
  return <div className="stack reviewPane">
    <div>
      <div className="row">
        <strong className="grow path">{d?.path||file}</strong>
        {d&&<Badge status={d.status}/>}
        {!d&&value&&<CopyText text={value.content}/>}
        <Icon label="刷新文件状态" disabled={busy||checking||replaying||comparing} onClick={retry}><RefreshCw/></Icon>
      </div>
      {d&&<div className="hint path">{d.author} · {d.summary} · {dateLabel(d.time)}</div>}
    </div>
    {proof?.count&&<section className="deliveryProof stack">
      <div className="row">
        <span className={'grow '+(!proof.matches?'danger':'')}>{proof.matches?'当前合并版本与验收时一致':'项目或草稿组合已变化，原验收结果仅供参考'}
          <small>复测 {proof.count} 项，包含全部待批文件和磁盘上已保存的版本。{proof.omitted?'快照未装入 '+proof.omitted+' 项。':''}</small></span>
        <button className="btn small" disabled={replaying||busy||checking} onClick={retest}><FlaskConical size={14}/>{replaying?'复测中…':'复测交付'}</button>
      </div>
      <RunHistory rows={proof.results} title="本次复测" expanded/>
    </section>}
    {value&&supported&&<details className="manualCheck">
      <summary><FlaskConical size={14}/> 手动验证{js?'与断言':''}</summary>
      <div className="stack">
        <small>{js?'可添加同步断言。执行时只运行这份独立 JS 文件与断言，不支持导入或异步操作。留空仅检查语法。':'本地解析当前内容，不运行项目脚本。'} 结果仅本次预览可见。</small>
        {js&&<textarea aria-label="临时断言" placeholder="例如 assert(sum(2, 3) === 5, '结果应为 5')" value={code} disabled={checking} maxLength={16384} rows={3} onChange={e=>setCode(e.target.value)}/>}
        <div className="row"><button className="btn small" onClick={validate} disabled={checking||busy}>{checking?'验证中…':code.trim()?'运行断言':'检查语法'}</button><small>只用本机，不消耗模型额度</small></div>
        {!!results.length&&<CheckList results={results}/>}
      </div>
    </details>}
    {value?d?<Changes draft={d} value={failures.length?{...value,checks:[...(value.checks||[]),...failures]}:value} busy={busy||checking||replaying||comparing} canWrite={canWrite} decide={decide}/>:
      <FullText text={value.content}/>:<div className="notice" role="status">{failed?'无法预览该文件，可刷新后重试。':'正在读取…'}</div>}
  </div>
}

function DraftRow({d,open}:{d:Draft;open:Preview}){
  return <button className="file" onClick={()=>open('draft',d.id)}><ClipboardCheck size={18}/><div className="grow"><strong>{d.path}</strong><small>{d.author} · {d.summary}</small></div><Badge status={d.status}/><ChevronRight size={15}/></button>
}

const fileName=(path:string)=>path.split('/').at(-1)??''
function FileBrowser({run,approved,open}:{run:Run;approved:number;open:Preview}){
  const [path,set]=useState('.'),[items,load]=useState<Entries>(),[idx,refresh]=useState(0)
  const [failed,fail]=useState(false)
  const [filter,search]=useState('')
  const [editing,edit]=useState(false)
  const [limit,expand]=useState(100)
  useEffect(()=>{
    let alive=true;load(undefined);fail(false)
    run('files',{path}).then(v=>{if(alive)load(v.entries)}).catch(()=>{if(alive)fail(true)})
    return ()=>{alive=false}
  },[run,path,idx,approved])
  function go(next:string){
    if(path===next)refresh(n=>n+1)
    else set(next)
    search('');expand(100);edit(false)
  }
  const parts=path==='.'?[]:path.split('/')
  const query=filter.trim().toLowerCase()
  const visible=items?.filter(x=>!query||fileName(x.path).toLowerCase().includes(query))
  const visit=(x:Entries[number])=>x.dir?go(x.path):open('file',x.path)
  return <section className="panel projectBrowser">
    <div className="row fileRoute">
      {editing?<form className="row grow" onSubmit={e=>{
        e.preventDefault()
        const dest=String(new FormData(e.currentTarget).get('folder')||'').trim()
        go(dest.replaceAll('\\','/').replace(/^\.\//,'').replace(/\/+$/,'')||'.')
      }}>
        <input name="folder" autoFocus maxLength={512} defaultValue={path==='.'?'':path} aria-label="目录相对路径"
          placeholder="从项目根目录出发，例如 src/office" onKeyDown={e=>{if(e.key==='Escape')edit(false)}}/>
        <button className="btn small">前往</button>
        <Icon label="取消路径输入" onClick={()=>edit(false)}><X/></Icon>
      </form>:<>
        {path!=='.'&&<Icon label="上一级" onClick={()=>go(parts.slice(0,-1).join('/')||'.')}><ArrowLeft/></Icon>}
        <nav className="folderTrail grow" aria-label="目录层级">
          {parts.map((_,i)=><span key={i}>
            <button onClick={()=>go(parts.slice(0,i).join('/')||'.')}>{i===0?'项目根目录':parts[i-1]}</button>
            <ChevronRight size={13}/>
          </span>)}
          <h3 aria-label={parts.length?path:'项目根目录'}>{parts.at(-1)||'项目根目录'}</h3>
        </nav>
        <Icon label="跳转到目录" onClick={()=>edit(true)}><FolderInput/></Icon>
        <Icon label="刷新目录" onClick={()=>refresh(n=>n+1)}><RefreshCw/></Icon>
      </>}
    </div>
    <div className="fileSearch row">
      <Search size={16}/>
      <input type="search" aria-label="筛选当前目录" placeholder="筛选当前目录" value={filter}
        onChange={e=>{search(e.target.value);expand(100)}}
        onKeyDown={e=>{
          if(e.key==='Enter'&&!e.nativeEvent.isComposing&&visible?.length===1)visit(visible[0])
          if(e.key==='Escape')search('')
        }}/>
      {visible&&<small role="status">{visible.length} 项</small>}
    </div>
    {visible?.slice(0,limit).map(x=><button key={x.path} className="file" onClick={()=>visit(x)}>
      {x.dir?<Folder size={18}/>:<FileText size={18}/>}<span className="grow">{fileName(x.path)}</span>
      <small>{x.dir?'文件夹':(x.size<1024?x.size+' B':(x.size/1024).toFixed(1)+' KB')}</small><ChevronRight size={15}/>
    </button>)}
    {visible&&visible.length>limit&&<button className="btn small moreFiles" onClick={()=>expand(limit+100)}>再显示 {Math.min(100,visible.length-limit)} 项</button>}
    {!visible?.length&&<div className="notice row">
      <span className="grow">{visible?query?'没有匹配的文件或目录':'此目录没有可展示的文件':failed?'目录读取失败，请核对路径。':'正在查看目录…'}</span>
      {query&&<button className="text" onClick={()=>search('')}>清除筛选</button>}
      {failed&&path!=='.'&&<button className="text" onClick={()=>go('.')}>回根目录</button>}
    </div>}
  </section>
}

export function Files({team,run,drafts,open}:{team:Team;run:Run;drafts:Draft[];open:Preview}){
  const pending=drafts.filter(d=>d.status==='pending')
  const old=drafts.filter(d=>d.status!=='pending')
  return <div className="scroll"><div className="page stack">
    <div><h1>项目文件</h1><div className="row hint"><span className="path grow">{team.root}</span><CopyText text={team.root}/></div></div>
    {!!pending.length&&<section className="panel"><div className="row"><h3>待审批</h3><span className="count">{pending.length}</span></div>
      {pending.map(d=><DraftRow d={d} key={d.id} open={open}/>)}</section>}
    <FileBrowser key={team.id} run={run} approved={old.filter(d=>d.status==='approved').length} open={open}/>
    <span className="hint">此处只预览项目文本。隐藏目录、凭据和外部链接会被过滤。</span>
    {!!old.length&&<details className="panel"><summary>历史草稿 · {old.length}</summary>{old.map(d=><DraftRow key={d.id} d={d} open={open}/>)}</details>}
  </div></div>
}

export function Revision({job:j,step:s,run,done}:{job:Job;step:Step;run:Run;done?:()=>void}){
  const [note,set]=useState('')
  const [sending,lock]=useState(false)
  if(j.inspection||j.status==='cancelled'||(s.kind==='plan'&&j.steps.length>1))return null
  return <form className="revision" onSubmit={e=>{
    e.preventDefault()
    if(!note.trim()||sending)return
    lock(true)
    run('control',{cmd:'revise',job:j.id,step:s.id,note}).then(()=>{set('');done?.()}).catch(()=>{}).finally(()=>lock(false))
  }}>
    <textarea aria-label={'调整 '+s.name+' 的任务'} rows={2} maxLength={3000} value={note} placeholder={'给 '+s.name+' 补充任务要求…'} onChange={e=>set(e.target.value)}/>
    <div className="row"><small className="grow hint">{impact(j,s)===1?'仅重新执行这一步':'将重跑本步与下游，共 '+impact(j,s)+' 步'}</small><button className="btn small" disabled={sending||!note.trim()}><ArrowUp size={14}/>调整任务</button></div>
  </form>
}
export function Tasks({team,jobs,select,selected,run,drafts,permissions,open,enter,back,reuse}:{team:Team;jobs:Job[];select:(id:string)=>void;selected:string;run:Run;drafts:Draft[];permissions:Permission[];open:Preview;enter:(member:string)=>void;back:()=>void;reuse:(prompt:string)=>void}){
  const [query,search]=useState('')
  const [status,filter]=useState('')
  const job=jobs.find(j=>j.id===selected)
  const pending=new Map<string,number>()
  for(const d of drafts)if(d.status==='pending')pending.set(d.job,(pending.get(d.job)||0)+1)
  const tools=(j:Job,compact=false)=><TaskTools job={j} run={run} reuse={reuse} compact={compact}
    pending={pending.get(j.id)||0} removed={()=>select('')}/>
  if(!job){
    const term=query.trim().toLowerCase()
    const visible=jobs.filter(j=>{
      if(status==='pending'?j.status!=='done'||!pending.has(j.id):status&&j.status!==status)return false
      return !term||[j.title,j.prompt,...j.steps.map(s=>s.name)].some(v=>v?.toLowerCase().includes(term))
    })
    return <div className="scroll"><div className="page stack"><h1>任务中心</h1>
      {jobs.length===0?<div className="empty stack"><ClipboardList size={36}/><strong>还没有任务</strong><span>回到办公室分派第一项工作。</span><button className="btn" onClick={back}>去办公室</button></div>:<>
        <TaskFilters query={query} setQuery={search} status={status} setStatus={filter}/>
        {visible.length?<div className="panel">{visible.map(j=><div key={j.id} className="historyRow">
          <button className="file" onClick={()=>select(j.id)}><ClipboardList size={18}/>
            <div className="grow"><strong>{j.title||j.prompt}</strong>
              <small>{dateLabel(j.created)} · {j.steps.filter(s=>s.status==='done').length} / {j.steps.length} 步 · {j.inspection?'本地巡检':j.mode==='auto'?'自动分工':'指定成员'}
                {j.status==='done'&&pending.has(j.id)&&' · '+pending.get(j.id)+' 份待审批'}</small></div>
            <Badge status={j.status}/><ChevronRight size={15}/></button>
          {tools(j,true)}
        </div>)}</div>:<div className="empty stack"><strong>没有匹配的任务</strong><button className="btn" onClick={()=>{search('');filter('')}}>清除筛选</button></div>}
      </>}
    </div></div>
  }
  const j=job
  const depleted=j.extended&&j.calls>=(j.budget||Infinity)
  const control=(cmd:string)=>run('control',{job:j.id,cmd}).catch(()=>{})
  const files=drafts.filter(d=>d.job===j.id)
  return <div className="scroll" key={j.id}><div className="page stack">
    <div className="row"><button className="text" onClick={()=>select('')}><ArrowLeft size={15}/>全部任务</button><span className="grow"/><Badge status={j.status}/>
      {active(j)&&<button className="btn small" onClick={()=>control('pause')}><Pause size={13}/>暂停</button>}
      {['paused','error'].includes(j.status)&&<button className="btn small" onClick={()=>control(depleted?'extend':'resume')}><Play size={13}/>{depleted?'追加 12 次并继续':j.status==='paused'?'继续':'重试'}</button>}
      {!['done','cancelled'].includes(j.status)&&<button className="btn small" onClick={()=>control('cancel')}><Square size={12}/>取消任务</button>}
    </div>
    <h2 className="path">{j.title||j.prompt}</h2>
    {j.title&&<details><summary>原始指令</summary><p className="path">{j.prompt}</p></details>}
    {tools(j)}
    <div className="hint">{dateLabel(j.created)} · {j.inspection?'本地巡检，无模型请求':'模型请求 '+j.calls+' 次，含 API '+j.apiCalls+' 次'+(j.input+j.output?' · 已报告 '+(j.input+j.output).toLocaleString()+' Token':'')}{j.revision>0&&' · 已调整 '+j.revision+' 次'}</div>
    {(j.error||j.warning)&&<div className="warn row"><TriangleAlert size={17}/>{j.error||j.warning}</div>}
    <UsageDetails rows={j.steps.flatMap(s=>s.usage||[])} calls={j.calls} legacy={j.input+j.output}/>
    <Collaboration job={j} team={team} run={run} permissions={permissions}/>
    <JobMap job={j}/>
    <AcceptanceReport job={j}/>
    {j.result&&<section className="panel"><div className="row"><h3 className="grow">任务结果</h3><CopyText text={j.result}/></div><Rich text={j.result}/><SaveResult team={team} job={j} run={run}/></section>}
    {!!files.length&&<div className="panel"><h3>文件草稿</h3>{files.map(d=><DraftRow key={d.id} d={d} open={open}/>)}</div>}
    <h3>分工进度</h3>
    <div className="steps">{j.steps.map((s,i)=><details className="panel" key={s.id} id={'step-'+s.id}>
      <summary className="row"><span className="stepNo">{i+1}</span><div className="grow"><strong>{s.name} · {stage[s.kind]}</strong><small>{s.activity}</small></div><Badge status={s.status}/><ChevronRight size={16}/></summary>
      <div className="stack stepInside">
        <div className="row hint"><span className="grow">{providers[s.provider]}</span>{team.members.some(m=>m.id===s.member)&&<button className="text" onClick={()=>enter(s.member)}><MessageCircle size={14}/>查看工位</button>}</div>
        <span className="path">{s.task}</span>{s.notes.map((note,n)=><div className="notice path" key={n}>{note}</div>)}
        {!!s.after?.length&&<small>接收自 {parents(j,s).map(parent=>parent.name+' · '+parent.ref).join('，')}</small>}
        {!!s.calls&&<small>本步骤累计 {s.calls} 次请求 · 已报告输入 {(s.inputTokens||0).toLocaleString()} / 输出 {(s.outputTokens||0).toLocaleString()} Token</small>}
        {!!s.references?.length&&<small>使用的工作笔记 · {s.references.map(n=>n.title).join('、')}</small>}
        <Handoff step={s}/>
        <Transfer key={s.member} job={j} team={team} step={s} run={run}/>
        <ScratchFiles job={j} step={s} run={run}/>
        <Operations step={s}/>
        {s.status==='running'&&s.preview&&<pre className="source">{s.preview}</pre>}
        {s.output&&<><Rich text={s.output}/><SaveResult team={team} job={j} step={s} run={run}/></>}
        {s.error&&<span className="danger">{s.error}</span>}
        {s.past?.map((p,k)=><details key={k}><summary>历史版本 {k+1} · {clock(p.time)}</summary><Rich text={p.output}/>{!!p.checks?.length&&<CheckList results={p.checks}/>}</details>)}
        <Revision job={j} step={s} run={run}/>
      </div>
    </details>)}</div>
    <details className="panel"><summary><History size={15}/> 活动记录 · {j.events.length}</summary>
      {j.events.map(e=><div key={e.id} className="event"><small>{clock(e.time)}</small><span><b>{e.name}</b>　{e.text}</span></div>)}</details>
  </div></div>
}
