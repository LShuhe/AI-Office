import {useState,type FormEvent} from 'react'
import {Trash2} from 'lucide-react'
import type {Team,Member,Run,Provider} from './types'
import {providers} from './types'
import {Avatar} from './ui'
import {Notebook} from './Notes'

type Props={team:Team;run:Run;close:()=>void}
const colors=['#e7b76b','#baa9df','#91b7df','#96c6ad','#f1a186','#8cc9d0','#beae92','#deb3cc']
export function MemberForm({team:t,run,member:m,close}:Props&{member?:Member}){
  const [color,setColor]=useState(m?.color??colors.find(c=>!t.members.some(x=>x.color===c))??colors[0])
  const [provider,setProvider]=useState<Provider>(m?.provider??t.members[0].provider)
  const [confirm,setConfirm]=useState(false)
  const [paid,setPaid]=useState(false)
  const manager=m?.id===t.members[0].id
  const api=provider==='deepseek'||provider==='compatible'
  const save=(e:FormEvent<HTMLFormElement>)=>{
    e.preventDefault()
    const form=new FormData(e.currentTarget)
    run('member.save',{...Object.fromEntries(form),member:m?.id,review:form.has('review'),color,provider}).then(close).catch(()=>{})
  }
  return <form className="stack" onSubmit={save}>
    <div className="row">
      <Avatar member={{...(m||t.members[0]),color}} size={52}/>
      <div className="swatches">{colors.map(c=><button type="button" key={c} aria-label={'颜色 '+c} aria-pressed={c===color} style={{background:c}} onClick={()=>setColor(c)}/>)}</div>
    </div>
    <div className="row"><label className="field grow">名字<input name="name" defaultValue={m?.name} maxLength={24} required placeholder="成员姓名"/></label>
    <label className="field grow">岗位<input name="role" defaultValue={m?.role} maxLength={40} required placeholder="例如，需求分析师"/></label></div>
    <div className="row">
      <label className="field grow">执行方式<select value={provider} onChange={e=>{setProvider(e.target.value as Provider);setPaid(false)}}>{Object.entries(providers).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
      <label className="field grow">模型名称<input key={provider} name="model" disabled={provider==='local'} defaultValue={provider===m?.provider?m.model:''} placeholder="沿用默认模型"/></label>
    </div>
    {api&&<label className="check"><input type="checkbox" required checked={paid} onChange={e=>setPaid(e.target.checked)}/>此接口由「模型与账号」配置，我了解调用可能按量付费。</label>}
    <label className="field">岗位说明<textarea name="instructions" rows={4} maxLength={3000} defaultValue={m?.instructions} placeholder="写下这个成员的职责、工作方式和交付标准。"/></label>
    {manager?<div className="hint">首位成员负责拆分任务和汇总团队成果。</div>:<label className="check"><input type="checkbox" name="review" disabled={t.members.some(x=>x.review&&x.id!==m?.id)} defaultChecked={m?.review}/>担任专职评审，最多一人，可要求执行者返工。</label>}
    {confirm&&<div className="notice">移除成员后保留已有任务和私聊，可在「会话 → 私聊记录」回看或删除问答。</div>}
    <div className="row">
      {m&&!manager&&<button className="btn danger" type="button" onClick={()=>confirm?run('member.remove',{member:m.id}).then(close).catch(()=>{}):setConfirm(true)}><Trash2 size={15}/>{confirm?'确认移除':'移除成员'}</button>}
      <span className="grow"/><button type="button" className="btn" onClick={close}>取消</button><button className="btn primary">{m?'保存成员':'添加成员'}</button>
    </div>
  </form>
}
export function MemoryForm({team:t,run,close}:Props){
  const [memory,set]=useState(t.memory)
  return <div className="stack"><form className="stack" onSubmit={e=>{e.preventDefault();run('memory',{memory}).then(close).catch(()=>{})}}>
    <span className="muted">仅供「{t.name}」的成员共享。此处的内容会随模型请求发送，适合记录长期目标、约定和已经确定的决定。</span>
    <textarea aria-label="项目长期记忆" autoFocus value={memory} onChange={e=>set(e.target.value)} rows={6} maxLength={4000} placeholder="例如，所有文档使用简体中文，交付报告需注明资料来源。"/>
    <div className="row"><span className="grow hint">{memory.length} / 4000</span><button className="btn primary">保存记忆</button></div>
  </form><Notebook team={t} run={run}/></div>
}
