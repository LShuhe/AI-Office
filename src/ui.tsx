import {useEffect,useRef,useState,type ReactNode,type ButtonHTMLAttributes} from 'react'
import {X, Check, Copy, Layers3,Code2,BookOpen,PenLine,Palette,FlaskConical} from 'lucide-react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {labels,type Team,type Member} from './types'

export function Icon({label,children,className='',...props}:{label:string;children:ReactNode}&ButtonHTMLAttributes<HTMLButtonElement>){
  return <button type="button" aria-label={label} title={label} className={'icon '+className} {...props}>{children}</button>
}
export function Badge({status}:{status:string}){return <span className={'badge '+status}><i/>{labels[status]||status}</span>}
export function TeamMark({team:t}:{team:Team}){
  const Shape=t.example?FlaskConical:({custom:Layers3,software:Code2,research:BookOpen,writing:PenLine,design:Palette}[t.kind]||Layers3)
  return <span className={'teamMark '+(t.example?'example':t.kind)}><Shape size={17} strokeWidth={2.1}/></span>
}
export function Avatar({member:m,size=36}:{member:Pick<Member,'color'>;size?:number}){
  const i=['#e7b76b','#baa9df','#91b7df','#96c6ad','#f1a186','#8cc9d0','#beae92','#deb3cc'].indexOf(m.color)
  const hair=['#604335','#46324b','#343c4d','#974e34','#823e34','#1f3f44','#543f28','#5c3e45'][i]
  const skin=['#f5bb8c','#ffcca2','#e8a46e','#ffcca2'][i%4]
  return <span className="avatar" style={{background:m.color+'44',width:size,height:size}}>
    <svg viewBox="0 0 32 32" width="100%" height="100%" shapeRendering="crispEdges" aria-hidden>
      <path fill={hair} d={i%2?'M6 10h3V7h3V5h10v2h3v3h2v16H5V10Z':'M6 9h3V6h4V4h9v2h3v3h2v10H6Z'}/>
      <path d="M9 12h15v3h2v5h-2v2h-3v2h-9v-2H9v-2H7v-5h2Z" fill={skin}/>
      <path d={i%2?'M8 9h16v6h-4v-2h-2v-2h-2v2h-4v2H8Z':'M8 9h16v5h-5v-2h-2v2H8Z'} fill={hair}/>
      <path d="M12 16h2v3h-2zm7 0h2v3h-2z" fill="#302d33"/>
      {(i===2||i===5)&&<path d="M10 15h5v5h-5zm8 0h5v5h-5zm-3 2h3" fill="none" stroke="#463c37" strokeWidth="1"/>}
      <path d="M15 21h3" stroke="#a65342"/><path fill={m.color} d="M5 32v-4h3v-2h4v-2h9v2h3v2h3v4Z"/><path fill="white" d="M13 24h7v2h-2v2h-3v-2h-2Z"/>
      {i===3&&<path fill="#f9cd73" d="M6 12h4v2H6z"/>}
    </svg>
  </span>
}
export function Rich({text}:{text:string}){
  return <div className="rich"><Markdown remarkPlugins={[remarkGfm]} skipHtml components={{img:({alt})=><span>{alt}</span>,a:({children,href})=><span>{children} {href&&<code>{href}</code>}</span>}}>{text}</Markdown></div>
}
export function CopyText({text}:{text:string}){
  const [copied,set]=useState(false)
  return <Icon label={copied?'已复制':'复制内容'} onClick={()=>navigator.clipboard.writeText(text).then(()=>{set(true);setTimeout(()=>set(false),1500)}).catch(()=>window.alert('无法访问剪贴板，请手动复制'))}>{copied?<Check/>:<Copy/>}</Icon>
}
export function Modal({title,children,close,wide=false}:{title:string;children:ReactNode;close:()=>void;wide?:boolean}){
  const ref=useRef<HTMLDialogElement>(null)
  useEffect(()=>{const d=ref.current!;d.showModal();return ()=>d.close()},[])
  return <dialog ref={ref} onCancel={e=>{e.preventDefault();close()}} onMouseDown={e=>{if(e.target===ref.current)close()}} aria-label={title} className={wide?'wide':''}>
    <section><header className="row"><h2 className="grow">{title}</h2><Icon label="关闭" onClick={close}><X/></Icon></header>
    <div className="modalBody">{children}</div></section>
  </dialog>
}
