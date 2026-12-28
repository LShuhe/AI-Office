import {useState,type ReactNode} from 'react'
import {CornerUpLeft,PencilLine,Search,Trash2} from 'lucide-react'
import {labels,type Job,type Run} from './types'
import {Icon,Modal} from './ui'
import './history.css'

export function RemoveRecord({label,title,children,disabled,small,onConfirm}:{
  label:string;title:string;children:ReactNode;disabled?:boolean;small?:boolean;onConfirm:()=>Promise<unknown>
}){
  const [open,show]=useState(false)
  const [busy,lock]=useState(false)
  const close=()=>{if(!busy)show(false)}
  const remove=async()=>{
    if(busy)return
    lock(true)
    try{await onConfirm();show(false)}catch{}finally{lock(false)}
  }
  return <>
    {small?<Icon label={label} disabled={disabled} onClick={()=>show(true)}><Trash2/></Icon>:
      <button type="button" className="text deleteRecord" disabled={disabled} onClick={()=>show(true)}><Trash2 size={14}/>{label}</button>}
    {open&&<Modal title={title} close={close}>
      <div className="stack recordConfirmation">
        {children}
        <div className="row end"><button className="btn" disabled={busy} onClick={close}>取消</button>
          <button className="btn removeRecord" disabled={busy} onClick={remove}>确认删除</button></div>
      </div>
    </Modal>}
  </>
}

export function TaskTools({job:j,run,reuse,removed,pending,compact=false}:{
  job:Job;run:Run;reuse:(prompt:string)=>void;removed:()=>void;pending:number;compact?:boolean
}){
  const [editing,edit]=useState(false)
  const [busy,lock]=useState(false)
  const name=j.title||j.prompt
  const rename=()=>edit(true)
  const repeat=()=>reuse(j.prompt)
  const canRemove=['done','cancelled'].includes(j.status)
  return <div className={'row taskTools'+(compact?' compactTools':'')}>
    {compact?<Icon label="重命名任务" onClick={rename}><PencilLine/></Icon>:
      <button className="text" onClick={rename}><PencilLine size={14}/>重命名任务</button>}
    {compact?<Icon label="复用指令" onClick={repeat}><CornerUpLeft/></Icon>:
      <button className="text" title="填入任务框，不会自动发送" onClick={repeat}><CornerUpLeft size={14}/>复用指令</button>}
    {canRemove&&<RemoveRecord small={compact} label="删除任务" title="删除这项任务？"
      onConfirm={async()=>{await run('job.remove',{job:j.id,confirm:true});removed()}}>
      <strong className="recordName">{name}</strong>
      <span>此操作不可撤销。任务及其草稿、终端记录和自动提炼的经验会一起删除。已写入的项目文件、备份和手动笔记会保留。</span>
      {pending>0&&<strong className="danger">还有 {pending} 份待审批草稿，删除后将无法写入。</strong>}
    </RemoveRecord>}
    {editing&&<Modal title="重命名任务" close={()=>edit(false)}>
      <form className="stack" onSubmit={async e=>{
        e.preventDefault()
        if(busy)return
        const title=String(new FormData(e.currentTarget).get('title')||'')
        lock(true)
        try{await run('job.rename',{job:j.id,title});edit(false)}catch{}finally{lock(false)}
      }}>
        <label className="field">任务标题<input name="title" autoFocus required maxLength={120}
          defaultValue={name.split(/\r?\n/)[0].slice(0,120)}/></label>
        <small>仅更改显示名称。原始指令、任务进度和交付内容保持不变。</small>
        <div className="row end"><button type="button" className="btn" onClick={()=>edit(false)}>取消</button>
          <button className="btn primary" disabled={busy}>保存标题</button></div>
      </form>
    </Modal>}
  </div>
}

export function RecordSearch({label,query,setQuery}:{
  label:string;query:string;setQuery:(value:string)=>void
}){
  return <label className="recordSearch grow"><Search size={15}/>
    <input type="search" aria-label={label} value={query} onChange={e=>setQuery(e.target.value)}
      placeholder={label} onKeyDown={e=>{
        if(e.key==='Escape'&&query&&!e.nativeEvent.isComposing){e.stopPropagation();setQuery('')}
      }}/>
  </label>
}

export function TaskFilters({query,setQuery,status,setStatus}:{
  query:string;setQuery:(q:string)=>void;status:string;setStatus:(status:string)=>void
}){
  return <div className="row taskFilters">
    <RecordSearch label="搜索标题、指令或成员" query={query} setQuery={setQuery}/>
    <select aria-label="按状态筛选任务" value={status} onChange={e=>setStatus(e.target.value)}>
      <option value="">全部状态</option>
      {['running','queued','paused','error','pending','done','cancelled'].map(x=><option key={x} value={x}>{labels[x]}</option>)}
    </select>
  </div>
}
