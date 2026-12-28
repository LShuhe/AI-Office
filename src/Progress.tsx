import {useState} from 'react'
import {ArrowDownRight, ChevronDown, ChevronRight, CircleCheck, CircleDashed, CircleX, FileCode, ListTree, MessagesSquare, TerminalSquare} from 'lucide-react'
import {clock,dateLabel,stage,active,type Job,type Step,type CheckRow,type Run,type State} from './types'
import {Avatar,Badge} from './ui'
import './progress.css'
import {RunHistory} from './Terminal'
import {UsageDetails} from './Collaboration'

const ops:Record<string,string>={list:'目录',read:'读取',stage:'暂存',handoff:'接收',verify:'验证',fix:'修复',submit:'交付',search:'查找',patch:'局部修改',exec:'终端'}
const kinds:Record<string,string>={syntax:'语法',json:'JSON',test:'断言',unsupported:'文件'}
const outcomes={pass:'通过',fail:'失败',skip:'未覆盖'}
const glyphs={pass:CircleCheck,fail:CircleX,skip:CircleDashed}

export function CheckList({results}:{results:CheckRow[]}){
  return <div className="resultList">{results.map((r,i)=>{
    const Shape=glyphs[r.status]
    return <div key={i} className={'outcome '+r.status}>
      <Shape size={16}/><div className="grow"><strong>{kinds[r.kind]||r.kind} · {outcomes[r.status]}</strong>
        <small className="path">{r.path} · {r.message}</small></div><small>{Math.round(r.ms)} ms</small></div>
  })}</div>
}
export function Operations({step:s}:{step:Step}){
  if(!s.checks?.length&&!s.trace?.length&&!s.attempts?.length&&!s.runs?.length)return null
  return <div className="ops stack">
    <RunHistory rows={s.runs} expanded={s.status==='running'}/>
    {!!s.checks?.length&&<CheckList results={s.checks}/>}
    {!!s.attempts?.length&&<details><summary>自动修复记录 · {s.attempts.length} 次</summary>
      {s.attempts.map((a,i)=><section key={a.time}><small>第 {i+1} 次修复前 · {clock(a.time)}</small><CheckList results={a.checks}/></section>)}</details>}
    {!!s.trace?.length&&<details><summary><TerminalSquare size={14}/> 工具记录 · {s.trace.length}</summary>
      <div className="trace">{s.trace.map((r,i)=><div className={'event '+r.status} key={i}>
        <time>{clock(r.time)}</time><div className="grow"><b>{ops[r.kind]||r.kind}</b>　{r.path}<small>{r.message}</small></div>
      </div>)}</div>
    </details>}
  </div>
}
export function ScratchFiles({job:j,step:s,run}:{job:Job;step:Step;run:Run}){
  const [item,setItem]=useState<{path:string;text:string;tests:{code:string}[]}>()
  async function load(path:string){
    if(item?.path===path){setItem(undefined);return}
    try{const data=await run('scratch',{job:j.id,step:s.id,path});setItem({path,text:data.content,tests:data.tests})}catch{}
  }
  if(!s.staged?.length)return null
  return <div className="stageFiles">
    <div className="row"><FileCode size={15}/><strong>个人暂存区</strong><span className="hint">未写入项目</span></div>
    {s.staged.map(f=><div key={f.path}><button className="file" onClick={()=>load(f.path)}>
      <div className="grow"><b>{f.path}</b><small>{f.summary} · {f.bytes.toLocaleString()} B</small></div>
      {item?.path===f.path?<ChevronDown size={14}/>:<ChevronRight size={14}/>}
    </button>
    {item?.path===f.path&&<div><small>打开时的快照，重新展开可刷新</small><pre className="source">{item.text}</pre>
      {item.tests.map((test,i)=><pre className="source" key={i}>{test.code}</pre>)}</div>}</div>)}
  </div>
}
export function parents(j:Job,s:Step){
  return j.steps.filter(n=>s.after?.includes(n.id))
}
export function impact(j:Job,s:Step){
  const ids=new Set([s.id])
  for(const step of j.steps){
    if(step.after?.some(id=>ids.has(id))||(s.kind==='work'&&['review','summary'].includes(step.kind))||
       (s.kind==='review'&&step.kind==='summary'))ids.add(step.id)
  }
  return ids.size
}
export function JobMap({job:j}:{job:Job}){
  if(!j.extended&&(j.mode!=='auto'||j.inspection)&&!j.steps.some(s=>s.after?.length))return null
  const levels=new Map<string,number>()
  const columns:Step[][]=[]
  for(const s of j.steps.filter(s=>s.kind==='work')){
    const level=s.after?.length?1+Math.max(...s.after.map(id=>levels.get(id)??0)):0
    levels.set(s.id,level)
    ;(columns[level]??=[]).push(s)
  }
  const checks=j.steps.flatMap(s=>s.checks??[])
  const jump=(id:string)=>{
    const panel=document.getElementById('step-'+id) as HTMLDetailsElement|null
    if(panel){panel.open=true;panel.scrollIntoView({block:'start'});panel.querySelector('summary')?.focus({preventScroll:true})}
  }
  return <section className="jobMap panel">
    <div className="row"><ListTree size={17}/><strong className="grow">{j.extended?'长任务':'任务交接'}</strong><small>已完成 {j.steps.filter(s=>s.status==='done').length} / {j.steps.length} 步</small></div>
    {!!columns.length&&<div className="waves">{columns.map((col,i)=><div className="wave" key={i}>
      <span className="waveLabel">第 {i+1} 阶段</span>
      {col.map(s=><button className={'waveStep '+s.status} key={s.id} onClick={()=>jump(s.id)}>
        <div className="row"><b className="one grow">{s.name}</b><Badge status={s.status}/></div>
        <span>{s.task}</span>{!!s.after?.length&&<small className="one">接收 {parents(j,s).map(x=>x.name).join('、')} 的成果</small>}
        {s.deliverable&&<small className="one" title={s.deliverable}>交付　{s.deliverable}</small>}
      </button>)}
    </div>)}</div>}
    <div className="mapFoot">
      {j.extended&&<span>模型请求 {j.calls} / {j.budget}</span>}
      {!!checks.length&&<span>验证通过 {checks.filter(r=>r.status==='pass').length} · 失败 {checks.filter(r=>r.status==='fail').length} · 未覆盖 {checks.filter(r=>r.status==='skip').length}</span>}
      <span>评审退回 {j.reviewsUsed||0} 次</span>
    </div>
  </section>
}

