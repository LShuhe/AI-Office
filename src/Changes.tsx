import {useMemo,useState} from 'react'
import {Check,ChevronLeft,ChevronRight,ChevronDown,Pilcrow,TriangleAlert} from 'lucide-react'
import {CopyText,Icon} from './ui'
import type {Draft} from './types'
import {diffPage,lineDiff,type Diff} from './lineDiff'
import './changes.css'

type CheckResult={path:string;kind:string;status:'pass'|'fail'|'skip';message:string;ms:number}
export type Proposal={
  before:string|null;content:string;current?:string|null;conflict?:boolean;tests?:{path:string;code:string}[]
  conflictReason?:string;checks?:CheckResult[];revision?:string
}
type View='diff'|'proposed'|'original'|'current'
type Props={draft:Draft;value:Proposal;busy:boolean;canWrite:boolean;decide:(action:'reject'|'approve')=>void}

export function FullText({text}:{text:string}){
  return <pre className="source reviewText" tabIndex={0}>{text||'（空文件）'}</pre>
}

function lineText(text:string,spaces:boolean){
  const body=text.replace(/[\r\n]+$/,'')
  const eol=text.slice(body.length)
  const visible=body.replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g,c=>
    c==='\ufeff'?'⟨BOM⟩':'⟨U+'+c.charCodeAt(0).toString(16).toUpperCase()+'⟩')
  return <span className="diffText">{spaces?visible.replaceAll(' ','·').replaceAll('\t','→   '):visible}
    {(spaces||!eol)&&<span className="diffEol">{!eol?'无末尾换行':eol==='\r\n'?'CRLF':eol==='\r'?'CR':'LF'}</span>}
  </span>
}

function Lines({diff,created}:{diff:Diff;created:boolean}){
  const [page,setPage]=useState(0)
  const [unfold,setUnfold]=useState(false)
  const [spaces,showSpaces]=useState(false)
  const {rows,pages,hidden}=diffPage(diff,page,unfold)
  const toggle=()=>{setUnfold(!unfold);setPage(0)}
  return <>
    <div className="diffBar">
      <span className="plusCount" aria-label={'新增 '+diff.added+' 行'}>+{diff.added}</span>
      <span className="minusCount" aria-label={'移除 '+diff.removed+' 行'}>−{diff.removed}</span>
      {(hidden>0||unfold)&&<button className="text" onClick={toggle}>{unfold?'折叠未改行':'展开 '+hidden+' 行'}</button>}
      <span className="grow"/>
      <button className="text" aria-pressed={spaces} onClick={()=>showSpaces(!spaces)}><Pilcrow size={14}/>{spaces?'隐藏空白符':'显示空白符'}</button>
    </div>
    {diff.coarse&&<div className="diffHint">部分内容过长，已按整段替换展示。增删数按展示的行数计算。</div>}
    <div className="source diffLines" aria-label="逐行差异" role="region" tabIndex={0} key={page+'-'+unfold}>
      {!rows.length&&<p className="diffEmpty">{created?'新建空文件':'两个文件都为空'}</p>}
      {rows.map((row,index)=>row.kind==='gap'?
        <button key={index} className="diffGap" onClick={toggle}>展开未修改的 {row.length} 行</button>:
        <div key={index} className={'diffLine '+row.kind}>
          <span className="lineNo">{row.old}</span>
          <span className="lineNo">{row.next}</span>
          <b>{row.kind==='delete'?'−':row.kind==='insert'?'+':''}</b>
          {lineText(row.text,spaces)}
        </div>)}
    </div>
    {pages>1&&<form className="diffPager" onSubmit={e=>{
      e.preventDefault()
      const n=Number(new FormData(e.currentTarget).get('page'))
      if(Number.isInteger(n)&&n>0&&n<=pages)setPage(n-1)
    }}>
      <Icon label="上一页差异" onClick={()=>setPage(page-1)} disabled={!page}><ChevronLeft/></Icon>
      <input key={page} type="number" min={1} max={pages} name="page" aria-label="跳转差异页码" defaultValue={page+1}/>
      <span>/ {pages} 页</span><button className="text">跳转</button>
      <Icon label="下一页差异" onClick={()=>setPage(page+1)} disabled={page+1>=pages}><ChevronRight/></Icon>
    </form>}
  </>
}

