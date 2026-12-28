import {useState,type FormEvent} from 'react'
import {Archive,ArrowLeft,ArrowRight,Check,ChevronRight,Copy,FlaskConical,FolderOpen,FolderPlus,MoreHorizontal,Plus,Search,Trash2,Undo2} from 'lucide-react'
import {active,type Run,type State,type Team} from './types'
import {CopyText,Icon,Modal,TeamMark} from './ui'
import './projects.css'

type View='create'|'folder'|'projects'|'edit'|'duplicate'
export type ProjectView={view:View;id?:string;initialFolder?:string}
export type Manage=(view:View,id?:string,initialFolder?:string)=>void
type Base={state:State;run:Run;select:(id:string)=>void;manage:Manage}

function Example({run,open}:{run:Run;open:(id:string)=>void}){
  const [busy,lock]=useState(false)
  return <button type="button" className="btn" disabled={busy} onClick={async()=>{
    lock(true)
    try{open((await run('team.example')).id)}catch{}finally{lock(false)}
  }}><FlaskConical size={16}/>体验示例项目</button>
}

export async function openFolder(manage:Manage){
  if(!window.officeDesktop){manage('folder');return}
  try{
    const folder=await window.officeDesktop.pickFolder()
    if(folder)manage('folder',undefined,folder)
  }catch{manage('folder')}
}

export function StartProjects({state,run,select,manage}:Base){
  const examples=state.teams.filter(x=>x.legacyExample).length
  return <main className="startProjects scroll">
    <div className="startHeader row"><img src="/mark.svg" width="32" height="32" alt=""/><b>AI Office</b><span className="grow"/>
      {!!state.teams.length&&<button className="btn small" onClick={()=>manage('projects')}><Archive size={15}/>项目归档 · {state.teams.length}</button>}
    </div>
    <div className="projectStartContent">
      <h1>从一个项目开始</h1>
      <p>每个项目都有自己的文件夹、成员、任务和对话。</p>
      <div className="startChoices">
        <button onClick={()=>manage('create')}><span><FolderPlus/></span>
          <strong>新建项目</strong><small>给新想法创建独立的工作目录</small><ArrowRight size={17}/></button>
        <button onClick={()=>openFolder(manage)}><span><FolderOpen/></span>
          <strong>打开本地文件夹</strong><small>用已有文件开始，不移动原目录</small><ArrowRight size={17}/></button>
      </div>
      <div className="startDemo row"><Example run={run} open={select}/><small>使用本地样例，不需要模型账号</small></div>
      {!!state.teams.length&&<button className="startArchive" onClick={()=>manage('projects')}><Archive size={15}/>
        {examples?'旧版示例 · '+examples+' 个':'查看已归档项目'}<ChevronRight size={14}/></button>}
    </div>
  </main>
}

function ProjectList({state,run,manage,open}:{open:(id:string)=>void}&Omit<Base,'select'>){
  const [search,query]=useState('')
  const [filter,show]=useState('all')
  const list=state.teams.filter(t=>[t.name,t.description,t.root].join(' ').toLowerCase().includes(search.trim().toLowerCase()))
  const sections=[
    {id:'active',name:'在用项目',items:list.filter(t=>!t.archived)},
    {id:'archive',name:'已归档',items:list.filter(t=>t.archived&&!t.legacyExample)},
    {id:'example',name:'旧版示例',items:list.filter(t=>t.archived&&t.legacyExample)}
  ].filter(group=>group.items.length&&(filter==='all'||filter===group.id))
  return <div className="stack projectList">
    <div className="row">
      <label className="grow projectSearch"><Search size={16}/><input type="search" aria-label="搜索项目" autoFocus value={search} onChange={e=>query(e.target.value)} placeholder="搜索项目名称、描述或目录"/></label>
      <select aria-label="项目筛选" value={filter} onChange={e=>show(e.target.value)}><option value="all">全部项目</option><option value="active">在用项目</option><option value="archive">已归档</option><option value="example">旧版示例</option></select>
    </div>
    {sections.map(group=><section key={group.id}>
      <div className="row"><h3>{group.name}</h3><span className="count">{group.items.length}</span></div>
      {group.items.map(x=><div key={x.id} className="row manageRow">
        <button type="button" className="grow row" title={x.root} onClick={()=>x.archived?manage('edit',x.id):open(x.id)}>
          <TeamMark team={x}/><div className="grow"><b className="one">{x.name}</b>
            <small className="one">{x.description||x.root}</small>
            <small>{x.members.length} 位成员 · {state.jobs.filter(j=>j.team===x.id).length} 项任务</small>
          </div>
        </button>
        {x.archived&&<button className="btn small" onClick={()=>run('team.edit',{team:x.id,archived:false}).then(()=>open(x.id)).catch(()=>{})}><Undo2 size={14}/>恢复</button>}
        <Icon label={'管理项目 '+x.name} onClick={()=>manage('edit',x.id)}><MoreHorizontal/></Icon>
      </div>)}
    </section>)}
    {!sections.length&&<div className="notice">没有匹配的项目。</div>}
    <div className="row actions"><Example run={run} open={open}/>
      <button className="btn" onClick={()=>openFolder(manage)}><FolderOpen size={16}/>打开本地文件夹</button>
      <button className="btn primary" onClick={()=>manage('create')}><Plus size={16}/>新建项目</button>
    </div>
  </div>
}

