import {useState} from 'react'
import {ArrowRight, ClipboardCheck, MessagesSquare, ShieldAlert, Users} from 'lucide-react'
import {active,clock,providers,type Team,type Job,type Step,type Permission,type Run,type Usage} from './types'
import './collaboration.css'

const toolTitle={shell:'系统终端',git:'本地 Git',blender:'Blender',web:'联网搜索'}
const hint={
  shell:'使用本机用户权限运行完整命令，可访问项目外的文件、改动系统或联网。请读完命令再批准。',
  git:'直接操作磁盘上的仓库，可能运行本地 Git 钩子。确认仓库可信、分支和文件正确后再批准。',
  blender:'将用本机 Blender 打开场景，渲染会在项目中新建预览目录。请只打开可信的场景。',
  web:'会把下方检索词发送给搜索服务，并将搜索结果提供给本次任务的模型。'
}
function Decision({team,ticket:p,run}:{team:Team;ticket:Permission;run:Run}){
  const [busy,setBusy]=useState(false)
  const sharing=p.phase==='share'
  const decide=async(allow:boolean)=>{
    if(busy)return
    setBusy(true)
    try{await run('tool.decide',{job:p.job,id:p.id,allow})}catch{}finally{setBusy(false)}
  }
  return <section className="panel stack ticket" aria-label={toolTitle[p.spec.tool]+'授权'}>
    <div className="row"><ShieldAlert size={18}/><strong className="grow">{p.name} · {sharing?'确认是否分享结果':toolTitle[p.spec.tool]+'请求'}</strong></div>
    <small>{sharing?'操作已结束。下方输出经你确认后才会发送给 '+providers[p.provider]+(p.model?' / '+p.model:'')+'，也可能出现在团队交付中。':hint[p.spec.tool]}</small>
    {p.spec.tool!=='web'&&<small className="path">工作目录　{team.root}</small>}
    {!sharing&&p.spec.strategy==='clean'&&<small>这是一次合并请求。预检通过后，分叉的本地分支可能产生新的合并提交。</small>}
    <pre className="source" dir="ltr">{p.spec.command||JSON.stringify(p.spec,null,2)}</pre>
    {sharing&&<pre className="source" dir="ltr">{p.output}</pre>}
    <div className="row"><button className="btn small" disabled={busy} onClick={()=>decide(false)}>{sharing?'不分享':'拒绝'}</button>
      <button className="btn primary small" disabled={busy} onClick={()=>decide(true)}>{sharing?'把结果发给模型':p.spec.tool==='web'?'仅允许本次搜索':'仅执行这一次'}</button></div>
  </section>
}

export function Collaboration({job:j,team,permissions,run}:{job:Job;team:Team;permissions:Permission[];run:Run}){
  const discussions=j.steps.flatMap(s=>s.discussions??[]).sort((a,b)=>a.time-b.time)
  return <>
    {permissions.filter(p=>p.job===j.id).map(p=><Decision key={p.id} ticket={p} team={team} run={run}/>)}
    {!!j.moves?.length&&<section className="panel stack exchanges">
      <div className="row"><Users size={16}/><h3>分工变更</h3><span className="count">{j.moves.length}</span></div>
      {j.moves.map((move,i)=><article key={i}>
        <div className="row"><b>{move.ref} · {move.from}</b><ArrowRight size={14}/><b>{move.to}</b><small>{clock(move.time)} · {move.actor}</small></div>
        {move.request&&<small className="path">遇到阻塞　{move.request}</small>}
        <div className="path">{move.reason}</div>
        {!!move.added?.length&&<small>新增前置步骤　{move.added.join('、')}</small>}
      </article>)}
    </section>}
    {!!discussions.length&&<section className="panel stack exchanges">
      <div className="row"><MessagesSquare size={16}/><h3>成员讨论</h3><span className="count">{discussions.length}</span></div>
      {discussions.map(d=><article key={d.id}>
        <div className="row"><b>{d.from.name} → {d.to.name}</b><small>{clock(d.time)} · {d.judge?'分歧裁定':'咨询'}</small></div>
        <div className="path">{d.question}</div>
        {d.position&&<div className="path"><b>{d.from.name}</b>　{d.position}</div>}
        {d.reply&&<div className="path"><b>{d.to.name} · {providers[d.to.provider]}</b>　{d.reply}</div>}
        {d.judge&&d.decision&&<div className="path verdict"><b>{d.judge.name} 裁定</b>　{d.decision}</div>}
      </article>)}
    </section>}
  </>
}

