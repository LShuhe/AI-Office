import {useEffect,useRef,useState,type KeyboardEvent} from 'react'
import {ArrowUp, ArrowLeft, ArrowUpRight, ChevronRight, ChevronDown, UserRoundPlus, Settings2, MessageCircle, PencilLine, Network, MessageSquare, Waypoints, Monitor, ScanLine, MessagesSquare, FolderSearch} from 'lucide-react'
import {active,clock,providers,stage,type Desk,type Job,type Chat,type Run,type Team,type Draft} from './types'
import {Avatar,Badge,Icon,Modal,Rich} from './ui'
import {Revision} from './Work'
import {UsageDetails} from './Collaboration'
import {RecordSearch,RemoveRecord} from './HistoryControls'
import {TimerReset} from 'lucide-react'
import {AcceptanceSettings} from './Terminal'
import {type Spec} from './types'
import {ClipboardCheck} from 'lucide-react'

function sendOnEnter(e:KeyboardEvent<HTMLTextAreaElement>){
  if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.keyCode!==229){
    e.preventDefault();e.currentTarget.form?.requestSubmit()
  }
}
type HistoryProps={team:Team;items:Chat[];run:Run}
export function PrivateRecords({team,items,run}:HistoryProps){
  const [opened,show]=useState(false)
  const [selected,choose]=useState('')
  const groups=new Map<string,Chat[]>()
  for(const c of items)if(c.thread){
    if(!groups.has(c.thread))groups.set(c.thread,[])
    groups.get(c.thread)!.push(c)
  }
  const threads=[...groups].reverse().map(([id,rows])=>{
    const current=team.members.find(m=>m.id===id)
    const last=rows.at(-1)!
    const name=last.memberName||last.usage?.[0]?.name||'历史成员 '+id.slice(0,6)
    return {id,rows,owner:current||{id,name:name+'（已移除）',color:'#beae92'}}
  })
  const active=threads.find(x=>x.id===selected)||threads[0]
  if(!active)return null
  return <div className="privateRecords row end">
    <button className="text" onClick={()=>show(true)}><MessagesSquare size={15}/>私聊记录 · {threads.length}</button>
    {opened&&<Modal title="私聊记录" close={()=>show(false)}>
      <div className="privateReader">
        <select aria-label="选择私聊记录" value={active.id} onChange={e=>choose(e.target.value)}>
          {threads.map(x=><option value={x.id} key={x.id}>{x.owner.name} · {x.rows.length} 轮</option>)}
        </select>
        <ChatHistory key={active.id} team={team} items={active.rows} member={active.owner} run={run}/>
      </div>
    </Modal>}
  </div>
}
export function ChatHistory({team,items,member,run}:HistoryProps&{member?:Pick<Desk,'id'|'name'|'color'>}){
  const end=useRef<HTMLDivElement>(null)
  const agent=member||team.members[0]
  const [query,search]=useState('')
  const thread=member?.id||''
  const term=query.trim().toLowerCase()
  const pending=items.some(c=>c.pending)
  const visible=term?items.filter(c=>[c.prompt,c.output,c.error].some(v=>v?.toLowerCase().includes(term))):items
  useEffect(()=>{
    if(!items.length)search('')
    if(!term)end.current?.scrollIntoView({block:'nearest'})
  },[items.at(-1)?.id,items.at(-1)?.pending,agent.id,term])
  if(!items.length)return <div className="empty stack"><MessagesSquare size={30}/><strong>{member?'和 '+member.name+' 单独聊聊':'和 '+agent.name+' 讨论项目'}</strong><span>{member?'私聊只讨论，改任务请到「工作」页。':'这里只聊天。可以先讨论思路，再切到执行任务。'}</span></div>
  const last=items.at(-1)!.id
  return <div className="history">
    <div className="chatTools row">
      <RecordSearch query={query} setQuery={search} label={member?'搜索私聊':'搜索会话'}/>
      <RemoveRecord key={last} label="清空会话" title="清空当前会话？" disabled={pending}
        onConfirm={()=>run('chat.clear',{thread,last,confirm:true})}>
        <strong className="recordName">{team.name} · {member?'与 '+agent.name+' 的私聊':'项目会话'}</strong>
        <span>将永久删除全部 {items.length} 轮问答{term?'，包括搜索未显示的记录':''}。其他会话和任务会保留。</span>
      </RemoveRecord>
    </div>
    {!visible.length&&<div className="empty stack"><span>没有匹配的消息</span><button className="btn small" onClick={()=>search('')}>清除搜索</button></div>}
    {visible.map(c=><div className="turn" key={c.id}>
    <div className="bubble">{c.prompt}</div>
    <div className="row recordTurn"><Avatar member={agent} size={26}/><strong className="one">{agent.name}</strong><span className="hint grow one">{providers[c.provider]} · {clock(c.created)}</span>
      <RemoveRecord small disabled={pending} label="删除这轮问答" title="删除这轮问答？" onConfirm={()=>run('chat.remove',{thread,id:c.id,confirm:true})}>
        <strong className="recordName">{c.prompt}</strong>
        <span>这条消息和相应回复将一起删除。其他问答会保留。此操作不可撤销。</span>
      </RemoveRecord>
    </div>
    {c.pending?<div className="hint">{c.waiting?'已排队，等待空闲席位…':'正在回复…'}</div>:c.error?<div className="warn">{c.error}</div>:<Rich text={c.output}/>}
    {!!c.usage?.length&&<UsageDetails rows={c.usage}/>}
  </div>)}<div ref={end}/></div>
}
type Base={team:Team;jobs:Job[];run:Run;settings:()=>void;showJob:(id:string)=>void}
// Preserve unsent input while switching projects or inspecting a task.
// Draft text is never persisted by the server or written to browser storage.
const scratch=new Map<string,{chat:string;task:string}>()
const privateScratch=new Map<string,string>()
const lengthChoice=new Map<string,number>()
const acceptanceChoice=new Map<string,Spec>()
export function fillTask(teamId:string,prompt:string){
  const old=scratch.get(teamId)
  if(old?.task.trim()&&old.task!==prompt&&!window.confirm('任务框有未发送的内容，要替换为这条指令吗？'))return false
  scratch.set(teamId,{chat:old?.chat||'',task:prompt})
  return true
}
export function Composer({team,jobs,run,settings,chat,setChat,showJob,chatPending,to,setTo}:{chat:boolean;setChat:(c:boolean)=>void;chatPending:boolean;to:string;setTo:(value:string)=>void}&Base){
  const [busy,lock]=useState(false)
  const [texts,update]=useState(()=>scratch.get(team.id)??{chat:'',task:''})
  const setTexts=(next:typeof texts)=>{scratch.set(team.id,next);update(next)}
  const key=chat?'chat':'task',value=texts[key]
  const m=team.members.find(a=>a.id===to)
  const local=(chat?team.members[0]:m||team.members[0]).provider==='local'
  const [budget,setBudget]=useState(()=>lengthChoice.get(team.id)||0)
  const [acceptance,setSpec]=useState<Spec|undefined>(()=>acceptanceChoice.get(team.id))
  const [dialog,setDialog]=useState(false)
  const [autoSearch,allowSearch]=useState(false)
  const changeSpec=(s?:Spec)=>{if(s)acceptanceChoice.set(team.id,s);else acceptanceChoice.delete(team.id);setSpec(s)}
  const chooseBudget=(n:number)=>{lengthChoice.set(team.id,n);setBudget(n)}
  const extended=!chat&&budget>0
  const canScan=local&&!value.trim()&&!chat&&!extended
  const wait=chat&&chatPending
  const textarea=useRef<HTMLTextAreaElement>(null)
  useEffect(()=>{const el=textarea.current;if(el){el.style.height='auto';el.style.height=Math.min(144,Math.max(el.scrollHeight,40))+'px'}},[value])
  const submit=async()=>{
    if(busy||wait)return
    if(local&&!canScan){settings();return}
    if(!value.trim()&&!canScan)return
    lock(true)
    try{
      await run(chat?'chat':'job',{prompt:canScan?'巡检项目目录，生成一份检查报告':value,member:chat?undefined:m?.id,extended,budget,acceptance:extended?acceptance:undefined,autoSearch:!chat&&!local&&autoSearch})
      allowSearch(false)
      if(extended&&acceptance&&acceptanceChoice.get(team.id)===acceptance)changeSpec()
      const latest=scratch.get(team.id)??texts
      if(latest[key]===value)setTexts({...latest,[key]:''})
    }catch{}finally{lock(false)}
  }
  const job=jobs.find(active)
  const sendLabel=canScan?'开始本地巡检':local?'连接模型':chat?'发送消息':'下达任务'
  return <div className="composerWrap">
    {job&&!chat&&<button className="runningBar" onClick={()=>showJob(job.id)}><span className="liveDot"/><b>进行中</b><span className="one grow">{job.title||job.prompt}</span><span>{job.steps.filter(x=>x.status==='done').length}/{job.steps.length}</span><ChevronRight size={14}/></button>}
    <form className={'composer '+(extended?'extended':'')} onSubmit={e=>{e.preventDefault();submit()}}>
      {extended&&<div className="budgetBox row">
        <span className="grow">{local?'连接模型即可执行长任务':m?'单人开发 · 验证失败最多自动修复两次':'最多 12 步 · 依赖交接 · 自动验证与修复'}</span>
        {!local&&<button type="button" className={'acceptanceButton'+(acceptance?' configured':'')} title={acceptance?.entry||'设置必须通过的测试'} onClick={()=>setDialog(true)} disabled={busy}><ClipboardCheck size={14}/>{acceptance?'已设验收':'交付验收'}</button>}
        <label>请求上限<select aria-label="长任务请求上限" value={budget} onChange={e=>chooseBudget(Number(e.target.value))}>{[12,24,36,60,96,120].map(n=><option value={n} key={n}>{n} 次</option>)}</select></label>
      </div>}
      {!local&&!chat&&<label className="searchConsent"><input type="checkbox" disabled={busy} checked={autoSearch} onChange={e=>allowSearch(e.target.checked)}/>仅本任务允许自动联网检索，检索词会发送给搜索服务</label>}
      <textarea ref={textarea} rows={1} aria-label={chat?'发送项目消息':'任务内容'} value={value} onKeyDown={sendOnEnter} maxLength={chat?6000:10000} onChange={e=>setTexts({...texts,[key]:e.target.value})}
        placeholder={chat?'跟 '+team.members[0].name+' 说点什么…':local?'给团队下达任务，或先试一次本地巡检…':'给'+(m?m.name:'团队')+'下达任务…'}/>
      <div className="row commandRow">
        <button type="button" className="toolLabel" title={chat?'切换到执行任务':'切换到只聊天'} onClick={()=>setChat(!chat)}>{chat?<MessageSquare/>:<Waypoints/>}{chat?'只聊天':'执行任务'}<ChevronDown size={13}/></button>
        {!chat&&<label className="toolLabel target"><Network/><span className="one">{m?.name||'自动分工'}</span><ChevronDown size={13}/><select value={m?.id||''} aria-label="选择执行者" onChange={e=>setTo(e.target.value)}><option value="">自动分工</option>{team.members.map(m=><option value={m.id} key={m.id}>{m.name} · {m.role}</option>)}</select></label>}
        {!chat&&<button type="button" aria-pressed={extended} className="toolLabel longToggle" title="长任务允许分阶段交接和自动修复，计入所选服务用量" onClick={()=>chooseBudget(extended?0:36)}><TimerReset/>长任务</button>}
        <span className="grow"/>
        {local&&<button className="text connect" type="button" onClick={settings}>连接模型</button>}
        <button title={sendLabel} aria-label={sendLabel} className={'send '+(canScan?'scan':'')} disabled={busy||wait||(!local&&!value.trim())}>{canScan?<><ScanLine size={16}/><span>本地巡检</span></>:<ArrowUp size={20} strokeWidth={2.5}/>}</button>
      </div>
    </form>
    {dialog&&<AcceptanceSettings initial={acceptance} onChange={changeSpec} close={()=>setDialog(false)}/>}
  </div>
}
type InspectorProps=Base&{desks:Desk[];selected?:Desk;enter:(id:string)=>void;edit:(id?:string)=>void;chats:Chat[];drafts:Draft[];files:()=>void;computer:(id:string)=>void;activity:()=>void}
export function Inspector(props:InspectorProps){
  const {desks,selected,jobs,enter,edit,showJob,drafts,files}=props
  if(selected)return <MemberDesk {...props} m={selected} key={selected.id}/>
  const events=jobs.flatMap(j=>j.events.map(e=>({...e,job:j.id}))).sort((a,b)=>b.time-a.time).slice(0,12)
  const awaiting=drafts.filter(d=>d.status==='pending').length
  const mixed=desks.some(m=>m.provider!==desks[0].provider||m.model!==desks[0].model)
  return <div className="roster">
    <section><div className="row sectionTitle"><h3>项目成员</h3><span className="count">{desks.length}</span><span className="grow"/><Icon label="添加成员" onClick={()=>edit()} disabled={desks.length>=8}><UserRoundPlus/></Icon></div>
      <div className="people">{desks.map(m=><div className="row personLine" key={m.id}><button className="person" onClick={()=>enter(m.id)}>
        <Avatar member={m}/><span className="grow">
          <strong className="one">{m.name}</strong>
          <small className="one">{m.status==='running'?m.activity:m.role}</small>
          {mixed&&<small className="one memberProvider" title={[providers[m.provider],m.model].filter(Boolean).join(' · ')}>
            {providers[m.provider]}{m.model&&' · '+m.model}
          </small>}
        </span>
        <Badge status={m.status}/><ChevronRight className="arrow" size={14}/>
      </button><Icon label={'编辑 '+m.name} onClick={()=>edit(m.id)}><PencilLine/></Icon></div>)}</div>
    </section>
    {!!awaiting&&<button className="pendingRow" onClick={files}><FolderSearch size={17}/>有 {awaiting} 份文件待审批 <ChevronRight size={15}/></button>}
    <section className="feed">
      <div className="row sectionTitle"><h3 className="grow">最近动态</h3><button className="text" onClick={props.activity}>全部动态<ChevronRight size={14}/></button></div>
      {!events.length?<div className="feedStart">
        <div className="row"><i className="liveDot"/><span>办公室已就绪</span></div>
        <p>点开一位成员的工位，查看工作进度或单独对话。</p>
      </div>:events.map(e=><button key={e.id} className="feedItem" onClick={()=>showJob(e.job)}>
        <div className="row"><strong className="one grow">{e.name}</strong><time>{clock(e.time)}</time></div><span>{e.text}</span>
      </button>)}
    </section>
  </div>
}
function MemberDesk({m,enter,edit,run,team,jobs,settings,showJob,chats,computer}:InspectorProps&{m:Desk}){
  const [tab,set]=useState<'work'|'chat'>('work')
  const [msg,update]=useState(()=>privateScratch.get(m.id)||'')
  const type=(s:string)=>{privateScratch.set(m.id,s);update(s)}
  const history=chats.filter(c=>c.thread===m.id)
  const busy=history.some(c=>c.pending)
  const steps=jobs.flatMap(job=>job.steps.filter(s=>s.member===m.id).reverse().map(s=>({job,s}))).sort((a,b)=>Number(b.s.status==='running')-Number(a.s.status==='running'))
  const local=m.provider==='local'
  return <div className="memberDesk">
    <div className="identity stack">
      <div className="row"><button className="text grow" onClick={()=>enter('')}><ArrowLeft size={16}/>项目成员</button><Icon label="编辑成员" onClick={()=>edit(m.id)}><Settings2/></Icon></div>
      <div className="row"><Avatar member={m} size={44}/><div className="grow"><h3 className="one">{m.name}</h3><div className="hint one">{m.role}</div></div><Badge status={m.status}/></div>
      <div className="providerLine"><button className="text" onClick={()=>computer(m.id)}><Monitor size={15}/>打开电脑<ArrowUpRight size={14}/></button><span className="one grow">{providers[m.provider]}{m.model&&' · '+m.model}</span><Icon label="修改执行方式" onClick={()=>edit(m.id)}><PencilLine/></Icon></div>
      <div className="tabs"><button className={tab==='work'?'current':''} onClick={()=>set('work')}><Monitor/>工作</button><button className={tab==='chat'?'current':''} onClick={()=>set('chat')}><MessageCircle/>私聊</button></div>
    </div>
    {tab==='work'?<div className="deskBody scroll">
      {!steps.length&&<div className="empty stack"><Monitor size={28}/><strong>工位空闲</strong><span>下达任务时可指定 {m.name} 执行，或选择自动分工。</span>{local&&<button className="btn" onClick={settings}>连接模型</button>}</div>}
      {steps.map(({s,job},i)=><details key={s.id} open={i===0||s.status==='running'} className="deskStep">
        <summary><div className="row"><strong className="grow">{stage[s.kind]}</strong><Badge status={s.status}/></div><div className="brief">{s.task}</div></summary>
        <div className="stack">
          <div className="terminal"><div><i/><i/><i/><span>{providers[s.provider]}</span></div>
            {job.events.filter(e=>e.member===m.id).slice(-6).map(e=><p key={e.id}>{clock(e.time)}　{e.text}</p>)}<p>› {s.activity}</p>
            {s.status==='running'&&s.preview&&<pre>{s.preview}</pre>}</div>
          {s.output&&<Rich text={s.output}/>}
          <Revision job={job} step={s} run={run}/>
          <button className="text" onClick={()=>showJob(job.id)}>查看完整任务<ArrowUpRight size={14}/></button>
        </div>
      </details>)}
    </div>:<>
      <div className="deskBody scroll"><ChatHistory member={m} team={team} items={history} run={run}/></div>
      <form className="privateSend" onSubmit={e=>{
        e.preventDefault()
        if(local){settings();return}
        if(!msg.trim()||busy)return
        run('chat',{member:m.id,prompt:msg}).then(()=>{if(privateScratch.get(m.id)===msg)type('')}).catch(()=>{})
      }}>
        {local?<button className="btn" type="button" onClick={settings}>连接模型后私聊</button>:<>
          <textarea rows={2} maxLength={6000} value={msg} placeholder={'私聊 '+m.name+'…'} onKeyDown={sendOnEnter} onChange={e=>type(e.target.value)}/>
          <div className="row"><small className="grow hint">私聊不会更改当前任务</small><button className="send" aria-label="发送私聊" disabled={!msg.trim()||busy}><ArrowUp size={18}/></button></div></>}
      </form>
    </>}
  </div>
}