const outcomes={pass:'通过',fail:'失败',skip:'跳过'}
function Checks({items}:{items:CheckResult[]}){
  if(!items.length)return <div className="reviewPending">暂无自动检查结果，请人工核对。</div>
  const summary=(Object.keys(outcomes) as Array<keyof typeof outcomes>).map(status=>{
    const n=items.filter(x=>x.status===status).length
    return n?<span className={status} key={status}>{outcomes[status]} {n}</span>:null
  })
  return <details className="reviewChecks" open={items.some(x=>x.status==='fail')}>
    <summary><strong>验证结果</strong>{summary}<ChevronDown size={15}/></summary>
    {items.map((x,i)=><div className="checkRow" key={i}>
      <b className={x.status}>{outcomes[x.status]}</b>
      <div className="grow"><span>{x.kind} · {x.path}</span><small>{x.message}</small></div>
      <small>{Math.round(x.ms)} ms</small>
    </div>)}
  </details>
}

export function Changes({draft:d,value:v,busy,canWrite,decide}:Props){
  const [view,setView]=useState<View>('diff')
  const diff=useMemo(()=>lineDiff(v.before,v.content),[v.before,v.content])
  const created=v.before===null
  const checks=v.checks??[]
  const fail=checks.some(x=>x.status==='fail'),skip=checks.some(x=>x.status==='skip')
  const conflict=d.status==='pending'&&v.conflict
  const tabs:Array<[View,string]>=[['diff','逐行差异'],['proposed','提议全文']]
  if(!created)tabs.push(['original','原文件'])
  if(conflict&&typeof v.current==='string')tabs.push(['current','当前文件'])
  const text=view==='original'?v.before:view==='current'?v.current:v.content
  const risk=conflict?'存在冲突，无法写入。':fail?'验证失败，请调整任务后重新提交。':
    !canWrite?'本轮任务完成后才可写入。':created?'批准后将在项目中新建此文件。':
    v.before===v.content?'内容未变化，批准只会更新状态。':!v.content.trim()?'提议将清空文件，请确认已核对原文。':
    '批准后将备份原文件，并用提议全文替换。'
  return <>
    {conflict&&<div className="reviewConflict" role="alert"><TriangleAlert size={17}/>
      <div><strong>文件版本冲突</strong><p>{v.conflictReason||'当前文件与草稿生成时的版本不一致，请基于最新内容重新生成。'}</p></div>
    </div>}
    <div className="reviewState">
      <Checks items={checks}/>
      {!!v.tests?.length&&<details className="testSource"><summary>查看断言代码 · {v.tests.length} 份</summary>{v.tests.map((t,i)=><pre key={i} className="source">{t.code}</pre>)}</details>}
      {skip&&<p className="reviewPending">有检查项未执行，请人工核对未覆盖的内容。</p>}
    </div>
    <section className="changeSheet">
      <div className="changeTabs">
        {tabs.map(([key,title])=><button key={key} aria-pressed={view===key} onClick={()=>setView(key)}>{title}</button>)}
        <span className="grow"/>
        <div className="copySource" title={view==='diff'?'复制提议全文':'复制当前版本'}><CopyText key={view} text={text??''}/></div>
      </div>
      {view==='diff'?<Lines diff={diff} created={created}/>:<FullText key={view} text={text??''}/>}
    </section>
    {d.status==='pending'&&<div className="stickyActions reviewFooter">
      <span className={'grow '+(conflict||fail||(!created&&!v.content.trim())?'danger':'muted')}>{risk}</span>
      <button disabled={busy||!canWrite} className="btn" onClick={()=>decide('reject')}>拒绝</button>
      <button disabled={busy||!canWrite||conflict||fail} className="btn primary" onClick={()=>decide('approve')}><Check size={15}/>批准写入</button>
    </div>}
  </>
}
