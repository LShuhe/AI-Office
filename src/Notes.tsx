import {useState} from 'react'
import {Bookmark,BookOpenCheck,Plus,Trash2,PenLine} from 'lucide-react'
import type {Job, Note, Run, Step, Team} from './types'
import {dateLabel} from './types'

type Shared={team:Team;run:Run}
type Fields=Shared&{note?:Note;job?:Job;step?:Step;close:()=>void}
function Editor({team,run,note,job,step,close}:Fields){
  const [title,name]=useState(note?.title??(step?.task||job?.prompt||'').replace(/\s+/g,' ').slice(0,64))
  const original=note?.text??step?.output??job?.result??''
  const [text,update]=useState(original.slice(0,2000))
  const [busy,lock]=useState(false)
  const personal=note?.member??step?.member??''
  const available=!personal||team.members.some(m=>m.id===personal)
  const [member,assign]=useState(available?personal:'missing')
  return <form className="noteEditor stack panel" onSubmit={async e=>{
    e.preventDefault()
    if(busy)return
    lock(true)
    try{
      await run('note.save',{id:note?.id,member,title,text,job:job?.id,step:step?.id})
      close()
    }catch{}finally{lock(false)}
  }}>
    <label className="field">笔记标题<input required maxLength={64} value={title} onChange={e=>name(e.target.value)} placeholder="例如，计分规则"/></label>
    <label className="field">提供给<select value={member} onChange={e=>assign(e.target.value)}>
      {!available&&<option value="missing" disabled>原成员已离开，请重新选择</option>}
      <option value="">团队共享</option>
      {team.members.map(m=><option key={m.id} value={m.id}>只提供给 {m.name}</option>)}
    </select></label>
    <label className="field">笔记内容<textarea value={text} onChange={e=>update(e.target.value)} required maxLength={2000} rows={5} placeholder="留下需要在后续任务中沿用的决定或约定。"/></label>
    <div className="hint">{note?.auto?'保存后将转为手动笔记，返工时保留你的编辑。':''}{original.length>2000?'原结果超过 2000 字符，已取开头部分，请先整理。':''}笔记会随相关请求发送给所选成员的模型，成员交付的内容可能由其他人评审。请勿保存密钥。</div>
    <div className="row"><small className="grow">{text.length} / 2000</small><button className="btn small" type="button" onClick={close}>取消</button><button className="btn primary small" disabled={busy||!title.trim()||!text.trim()||member==='missing'}>保存笔记</button></div>
  </form>
}
export function SaveResult({team,run,job,step}:Shared&{job:Job;step?:Step}){
  const [editing,edit]=useState(false)
  const note=team.notes?.find(n=>!n.auto&&n.source?.job===job.id&&n.source?.step===step?.id&&n.source?.revision===job.revision)
  if(editing)return <Editor team={team} run={run} job={job} step={step} note={note} close={()=>edit(false)}/>
  return <button className="text pin" onClick={()=>edit(true)}>{note?<BookOpenCheck size={14}/>:<Bookmark size={14}/>}{note?'已存为笔记 · 编辑':'存为工作笔记'}</button>
}
export function Notebook({team,run}:Shared){
  const [editing,edit]=useState<string>()
  const [removing,remove]=useState('')
  const [query,search]=useState('')
  const [scope,filter]=useState('')
  const notes=team.notes??[]
  const enabled=team.autoMemory!==false
  const manual=notes.filter(n=>!n.auto).length
  const view=scope||(manual?'manual':'all')
  const needle=query.trim().toLowerCase()
  const filtered=notes.filter(n=>{
    if(view==='manual'&&n.auto||view==='auto'&&!n.auto||view==='off'&&!n.disabled)return false
    return [n.title,n.text,n.source?.job,team.members.find(m=>m.id===n.member)?.name].join(' ').toLowerCase().includes(needle)
  })
  return <section className="stack notebook">
    <div className="row"><h3>工作笔记</h3><span className="count">{notes.length}</span><span className="grow"/><button className="btn small" disabled={editing!==undefined} onClick={()=>edit('')}><Plus size={14}/>新建笔记</button></div>
    {editing===undefined?<><label className="row">
      <input type="checkbox" checked={enabled} onChange={e=>run('note.settings',{enabled:e.target.checked}).catch(()=>{})}/>
      自动整理本团队的经验
    </label>
    <span className="hint">在本机从完成的任务中提炼验证记录和建议，保留最近 40 条。关闭后暂停新增和引用自动经验。每次最多向成员所用的模型提供 4 条笔记节选，团队共享内容可能发给不同模型。</span>
    {!!notes.length&&<>
      <input type="search" placeholder="搜索标题、内容、成员或任务编号" aria-label="搜索工作笔记" value={query} onChange={e=>search(e.target.value)}/>
      <select aria-label="筛选工作笔记" value={view} onChange={e=>{filter(e.target.value);remove('')}}>
        <option value="all">全部 · {notes.length}</option>
        <option value="manual">手动笔记 · {manual}</option>
        <option value="auto">自动经验 · {notes.length-manual}</option>
        <option value="off">单独停用 · {notes.filter(n=>n.disabled).length}</option>
      </select>
      {!filtered.length&&<small>当前范围内没有匹配的笔记。</small>}
    </>}
    {filtered.map(n=><article key={n.id} className="memo panel">
      <div className="row"><strong className="grow path">{n.title}</strong>
        <button className="text" aria-label={(n.disabled?'启用笔记 ':'停用笔记 ')+n.title} onClick={()=>{
          run('note.save',{id:n.id,disabled:!n.disabled}).catch(()=>{})
        }}>{n.disabled?'启用':'停用'}</button>
        <button className="icon" aria-label={'编辑笔记 '+n.title} onClick={()=>{edit(n.id);remove('')}}><PenLine/></button>
        <button className={removing===n.id?'btn small danger':'icon'} aria-label={'删除笔记 '+n.title} onClick={()=>{
          if(removing!==n.id)return remove(n.id)
          run('note.remove',{id:n.id}).then(()=>remove('')).catch(()=>{})
        }}>{removing===n.id?'确认删除':<Trash2/>}</button>
      </div>
      <small>{n.auto?'自动经验':'手动笔记'} · {n.member?team.members.find(m=>m.id===n.member)?.name??'原成员已离开':'团队共享'} · {dateLabel(n.updated)}
        {n.disabled?' · 已停用':n.auto&&!enabled?' · 自动引用已关闭':''}</small>
      {n.source&&<div><small className="path" title={n.source.job}>来源任务 {n.source.job.slice(0,8)} · 第 {n.source.revision+1} 版{n.source.step?' · 步骤 '+n.source.step.slice(0,8):''}</small></div>}
      <p className="path">{n.text}</p>
    </article>)}</>:<Editor key={editing} team={team} run={run} note={notes.find(n=>n.id===editing)} close={()=>edit(undefined)}/>}
  </section>
}
