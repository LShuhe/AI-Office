import {useState} from 'react'
import {Check,ChevronRight,ChevronDown,ClipboardCheck,Clock,Globe2,Play,Plus,RotateCcw,Square,TerminalSquare,Trash2} from 'lucide-react'
import {clock,type Command,type ConsoleRun,type Job,type Session,type Run,type Spec,type WebAction,type Member} from './types'
import {CopyText,Modal} from './ui'
import './terminal.css'

const names:Record<Command,string>={browser:'浏览器',run:'运行 JS / TS',test:'跨文件测试',typecheck:'类型检查',build:'项目构建',python:'Python'}
const status={running:'运行中',cancelled:'已中断',pass:'通过',fail:'失败'}
const sources={example:'计分示例',project:'当前项目',drafts:'合并草稿'}
const kinds={click:'点击',fill:'填写',press:'按键',expect:'检查文字'}
const hints={
  browser:'构建并打开本地 HTML。可用 CSS 选择器指定控件，检查操作后的文字。',
  run:'执行 JS 或 TS 入口，支持相对导入和同步代码，输出 console 日志。',
  build:'从 HTML、JS 或 TS 入口构建。支持项目内模块和内置 React，不加载项目构建脚本。',
  test:'用同步 JS 断言检查导出函数。也可以留空，让入口测试文件自行调用 assert。',
  typecheck:'从 TypeScript 入口沿导入关系检查类型，使用内置严格配置，不读取项目 tsconfig。',
  python:'使用离线 Python 标准库，可导入项目内模块。补充测试在入口执行后运行。'
}
function preset(command:Command,sample=false):Spec{
  switch(command){
    case 'browser':return {command,entry:'index.html',actions:sample?[
      {kind:'click',selector:'#add'},{kind:'expect',selector:'#score',value:'5 分'}
    ]:[]}
    case 'python':return {command,entry:'main.py',code:sample?'assert add_score(8, -2) == 8':''}
    case 'test':return {command,entry:sample?'score.ts':'test.ts',code:sample?'assert(addScore(8, -2) === 8)':''}
    case 'build':return {command,entry:'index.html'}
    default:return {command,entry:'main.ts'}
  }
}

function Actions({actions,change}:{actions:WebAction[];change:(a:WebAction[])=>void}){
  const update=(i:number,next:Partial<WebAction>)=>change(actions.map((x,n)=>i===n?{...x,...next}:x))
  return <div className="webSteps">
    {actions.map((a,i)=><div key={i} className="webStep">
      <span>{i+1}</span>
      <select aria-label={'操作 '+(i+1)} value={a.kind} onChange={e=>update(i,{kind:e.target.value as WebAction['kind'],value:''})}>
        {Object.entries(kinds).map(([k,v])=><option key={k} value={k}>{v}</option>)}
      </select>
      <input required aria-label={'选择器 '+(i+1)} placeholder="#submit" maxLength={200} value={a.selector} onChange={e=>update(i,{selector:e.target.value})}/>
      {a.kind!=='click'&&<input maxLength={1000} required={a.kind!=='fill'} aria-label={'操作值 '+(i+1)} placeholder={a.kind==='expect'?'包含的文字':a.kind==='press'?'Enter':'输入文字'} value={a.value||''} onChange={e=>update(i,{value:e.target.value})}/>}
      <button type="button" className="icon" aria-label={'删除操作 '+(i+1)} onClick={()=>change(actions.filter((_,n)=>n!==i))}><Trash2/></button>
    </div>)}
    {actions.length<12&&<button type="button" className="text" onClick={()=>change([...actions,{kind:actions.length?'expect':'click',selector:''}])}><Plus size={14}/>添加操作</button>}
  </div>
}

function SpecFields({value,change,sample=false}:{value:Spec;change:(x:Spec)=>void;sample?:boolean}){
  const c=value.command
  return <div className="specFields">
    <div className="commandPath">
      <label>运行方式<select aria-label="运行方式" value={c} onChange={e=>change(preset(e.target.value as Command,sample))}>
        {Object.entries(names).map(([k,v])=><option key={k} value={k}>{v}</option>)}
      </select></label>
      <label>入口文件<input aria-label="入口文件" value={value.entry} maxLength={512} required pattern=".*\S.*" placeholder="项目内相对路径" spellCheck={false} onChange={e=>change({...value,entry:e.target.value})}/></label>
    </div>
    <small>{hints[c]}</small>
    {c==='browser'&&<Actions actions={value.actions||[]} change={actions=>change({...value,actions})}/>}
    {(c==='test'||c==='python')&&<textarea aria-label="补充测试" rows={2} maxLength={16384} spellCheck={false} placeholder={c==='python'?'可选，例如 assert add(2, 3) == 5':'例如 assert(add(2, 3) === 5)'} value={value.code||''} onChange={e=>change({...value,code:e.target.value})}/>}
  </div>
}

