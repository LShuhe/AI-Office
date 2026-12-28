import {useState} from 'react'
import {FileText,ArrowUpRight,ArrowRight,Monitor, Activity,Plus,ClipboardCheck,TerminalSquare} from 'lucide-react'
import {MemberTerminal} from './Terminal'
import {Badge,Rich,Avatar,CopyText} from './ui'
import {Revision} from './Work'
import {Operations,ScratchFiles,parents} from './Progress'
import {clock,stage,providers,active,type Desk,type Job,type Run,type Draft,type Session} from './types'

type Props={
  member:Desk;jobs:Job[];drafts:Draft[];run:Run
  history:Session[];terminal?:boolean;browser:boolean
  task:(id:string)=>void;assign:()=>void;preview:(id:string)=>void
}
const tabs=[['work',Monitor,'工作台'],['terminal',TerminalSquare,'终端'],['files',FileText,'文件'],['activity',Activity,'动态']] as const
export function Computer({member:m,jobs,drafts,run,task,assign,preview,history,terminal,browser}:Props){
  const [picked,pick]=useState('')
  const [tab,setTab]=useState(terminal?'terminal':'work')
  const steps=jobs.flatMap(job=>job.steps.filter(x=>x.member===m.id).reverse().map(s=>({job,s})))
  const focus=steps.find(x=>x.s.id===picked)||steps.find(x=>x.s.status==='running')||steps.find(x=>active(x.job)&&x.s.status==='queued')||steps[0]
  const files=drafts.filter(d=>d.step===focus?.s.id)
  const events=focus?.job.events.filter(e=>e.member===m.id).slice().reverse()||[]
  const step=focus?.s
  const pending=focus?.job.status==='done'&&drafts.some(d=>d.job===focus.job.id&&d.status==='pending')?focus.job:undefined
  return <div className="pc">
    <aside>
      <div className="row"><Avatar member={m} size={36}/><div className="grow"><strong className="one">{m.name}</strong><small className="one">{m.role}</small></div></div>
      <button onClick={assign} className="btn small"><Plus size={14}/>给这位成员派任务</button>
      <div className="pcList scroll">{steps.map(({job,s})=><button key={s.id} className={s.id===step?.id?'picked':''} onClick={()=>{pick(s.id);if(tab!=='terminal')setTab('work')}}>
        <div className="row"><b className="grow">{stage[s.kind]}</b><span>{clock(job.created)}</span></div><p>{s.task}</p>
      </button>)}</div>
    </aside>
    <section>
      <div className="pcNav row">{tabs.map(([id,Shape,name])=><button key={id} className={tab===id?'chosen':''} onClick={()=>setTab(id)}><Shape size={14}/>{name}{id==='files'&&files.length?' '+files.length:''}</button>)}<span className="grow"/><Badge status={focus&&['cancelled','paused'].includes(focus.job.status)?focus.job.status:step?.status||'idle'}/></div>
      <div className="scroll pcBody" key={tab+(step?.id||'')}>
        {tab==='terminal'?<MemberTerminal member={m} history={history} browser={browser} job={pending} agentRuns={step?.runs} run={run}/>:
        !focus?<div className="empty stack"><Monitor size={32}/><strong>这台电脑还没有工作记录</strong><span>在这里能看到 {m.name} 的任务、实际操作和提交的文件。</span><button className="btn primary" onClick={assign}>派发第一项任务<ArrowRight size={15}/></button><button className="text" onClick={()=>setTab('terminal')}><TerminalSquare size={15}/>试跑本机示例</button></div>:
        tab==='work'?<div className="stack">
          <div className="row">
            <span className="hint grow">{providers[step.provider]} · {stage[step.kind]}</span>
            <button className="text" onClick={()=>task(focus.job.id)}>完整任务<ArrowUpRight size={14}/></button>
          </div>
          <h2 className="path">{step.task}</h2>
          {step.notes.map((n,i)=><div className="notice path" key={i}>{n}</div>)}
          <div className="pcProgress">{focus.job.steps.map(s=><div key={s.id} className={s.status+(s.id===step.id?' here':'')}><span className="one">{s.name} · {stage[s.kind]}</span></div>)}</div>
          <div className={'pcActivity '+step.status}>{step.activity}</div>
          {!!step.after?.length&&<small>上游交接 · {parents(focus.job,step).map(x=>x.name+' / '+x.ref).join('、')}</small>}
          <ScratchFiles job={focus.job} step={step} run={run}/>
          <Operations step={step}/>
          {step.status==='running'&&step.preview&&<pre className="source">{step.preview}</pre>}
          {step.output&&<div><div className="row"><strong className="grow">工作结果</strong><CopyText text={step.output}/></div><Rich text={step.output}/></div>}
          {step.error&&<div className="warn">{step.error}</div>}
          {files.some(d=>d.status==='pending')&&<button className="btn" onClick={()=>setTab('files')}><ClipboardCheck size={16}/>查看文件草稿</button>}
          <Revision run={run} step={step} job={focus.job}/>
        </div>:tab==='files'?files.length?files.map(d=><button className="file" key={d.id} onClick={()=>preview(d.id)}><FileText size={17}/><div className="grow"><strong>{d.path}</strong><small>{d.summary}</small></div><Badge status={d.status}/></button>):<div className="notice">这一步还没有提交文件。</div>:
        events.length?events.map(e=><div className="event path" key={e.id}><small>{clock(e.time)}</small><span>{e.text}</span></div>):<div className="notice">还没有执行记录。</div>}
      </div>
    </section>
  </div>
}