const folderName=(folder:string)=>folder.split(/[\\/]/).filter(Boolean).at(-1)?.slice(0,40)||''
type FormProps=Omit<Base,'select'>&{target?:Team;dialog:ProjectView;open:(id:string)=>void;close:()=>void}
function ProjectForm({state,run,manage,target:t,dialog,open,close}:FormProps){
  const edit=dialog.view==='edit'&&t
  const [name,rename]=useState(edit?t.name:dialog.view==='duplicate'&&t?t.name.slice(0,35)+' 副本':folderName(dialog.initialFolder||''))
  const [description,describe]=useState(edit?t.description||'':'')
  const [copy,choose]=useState(dialog.view==='duplicate'?t?.id||'':'')
  const [folder,setFolder]=useState(dialog.initialFolder||'')
  const [busy,lock]=useState(false)
  const [remove,confirm]=useState(false)
  const [typed,setTyped]=useState('')
  const jobs=state.jobs.filter(j=>j.team===t?.id)
  const chats=state.chats.filter(c=>c.team===t?.id)
  const pending=state.drafts.filter(d=>d.team===t?.id&&d.status==='pending').length
  const live=jobs.some(active)||chats.some(c=>c.pending)||state.terminals.some(r=>r.team===t?.id&&r.status==='running')
  const act=async(action:string,data:Record<string,unknown>,go=false)=>{
    if(busy)return
    lock(true)
    try{
      const result=await run(action,data)
      if(go)open(result.id)
      else close()
    }catch{}finally{lock(false)}
  }
  const save=(e:FormEvent<HTMLFormElement>)=>{
    e.preventDefault()
    if(edit)return act('team.edit',{team:t.id,name,description})
    const kind=new FormData(e.currentTarget).get('kind')
    return act('team.create',{name,description,folder,kind,copy},true)
  }
  const browse=async()=>{
    const path=await window.officeDesktop?.pickFolder()
    if(path){
      if(!name.trim()||name===folderName(folder))rename(folderName(path))
      setFolder(path)
    }
  }
  if(remove&&t)return <div className="stack removeProject">
    <button className="text" onClick={()=>confirm(false)}><ArrowLeft size={14}/>返回项目设置</button>
    <h2 className="path">删除「{t.name}」？</h2>
    <p>将永久移除工作台内的 {jobs.length} 项任务、{chats.length} 轮对话、{pending} 份待审批草稿，以及成员配置、笔记和其他历史记录。</p>
    <div className="notice">磁盘上的项目文件和备份会保留。若只是暂时不用，建议归档。</div>
    <div className="row"><span className="hint grow path">{t.root}</span><CopyText text={t.root}/></div>
    <label className="field">输入项目名称以确认删除<input autoComplete="off" value={typed} onChange={e=>setTyped(e.target.value)} placeholder={t.name}/></label>
    <div className="row end"><button className="btn" onClick={()=>confirm(false)}>取消</button>
      <button className="btn destroy" disabled={busy||typed!==t.name||live} onClick={()=>act('team.remove',{team:t.id,confirm:typed})}><Trash2 size={15}/>确认删除项目</button></div>
  </div>
  return <form className="stack projectForm" onSubmit={save}>
    {edit&&<button type="button" className="text" onClick={()=>manage('projects')}><ArrowLeft size={14}/>全部项目和归档</button>}
    <label className="field">项目名称<input autoFocus value={name} onChange={e=>rename(e.target.value)} placeholder="例如，产品调研" required maxLength={40}/></label>
    <label className="field">项目描述<textarea rows={2} maxLength={400} placeholder="选填，帮助你识别和搜索项目" value={description} onChange={e=>describe(e.target.value)}/></label>
    {edit?<div className="projectMeta">
      <div className="row"><TeamMark team={t}/><span className="grow">{t.members.length} 位成员 · {jobs.length} 项任务 · {pending} 份待审批草稿</span></div>
      <div className="row"><span className="hint grow path">{t.root}</span><CopyText text={t.root}/></div>
    </div>:<>
      <div className="row">
        <label className="field grow">项目类型<select name="kind" defaultValue="custom"><option value="custom">通用协作</option><option value="software">软件开发</option><option value="research">调研分析</option><option value="writing">内容创作</option><option value="design">产品设计</option></select></label>
        <label className="field grow">成员配置<select value={copy} onChange={e=>choose(e.target.value)}><option value="">按项目类型创建</option>{state.teams.map(x=><option key={x.id} value={x.id}>沿用 {x.name}</option>)}</select></label>
      </div>
      {copy&&<small>只复制成员、岗位和模型设置。文件、记忆、对话和任务都保持独立。</small>}
      <div className="field"><label htmlFor="folder">项目文件夹</label><div className="row">
        <input id="folder" required={dialog.view==='folder'} value={folder} placeholder={dialog.view==='folder'?'输入现有文件夹的完整路径':'留空则自动创建独立目录'} onChange={e=>setFolder(e.target.value)} onBlur={()=>{if(!name.trim())rename(folderName(folder))}}/>
        {window.officeDesktop&&<button type="button" className="btn" onClick={browse}><FolderOpen size={15}/>浏览</button>}
      </div><span className="hint">连接模型后，项目目录摘要与按需读取的内容会发给所选服务。请选择允许共享的目录。</span></div>
    </>}
    <div className="row end"><button type="button" className="btn" onClick={close}>取消</button><button className="btn primary" disabled={busy||!name.trim()}>{edit?<><Check size={15}/>保存修改</>:'创建项目'}</button></div>
    {edit&&<div className="projectActions">
      <div className="row actions">
        <button className="btn small" type="button" onClick={()=>manage('duplicate',t.id)}><Copy size={15}/>复用成员</button>
        <button className="btn small" type="button" disabled={busy||live} onClick={()=>act('team.edit',{team:t.id,archived:!t.archived},t.archived)}>{t.archived?<><Undo2 size={15}/>恢复项目</>:<><Archive size={15}/>归档项目</>}</button>
        <button className="btn small danger" type="button" disabled={busy||live} onClick={()=>confirm(true)}><Trash2 size={15}/>删除项目</button>
      </div>
      <small>{live?'请先暂停任务，并等待对话和终端结束，再归档或删除。':'归档后可恢复项目及记录。删除仅清除工作台记录，不删除磁盘文件。'}</small>
    </div>}
  </form>
}

export function Projects({state,run,select,manage,dialog,close}:Base&{dialog:ProjectView;close:()=>void}){
  const target=state.teams.find(x=>x.id===dialog.id)
  const open=(id:string)=>{select(id);close()}
  const title={create:'新建项目',folder:'打开本地文件夹',edit:'项目设置',projects:'项目管理',duplicate:'复用成员配置'}[dialog.view]
  return <Modal title={title} close={close}>
    {dialog.view==='projects'?<ProjectList {...{state,run,manage,open}}/>:
      dialog.id&&!target?<div className="notice">项目已移除，可关闭此窗口。</div>:
        <ProjectForm {...{state,run,manage,dialog,target,open,close}}/>}
  </Modal>
}
