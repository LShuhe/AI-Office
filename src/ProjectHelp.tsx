import {useEffect,useState} from 'react'
import {ChevronRight,Search} from 'lucide-react'
import {dateLabel,type Job} from './types'

type Shortcut={key:string;label:string;perform:()=>void}
export function useShortcuts(items:Shortcut[]){
  useEffect(()=>{
    const handler=(e:KeyboardEvent)=>{
      if(e.defaultPrevented||e.isComposing||e.repeat||e.altKey||e.ctrlKey||e.metaKey||document.querySelector('dialog[open]'))return
      if(e.target instanceof Element&&e.target.closest('input,textarea,select,[contenteditable="true"]'))return
      const item=items.find(item=>item.key===e.key.toUpperCase())
      if(item){e.preventDefault();item.perform()}
    }
    window.addEventListener('keydown',handler)
    return ()=>window.removeEventListener('keydown',handler)
  })
}
export function Help({items}:{items:Shortcut[]}){
  return <div className="stack">
    <p className="notice">在项目名旁点「···」可以改名、归档或删除。先用「本地巡检」检查文件，连接模型后即可用自然语言派任务。</p>
    <div className="helpCommands">{items.map(x=><button className="row" key={x.key} onClick={x.perform}>
      <span className="grow">{x.label}</span><kbd>{x.key}</kbd>
    </button>)}</div>
    <small>按 ? 打开帮助，Esc 关闭弹窗或退出成员详情。输入文字时这些快捷键不会生效。</small>
  </div>
}

export function Activity({jobs,open}:{jobs:Job[];open:(id:string)=>void}){
  const [search,query]=useState('')
  const [person,filter]=useState('')
  const [limit,more]=useState(50)
  const events=jobs.flatMap(job=>job.events.map(e=>({...e,job:job.id,title:job.title||job.prompt}))).sort((a,b)=>b.time-a.time)
  const authors=new Map(events.map(e=>[e.member||'system',e.name]))
  const term=search.trim().toLowerCase()
  const rows=events.filter(e=>(!person||person===(e.member||'system'))&&[e.name,e.title,e.text].join(' ').toLowerCase().includes(term))
  return <div className="stack projectList">
    <div className="row"><label className="grow projectSearch"><Search size={16}/>
      <input type="search" aria-label="搜索活动" placeholder="搜索任务、成员或操作" value={search} autoFocus onChange={e=>query(e.target.value)}/>
    </label>
    <select aria-label="筛选活动成员" value={person} onChange={e=>filter(e.target.value)}>
      <option value="">全部成员</option>
      {[...authors].map(([key,name])=><option value={key} key={key}>{name}</option>)}
    </select></div>
    {!rows.length?<p className="notice">{events.length?'没有匹配的活动。':'项目里还没有活动。发起一项任务后，成员的操作会出现在这里。'}</p>:
    <><small>找到 {rows.length} 条活动 · 每项任务最多保留最近 150 条</small>
      <div>{rows.slice(0,limit).map(e=><button key={e.id} className="activityItem row" onClick={()=>open(e.job)}>
        <div className="grow"><div className="row"><b>{e.name}</b><small>{dateLabel(e.time)}</small></div>
        <span className="path">{e.text}</span><small className="one">{e.title}</small></div><ChevronRight size={15}/>
      </button>)}</div>
      {rows.length>limit&&<button className="btn small" onClick={()=>more(limit+50)}>显示更多活动</button>}</>}
  </div>
}