export function Handoff({step:s}:{step:Step}){
  if(!s.deliverable&&!s.handoff&&!s.received?.length)return null
  return <div className="stepReceipt">
    {s.deliverable&&<div className="path"><b>交付要求</b>　{s.deliverable}</div>}
    {s.received?.map(r=><div key={r.ref} className="path"><b>收到 {r.name} · {r.ref}</b>　报告{r.files.length?'、'+r.files.join('、'):''}</div>)}
    {s.handoff&&<div className="path"><b>交给下游</b>　{s.handoff}</div>}
  </div>
}

export function Transfer({team,job:j,step:s,run}:{team:Team;job:Job;step:Step;run:Run}){
  const [busy,lock]=useState(false)
  const members=team.members.slice(1).filter(m=>m.id!==s.member&&!m.review)
  if(!active(j)||j.inspection||j.mode!=='auto'||s.kind!=='work'||!['running','queued'].includes(s.status)||!members.length)return null
  return <details className="transfer">
    <summary>改派给其他成员</summary>
    <form className="stack" onSubmit={async e=>{
      e.preventDefault()
      const data=new FormData(e.currentTarget)
      lock(true)
      try{await run('control',{cmd:'transfer',job:j.id,step:s.id,member:data.get('member'),note:data.get('note')})}catch{}finally{lock(false)}
    }}>
      <small>中断原成员当前请求，保留已暂存文件和依赖。新成员可能使用不同模型，已执行的本机操作不会回滚。</small>
      <select aria-label="新负责人" name="member">{members.map(m=><option key={m.id} value={m.id}>{m.name} · {m.role} · {providers[m.provider]}</option>)}</select>
      <textarea aria-label="交接说明" name="note" maxLength={2200} rows={2} placeholder="交接时需要注意什么（可选）"/>
      <button className="btn small" disabled={busy}>确认改派</button>
    </form>
  </details>
}

const num=(n:number)=>n.toLocaleString()
export function UsageDetails({rows,calls=rows.length,legacy=0}:{rows:Usage[];calls?:number;legacy?:number}){
  const grouped=new Map<string,Usage>()
  let total=0,guesses=0,covered=0
  for(const row of rows){
    const key=JSON.stringify([row.member,row.provider,row.model])
    const prev=grouped.get(key)
    if(prev){
      for(const field of ['reported','estimated','input','output','estimateIn','estimateOut'] as const)prev[field]+=row[field]
    }else grouped.set(key,{...row})
    total+=row.input+row.output
    guesses+=row.estimateIn+row.estimateOut
    covered+=row.reported+row.estimated
  }
  if(!calls)return null
  return <details className="usageDetail">
    <summary><ClipboardCheck size={14}/> Token 明细 · 已报告 {num(Math.max(total,legacy))}{guesses>0?' · 另估算约 '+num(guesses):''}{calls>covered?' · '+(calls-covered)+' 次无明细':''}</summary>
    <div className="stack">
      {[...grouped].map(([key,r])=><div key={key} className="usageRow">
        <strong className="path">{r.name} · {providers[r.provider]}{r.model?' / '+r.model:''}</strong>
        <small>{r.reported+r.estimated} 次</small>
        <span>{r.reported>0&&'报告输入 '+num(r.input)+' / 输出 '+num(r.output)}{r.estimated>0&&'　估算输入 '+num(r.estimateIn)+' / 输出 '+num(r.estimateOut)}</span>
      </div>)}
      <small>服务未返回用量时按请求和回复的文本长度估算，未包含隐藏开销。中断、进行中和旧记录可能缺少明细。数字不能直接换算成费用。</small>
    </div>
  </details>
}