type Filter='active'|'alert'|'approval'|'all'
export function Overview({state,choose}:{state:State;choose:(team:string,id:string)=>void}){
  const [filter,select]=useState<Filter>('all')
  const teams=state.teams.filter(t=>!t.archived)
  const jobs=state.jobs.filter(j=>teams.some(t=>t.id===j.team)).sort((a,b)=>b.updated-a.updated)
  const waiting=new Map<string,number>()
  for(const d of state.drafts)if(d.status==='pending')waiting.set(d.job,(waiting.get(d.job)??0)+1)
  const requests=new Set(state.permissions.map(p=>p.job))
  const groups={active:jobs.filter(active),alert:jobs.filter(j=>requests.has(j.id)||['error','paused'].includes(j.status)||!!j.warning),
    approval:jobs.filter(j=>j.status==='done'&&waiting.has(j.id)),all:jobs}
  const items=groups[filter]
  const labels={active:'执行与排队',alert:'需要处理',approval:'等待审批',all:'全部任务'}
  const count=jobs.reduce((n,j)=>n+j.calls,0)
  const tokens=jobs.reduce((n,j)=>n+j.input+j.output,0)
  const api=jobs.reduce((n,j)=>n+j.apiCalls,0)
  const chats=state.chats.filter(c=>teams.some(t=>t.id===c.team))
  const usage=[...jobs.flatMap(j=>j.steps.flatMap(s=>s.usage||[])),...chats.flatMap(c=>c.usage||[])]
  const chatReported=chats.flatMap(c=>c.usage||[]).reduce((sum,r)=>sum+r.input+r.output,0)
  return <div className="scroll"><div className="page stack">
    <h1>工作总览</h1>
    <span className="muted">包含 {teams.length} 个在用项目，切换项目或查看总览不会中断正在进行的工作。</span>
    <div className="stats">{(['all','active','alert','approval'] as const).map(key=>
      <button key={key} onClick={()=>select(key)} aria-pressed={key===filter}><span>{labels[key]}</span><b>{groups[key].length}</b></button>)}</div>
    <div className="summaryLine"><span>任务请求 <b>{count}</b> 次</span><span>其中 API <b>{api}</b> 次</span><span>已报告 <b>{tokens.toLocaleString()}</b> Token</span></div>
    <small>上方统计只含任务。下方明细合并任务、成员讨论和 {chats.length} 次单独聊天。</small>
    <UsageDetails rows={usage} calls={count+chats.length} legacy={tokens+chatReported}/>
    {teams.map(t=>{
      const list=items.filter(j=>j.team===t.id)
      if(!list.length)return null
      return <section className="panel" key={t.id}>
        <div className="row"><h3 className="grow path">{t.name}</h3><span className="count">{list.length}</span></div>
        {list.map(j=>{
          const next=j.steps.find(s=>s.status==='error')||j.steps.find(s=>s.status==='running')||j.steps.find(s=>s.status==='queued')||j.steps.at(-1)!
          const person=t.members.find(m=>m.id===next.member)
          return <button className="file overviewJob" key={j.id} onClick={()=>choose(t.id,j.id)}>
            {person&&<Avatar member={person} size={32}/>}
            <div className="grow"><strong>{j.title||j.prompt}</strong>
              <small className="one">{dateLabel(j.updated)} · {j.steps.filter(s=>s.status==='done').length}/{j.steps.length} 步 · {next.name} {stage[next.kind]}</small>
              <small className={'one '+(j.error||j.warning||requests.has(j.id)?'danger':'')}>{requests.has(j.id)?'有操作等待你确认':j.error||j.warning||(j.status==='done'&&waiting.get(j.id)?waiting.get(j.id)+' 个文件待审批':next.activity)}</small>
            </div><Badge status={j.status}/><ArrowDownRight size={16}/>
          </button>
        })}
      </section>
    })}
    {!items.length&&<div className="empty stack"><MessagesSquare size={30}/><strong>这里暂时没有任务</strong><span>在办公室发送任务后，可以从这里查看各项目的进度。</span></div>}
  </div></div>
}