export function AcceptanceSettings({initial,onChange,close}:{initial?:Spec;onChange:(s?:Spec)=>void;close:()=>void}){
  const [value,change]=useState<Spec>(initial??preset('browser'))
  return <Modal title="交付前验收" close={close}>
    <form className="stack acceptanceForm" onSubmit={e=>{e.preventDefault();onChange(value);close()}}>
      <p>为这次长任务指定一项必须通过的检查。团队合并草稿后执行，失败时会把问题交回成员修复。</p>
      <SpecFields value={value} change={change}/>
      <small>入口、测试和操作会随任务发送给成员。请只填写样例数据。检查在本机离线运行，成员返工会使用模型请求次数。</small>
      <div className="row">{initial&&<button className="text" type="button" onClick={()=>{onChange();close()}}>移除要求</button>}
        <span className="grow"/><button className="btn" type="button" onClick={close}>取消</button>
        <button className="btn primary"><Check size={15}/>保存验收要求</button>
      </div>
    </form>
  </Modal>
}

function BrowserText({row}:{row:ConsoleRun}){
  const [choice,setChoice]=useState<number>()
  if(!row.views?.length)return null
  const index=choice??row.views.length-1
  const view=row.views[index]??row.views[0]
  return <div className="browserText">
    <div className="row"><Globe2 size={14}/><b className="one grow">{view.title}</b>
      {row.views.map((v,i)=><button key={i} type="button" aria-pressed={index===i} onClick={()=>setChoice(i)}>{v.phase}</button>)}
    </div>
    <div className="browserBody">{view.text||'页面无可读文字'}</div>
    {view.controls&&<div className="controlNames">{view.controls.split(' · ').map((name,i)=><span key={i}>{name}</span>)}</div>}
    <small>来自实际网页的可见文字和控件</small>
  </div>
}

function Output({row:r}:{row:ConsoleRun}){
  return <>
    <BrowserText key={r.id} row={r}/>
    <div className={'consoleBox '+r.status} aria-label="终端输出">
      <div className="row"><TerminalSquare size={15}/><span className="one grow">{r.command} {r.entry}</span><b>{status[r.status]}</b><CopyText text={r.output}/></div>
      <pre>{r.output||'正在启动…'}</pre>
      <footer className="row">
        <span>{clock(r.start)} · {r.ms} ms</span><span className="grow one">{r.count!=null?r.count+' 份文本':''}{r.omitted?' · '+r.omitted+' 项未装入':''}</span>
        <span title="执行时的快照标识">{r.revision}</span>
      </footer>
    </div>
  </>
}

export function RunHistory({rows,title='终端记录',expanded=false}:{rows?:ConsoleRun[];title?:string;expanded?:boolean}){
  const [picked,pick]=useState('')
  const [visible,toggle]=useState(expanded)
  if(!rows?.length)return null
  const focus=rows.find(r=>r.id===picked)??rows.at(-1)!
  const latest=rows.at(-1)!
  return <div className="terminalHistory">
    <button type="button" className="row historyTitle" aria-expanded={visible} onClick={()=>toggle(!visible)}>
      <TerminalSquare size={15}/><b>{title} · {rows.length}</b>
      <span className="grow one">{latest.label} · {latest.entry}</span><span className={'resultTag '+latest.status}>{status[latest.status]}</span>
      {visible?<ChevronDown size={15}/>:<ChevronRight size={15}/>}
    </button>
    {visible&&<>
      {rows.length>1&&<div className="flightList">{[...rows].reverse().map(r=>
        <button key={r.id} type="button" className={r.status} aria-pressed={r.id===focus.id} onClick={()=>pick(r.id===latest.id?'':r.id)}>
          <span/>{clock(r.start)} · {r.label}
        </button>)}</div>}
      <Output row={focus}/>
    </>}
  </div>
}

