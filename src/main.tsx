import {useCallback,useEffect,useRef,useState} from 'react'
import {createRoot} from 'react-dom/client'
import {createPortal} from 'react-dom'
import {PanelLeft,PanelRight, Plus, Minus, RotateCcw, RotateCw, Scan, Building2, FolderOpen, BookOpen, Cable, Settings2, MessagesSquare, ListChecks, ChevronDown, X, Users, ArrowUpRight} from 'lucide-react'
import './style.css'
import Office from './office/Office'
import {active,providers,type State,type Team,type Run,type Desk,type Job,type ModalName} from './types'
import {Icon,TeamMark,Modal} from './ui'
import {MemberForm,MemoryForm} from './Forms'
import {Projects,StartProjects,openFolder,type Manage,type ProjectView} from './Projects'
import {Activity,Help,useShortcuts} from './ProjectHelp'
import Settings from './Settings'
import {Computer} from './Computer'
import {CircleHelp,MoreHorizontal,PanelsTopLeft,TerminalSquare,FolderKanban} from 'lucide-react'
import {Overview} from './Progress'
import {Files,Tasks,PreviewPane} from './Work'
import {Composer,ChatHistory,Inspector,PrivateRecords,fillTask} from './Conversations'

type Screen='office'|'chat'|'tasks'|'files'|'overview'
const tabs=[['office',Building2,'办公室'],['chat',MessagesSquare,'会话'],['tasks',ListChecks,'任务']] as const
const titles={memory:'项目记忆',settings:'模型与账号',member:'添加成员',draft:'审阅文件草稿',file:'查看项目文件',computer:'成员电脑',help:'帮助与快捷键',activity:'项目活动'}
const stored=()=>{try{return localStorage.getItem('lastTeam')||''}catch{return ''}}
const targets=new Map<string,string>()
async function request(url:string,body?:unknown){
  const res=await fetch(url,body?{method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json','X-AI-Office':'1'}}:{})
  const data=await res.json()
  if(!res.ok)throw Error(data.error||'请求未能完成')
  return data
}
function App(){
  const [state,setState]=useState<State>()
  const [online,setOnline]=useState(true)
  const [team,setTeam]=useState(stored)
  const [destination,setDestination]=useState('')
  const [project,setProject]=useState<ProjectView>()
  const manage:Manage=(view,id,initialFolder)=>setProject({view,id,initialFolder})
  const [toast,alert]=useState('')
  const serial=useRef(0)
  const refresh=useCallback(async()=>{
    const seq=++serial.current
    try{
      const next=await request('/api/state')
      if(seq===serial.current){setState(next);setOnline(true)}
    }catch{if(seq===serial.current)setOnline(false)}
  },[])
  useEffect(()=>{
    const source=new EventSource('/api/events')
    source.onmessage=refresh;source.onerror=()=>setOnline(false)
    refresh()
    return ()=>source.close()
  },[refresh])
  useEffect(()=>{const id=setTimeout(()=>alert(''),4700);return ()=>clearTimeout(id)},[toast])
  const current=state?.teams.find(t=>t.id===team&&!t.archived)??state?.teams.find(t=>!t.archived)
  const run:Run=useCallback(async(action:string,body={})=>{
    try{
      const result=await request('/api/action',{team:current?.id,action,...body})
      if(!['draft','files','read','scratch','verifyFile','evidence'].includes(action))await refresh()
      return result
    }catch(err){alert(err instanceof Error?err.message:'本地服务未连接');throw err}
  },[current?.id,refresh])
  const select=(id:string,job='')=>{setDestination(job);setTeam(id);try{localStorage.setItem('lastTeam',id)}catch{}}
  if(!state)return <div className="splash stack"><img src="/mark.svg" width="48"/><h2>AI Office</h2><span>{online?'正在打开办公室…':'本地服务未连接，正在重试…'}</span></div>
  const dialog=Array.from(document.querySelectorAll('dialog[open]')).at(-1)||document.body
  const shared={state,run,select,manage}
  return <>{current?<Workspace key={current.id} {...shared} team={current} online={online} initialJob={destination}/>:<StartProjects {...shared}/>}
    {project&&<Projects key={project.view+project.id} {...shared} dialog={project} close={()=>setProject(undefined)}/>}
    {toast&&createPortal(<button className="toast" role="alert" onClick={()=>alert('')}>{toast}<X size={14}/></button>,dialog)}</>
}
function deskState(t:Team,jobs:Job[],chats:State['chats'],terminals:State['terminals']):Desk[]{
  return t.members.map(m=>{
    const all=jobs.filter(j=>j.status!=='cancelled').flatMap(job=>job.steps.filter(s=>s.member===m.id).reverse().map(step=>({job,step})))
    const recent=all.find(x=>x.step.status==='running')||all.find(x=>active(x.job)&&x.step.status==='queued')||all[0]
    const {job,step}=recent||{}
    const session=terminals.find(r=>r.member===m.id&&r.status==='running')
    if(session)return {...m,status:'running',activity:'终端 '+session.label+' · '+session.entry,job,step}
    const chat=chats.some(c=>c.member===m.id&&c.pending&&!c.waiting)
    const status=chat?'running':!step?'idle':step.status==='queued'||job.status==='paused'?'waiting':step.status
    return {...m,status,activity:chat?'正在回复':step?.activity||'空闲',job,step}
  })
}
function Workspace({state,team:t,select,run,online,initialJob,manage}:{state:State;team:Team;select:(id:string,job?:string)=>void;run:Run;online:boolean;initialJob:string;manage:Manage}){
  const [screen,setScreen]=useState<Screen>(initialJob?'tasks':'office')
  const [member,setMember]=useState('')
  const [to,updateTarget]=useState(()=>targets.get(t.id)||'')
  const setTo=(id:string)=>{targets.set(t.id,id);updateTarget(id)}
  useEffect(()=>{
    if(to&&!t.members.some(x=>x.id===to)){targets.delete(t.id);updateTarget('')}
  },[to,t.id,t.members])
  const [job,setJob]=useState(initialJob)
  const [dialog,show]=useState<{name:ModalName;id:string}>()
  const [left,setLeft]=useState(innerWidth>=1100),[right,setRight]=useState(innerWidth>=980)
  const [angle,rotate]=useState(0),[zoom,scale]=useState(100)
  const [menu,drop]=useState(false)
  const [narrow,resize]=useState(innerWidth<980)
  useEffect(()=>{
    const change=()=>{const next=innerWidth<980;if(narrow!==next){resize(next);setRight(!next);setLeft(innerWidth>=1100)}}
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!document.querySelector('dialog[open]')){drop(false);setMember('');if(narrow){setRight(false);setLeft(false)}}}
    window.addEventListener('resize',change);window.addEventListener('keydown',escape)
    return ()=>{window.removeEventListener('resize',change);window.removeEventListener('keydown',escape)}
  },[narrow,dialog])
  const teams=state.teams.filter(t=>!t.archived)
  const jobs=state.jobs.filter(j=>j.team===t.id).reverse()
  const chats=state.chats.filter(c=>c.team===t.id)
  const drafts=state.drafts.filter(d=>d.team===t.id).reverse()
  const pending=drafts.filter(d=>d.status==='pending').length
  const desks=deskState(t,jobs,chats,state.terminals||[])
  const selected=desks.find(m=>m.id===member)
  const draft=drafts.find(d=>d.id===dialog?.id)
  const open=(name:ModalName,id='')=>{drop(false);show({name,id})}
  const close=()=>show(undefined)
  const projects:Manage=(view,id,initialFolder)=>{drop(false);close();if(narrow)setLeft(false);manage(view,id,initialFolder)}
  const settings=()=>open('settings')
  const nav=(view:Screen)=>{
    setScreen(view);drop(false)
    if(view==='tasks')setJob('')
    if(narrow){setLeft(false);setRight(false)}
  }
  const showJob=(id:string)=>{nav('tasks');setJob(id)}
  const enter=(id:string)=>{setMember(id);setRight(true);if(narrow)setLeft(false)}
  const edit=(id?:string)=>open('member',id)
  const computer=(id:string)=>{enter(id);open('computer',id)}
  const assign=(id:string)=>{
    close();nav('office');setTo(id)
    requestAnimationFrame(()=>document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus())
  }
  const check=(team:Team)=>state.jobs.some(j=>j.team===team.id&&active(j))
  const common={team:t,jobs,settings,run,showJob}
  const controller={team:t,run,close}
  const activeJob=jobs.find(active)
  const ticket=state.permissions.find(p=>p.team===t.id)??state.permissions[0]
  const model=t.members.every(x=>x.provider===t.members[0].provider&&x.model===t.members[0].model)?providers[t.members[0].provider]:'混合模型'
  const shortcuts=[
    {key:'N',label:'新建项目',perform:()=>projects('create')},
    {key:'P',label:'项目管理和归档',perform:()=>projects('projects')},
    {key:'D',label:'模型与账号',perform:settings},
    {key:'T',label:'任务中心',perform:()=>{close();showJob('')}},
    {key:'G',label:'项目活动',perform:()=>open('activity')},
    {key:'A',label:'显示或隐藏成员栏',perform:()=>{close();drop(false);setRight(!right);if(narrow)setLeft(false)}}
  ]
  useShortcuts([...shortcuts,{key:'?',label:'帮助',perform:()=>open('help')}])
  return <div className={'app '+(left?'left ':'')+(right?'right ':'')+(selected?'detail ':'')+(narrow?'narrow ':'')}>
    {narrow&&(left||right)&&<button aria-label="收起侧栏" className="shade" onClick={()=>{setRight(false);setLeft(false)}}/>}
    {left&&<aside className="sidebar">
      <div className="brand row"><img src="/mark.svg" width={30} height={30}/><b className="grow">AI Office</b><Icon label="收起导航" onClick={()=>setLeft(false)}><PanelLeft/></Icon></div>
      <button className="btn newTeam" onClick={()=>projects('create')}><Plus size={16}/>新建项目</button>
      <div className="navigation scroll">
        <h4 className="projectHead row"><span className="grow">我的项目</span><button onClick={()=>projects('projects')}>管理</button></h4>
        {teams.map(x=><div key={x.id} className={'projectNav row'+(x.id===t.id?' current':'')}>
          <button className="nav grow" onClick={()=>{select(x.id);nav('office')}} title={x.description||x.root}><TeamMark team={x}/><span className="one grow">{x.name}</span>{check(x)&&<i className="liveDot"/>}</button>
          <Icon label={'管理项目 '+x.name} onClick={()=>projects('edit',x.id)}><MoreHorizontal/></Icon>
        </div>)}
        <h4>工作空间</h4>
        <button className={'nav '+(screen==='overview'?'use':'')} onClick={()=>nav('overview')}><PanelsTopLeft/>工作总览</button>
        <button className={'nav '+(screen==='tasks'?'use':'')} onClick={()=>showJob('')}><ListChecks/>任务中心{activeJob&&<i className="liveDot"/>}</button>
        <button className="nav" onClick={()=>{enter(selected?.id||desks[2]?.id||desks[0].id);open('computer','terminal')}}><TerminalSquare/>成员终端</button>
        <button aria-label="项目文件" title={pending?pending+' 份草稿待审批':'项目文件'} className={'nav '+(screen==='files'?'use':'')} onClick={()=>nav('files')}><FolderOpen/>项目文件{!!pending&&<span className="number">{pending}</span>}</button>
        <button className="nav" onClick={()=>open('memory')}><BookOpen/>项目记忆</button>
        <button className="nav" onClick={settings}><Cable/>模型与账号</button>
      </div>
      <div className="server row"><i className={'liveDot '+(online?'':'offline')}/><span className="grow">{online?'本地服务在线':'尝试重新连接'}</span><Icon label="服务设置" onClick={settings}><Settings2/></Icon></div>
    </aside>}
    <main>
      <header className="toolbar">
        <div className="row roomTitle">
          {!left&&<Icon label="展开导航" onClick={()=>{setLeft(true);if(narrow)setRight(false)}}><PanelLeft/></Icon>}
          <button className="teamTitle" onClick={()=>drop(!menu)} aria-expanded={menu}><span className="one">{t.name}</span><ChevronDown size={15}/></button>
          {menu&&<><button className="curtain" onClick={()=>drop(false)} aria-label="收起项目菜单"/><div className="switchMenu">{teams.map(x=><button className="nav" key={x.id} onClick={()=>{select(x.id);drop(false)}}><TeamMark team={x}/><span className="one">{x.name}</span></button>)}<hr/>
            <button className="nav" onClick={()=>projects('edit',t.id)}><Settings2/>项目设置</button>
            <button className="nav" onClick={()=>projects('projects')}><FolderKanban/>项目管理和归档</button>
            <button className="nav" onClick={()=>openFolder(projects)}><FolderOpen/>打开本地文件夹</button>
            <button className="nav" onClick={()=>projects('create')}><Plus/>新建项目</button>
          </div></>}
        </div>
        <nav className="tabs">{tabs.map(([id,Shape,title])=><button key={id} className={screen===id?'current':''} onClick={()=>nav(id)}><Shape/>{title}</button>)}</nav>
        <div className="row end">
          <Icon label="帮助与快捷键" onClick={()=>open('help')}><CircleHelp/></Icon>
          <Icon label="项目设置" className="teamConfig" onClick={()=>projects('edit',t.id)}><Settings2/></Icon>
          <Icon label={right?'收起成员栏':'展开成员栏'} onClick={()=>{setRight(!right);if(narrow)setLeft(false)}}>{narrow?<Users/>:<PanelRight/>}</Icon>
        </div>
      </header>
      {ticket&&!(screen==='tasks'&&ticket.job===job)&&<button className="permissionAlert" onClick={()=>ticket.team===t.id?showJob(ticket.job):select(ticket.team,ticket.job)}>{ticket.name} 等待你确认 · 共 {state.permissions.length} 项 <ArrowUpRight size={14}/></button>}
      {(screen==='office'||screen==='chat')?<div className={'canvas '+screen}>
        {screen==='office'?<>
          <div className="viewport"><Office members={desks} selectedId={member} onSelect={enter} onComputer={computer} zoom={zoom/100} angle={angle} onViewChange={(a,z)=>{rotate(a);scale(Math.round(z*100))}}/></div>
          <div className="row viewTools">
            <div className="controls"><Icon label="缩小" disabled={zoom<=60} onClick={()=>scale(zoom-10)}><Minus/></Icon><button type="button" title="恢复默认缩放" onClick={()=>scale(100)}>{zoom}%</button><Icon label="放大" disabled={zoom>=200} onClick={()=>scale(zoom+10)}><Plus/></Icon></div>
            <div className="controls"><Icon label="向左旋转" onClick={()=>rotate(angle-45)}><RotateCcw/></Icon><Icon label="向右旋转" onClick={()=>rotate(angle+45)}><RotateCw/></Icon><Icon label="恢复视角" onClick={()=>{scale(100);rotate(0)}}><Scan/></Icon></div>
            <span className="grow"/><button className="modelTag" onClick={settings}><i className={model==='本地巡检'?'idleDot':'liveDot'}/>{model}<ArrowUpRight size={13}/></button>
          </div>
        </>:<>
          <PrivateRecords items={chats} team={t} run={run}/>
          <div className="chatBody scroll"><ChatHistory items={chats.filter(c=>!c.thread)} team={t} run={run}/></div>
        </>}
        <Composer {...common} to={to} setTo={setTo} chat={screen==='chat'} setChat={c=>nav(c?'chat':'office')} chatPending={chats.some(c=>!c.thread&&c.pending)}/>
      </div>:screen==='overview'?<Overview state={state} choose={(id,job)=>id===t.id?showJob(job):select(id,job)}/>:
        screen==='tasks'?<Tasks {...common} select={setJob} selected={job} drafts={drafts} permissions={state.permissions} open={open} enter={enter} back={()=>nav('office')}
          reuse={prompt=>{if(fillTask(t.id,prompt))assign('')}}/>:
        <Files team={t} run={run} open={open} drafts={drafts}/>}
    </main>
    {right&&<aside className="inspector"><Inspector {...common} computer={computer} desks={desks} selected={selected} enter={enter} edit={edit} chats={chats} drafts={drafts} files={()=>nav('files')} activity={()=>open('activity')}/></aside>}
    {dialog&&<Modal key={dialog.name+dialog.id} close={close} title={dialog.name==='computer'&&selected?selected.name+' 的电脑':dialog.name==='member'&&dialog.id?'编辑成员':titles[dialog.name]} wide={['draft','file','computer'].includes(dialog.name)}>
      {dialog.name==='computer'&&selected&&<Computer member={selected} jobs={jobs} drafts={drafts} run={run} task={id=>{close();showJob(id)}} assign={()=>assign(selected.id)} preview={id=>open('draft',id)}
        terminal={dialog.id==='terminal'} browser={state.browser} history={(state.terminals||[]).filter(r=>r.team===t.id&&r.member===selected.id)}/>}
      {dialog.name==='settings'&&<Settings {...controller} state={state}/>}
      {dialog.name==='memory'&&<MemoryForm {...controller}/>}
      {dialog.name==='help'&&<Help items={shortcuts}/>}
      {dialog.name==='activity'&&<Activity jobs={jobs} open={id=>{close();showJob(id)}}/>}
      {dialog.name==='member'&&<MemberForm {...controller} member={t.members.find(m=>m.id===dialog.id)}/>}
      {(dialog.name==='draft'||dialog.name==='file')&&<PreviewPane run={run} file={dialog.id} draft={draft} close={close} canWrite={!!draft&&jobs.some(j=>j.id===draft.job&&j.status==='done')}/>}
    </Modal>}
  </div>
}
createRoot(document.getElementById('root')!).render(<App/>)