export function AcceptanceReport({job:j}:{job:Job}){
  const a=j.acceptance
  if(!a&&!j.acceptanceRuns?.length)return null
  const runs=j.mode==='direct'?j.steps[0].runs?.filter(r=>r.who==='acceptance'):j.acceptanceRuns
  return <section className="panel stack proof">
    <div className="row"><ClipboardCheck size={17}/><strong className="grow">交付验收</strong>
      {a&&<span className="one">{names[a.command]} · {a.entry}</span>}</div>
    {(a?.code||a?.actions?.length)?<details><summary>查看验收要求</summary>
      {a.code&&<pre className="source">{a.code}</pre>}
      {a.actions?.map((x,i)=><div className="path" key={i}>{i+1}. {kinds[x.kind]} {x.selector} {x.value||''}</div>)}
    </details>:null}
    <RunHistory title={j.mode==='direct'?'执行记录':'联合验收记录'} rows={runs}/>
    <small>{j.acceptanceRepairs?'已自动退回修复 '+j.acceptanceRepairs+' 次。':''}结果对应当时的合并版本。若只批准部分文件或改过项目，请在成员终端选择「当前项目」复测。</small>
  </section>
}

type Props={member:Member;history:Session[];run:Run;job?:Job;agentRuns?:ConsoleRun[];browser:boolean}
export function MemberTerminal({member,history,run,job,agentRuns,browser}:Props){
  const [src,choose]=useState<Session['source']>(job?'drafts':'example')
  const source=src==='drafts'&&!job?'project':src
  const [spec,update]=useState<Spec>(()=>job?.acceptance||preset('browser',!job))
  const [pending,send]=useState(false)
  const [picked,pick]=useState('')
  const live=history.find(r=>r.status==='running')
  const row=history.find(r=>r.id===picked)??history[0]
  const blocked=!browser&&['browser','python'].includes(spec.command)
  const select=(s:Session['source'])=>{
    choose(s)
    update(s==='drafts'&&job?.acceptance?job.acceptance:preset(spec.command,s==='example'))
  }
  return <div className="terminalPanel stack">
    <div className="row">
      <div className="grow"><h2>{member.name} 的终端</h2><small>本机离线执行 · 不发给模型 · 不改原件</small></div>
      <select aria-label="运行来源" className="sourceChooser" value={source} onChange={e=>select(e.target.value as Session['source'])}>
        <option value="example">计分示例</option><option value="project">当前项目</option>{job&&<option value="drafts">合并草稿</option>}
      </select>
    </div>
    <RunHistory title="成员执行记录" rows={agentRuns} expanded/>
    <form className="stack" onSubmit={async e=>{
      e.preventDefault()
      if(live||pending||blocked)return
      send(true)
      try{const data=await run('terminal.start',{member:member.id,source,job:source==='drafts'?job?.id:undefined,spec});pick(data.id)}catch{}finally{send(false)}
    }}>
      {source==='drafts'&&<div className="notice path">本次合并会装入当前任务的全部待审批草稿和项目原文件。</div>}
      <SpecFields value={spec} change={update} sample={source==='example'}/>
      <div className="row">
        <span className={'grow hint'+(blocked?' danger':'')}>{blocked?'需要在本机安装 Edge 或 Chrome。':source==='example'?'使用内置计分样例，随时可以改验收条件。':'每次运行使用新的副本，最多 400 份文本。'}</span>
        {live?<button className="btn" type="button" onClick={()=>run('terminal.stop',{id:live.id}).catch(()=>{})}><Square size={13}/>停止运行</button>:
          <button className="btn primary" disabled={pending||blocked}><Play size={14}/>运行</button>}
      </div>
    </form>
    {row&&<section className="stack userOutput">
      <div className="row"><Clock size={14}/><strong className="grow">手动运行 · {sources[row.source]}</strong>
        <button className="text" title="载入这次运行的设置" onClick={()=>{choose(row.source==='drafts'&&row.job!==job?.id?'project':row.source);update(row.spec)}}><RotateCcw size={12}/>载入参数</button>
      </div>
      <Output row={row}/>
      {history.length>1&&<div className="flightList">{history.map(r=>
        <button type="button" key={r.id} aria-pressed={r.id===row.id} className={r.status} onClick={()=>pick(r.id)}>
          <span/>{clock(r.start)} · {r.label}
        </button>)}</div>}
    </section>}
  </div>
}
