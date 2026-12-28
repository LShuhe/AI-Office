import {describe} from './terminal.mjs'
import {SECRET_TEXT} from './workspace.mjs'

// Model-facing excerpts only. Never rewrite the full step, file or tool output.
const decisions=/交付|结论|决定|约定|建议|失败|未通过|阻塞|注意|风险|修复|必须|待办|error|failed?|warning|TODO|decision|next steps?/i
function ends(text,width){
  if(text.length<=width)return text
  if(width<3)return '…'.slice(0,Math.max(width,0))
  const left=Math.floor(width/2)
  return (text.slice(0,left)+'…'+text.slice(-(width-left-1))).toWellFormed()
}

// Give an important sentence in the middle space alongside the opening and
// final conclusion. Source code uses plain excerpts, never reassembled lines.
export function excerpt(value,width){
  const text=String(value??'')
  if(text.length<=width||width<60)return ends(text,width)
  const edge=Math.floor(width*0.29)
  const parts=text.slice(edge,-edge).split(/[\r\n。！？]+/)
  const key=parts.findLast(line=>decisions.test(line))
  if(!key)return ends(text,width)
  const centre=width-2*edge-6
  const left=Math.max(0,Math.min(key.length-centre,key.search(decisions)-Math.floor(centre/4)))
  return (text.slice(0,edge)+' … '+key.slice(left,left+centre)+' … '+text.slice(-edge)).toWellFormed()
}

// Preserve every record's identity. Newer calls get the spare room after
// setting aside a short digest for older evidence.
function recent(items,width,preferNewest){
  if(!items.length)return ''
  if(items.length>width/2)items=items.slice(-Math.floor(width/2))
  const size=items.reduce((sum,text)=>sum+text.length+1,-1)
  if(size<=width)return items.join('\n')
  const available=width-items.length+1
  const reserve=Math.floor(available/items.length/2)
  let extra=available-items.length*reserve
  const out=[]
  for(let i=items.length-1;i>=0;i--){
    const piece=excerpt(items[i],reserve+Math.min(extra,preferNewest))
    extra+=reserve-piece.length
    out.push(piece)
  }
  return out.reverse().join('\n')
}

export const recentContext=records=>recent(records,28500,14000)
export const adjustmentContext=notes=>recent(notes??[],6000,3000)

function verification(s,width){
  const checks=s.checks??[]
  const details=c=>[c.status,c.kind,c.path,c.message].join(' · ')
  const terminal=s.runs?.length?'终端证据 '+describe(s.runs.at(-1)):''
  const full=[...checks.map(details),terminal].filter(Boolean).join('\n')
  if(full.length<=width)return full
  const failed=checks.filter(row=>row.status==='fail')
  const rows=[...new Set([failed.at(-1),checks.at(-1)].filter(Boolean))]
  const total=checks.length>rows.length?'共 '+checks.length+' 项检查，'+failed.length+' 项失败\n':''
  const texts=[...rows.map(details),terminal].filter(Boolean)
  const limit=Math.floor((width-total.length+1)/texts.length)-1
  return total+texts.map(line=>excerpt(line,limit)).join('\n')
}

function report(step,files,width){
  const quota=fraction=>Math.floor(width*fraction)
  const ruling=step.discussions?.findLast(d=>d.decision)
  const lines=[
    (step.ref||step.kind||'执行')+' · '+step.name+' · '+excerpt(step.task,Math.min(240,quota(.10))),
    step.deliverable?'目标交付 '+excerpt(step.deliverable,quota(.08)):'',
    step.notes?.length?'补充要求 '+recent(step.notes,quota(.12),quota(.10)):'',
    step.handoff?'交接提示 '+excerpt(step.handoff,quota(.10)):'',
    ruling?'分歧裁定（供核实） '+excerpt(ruling.decision,quota(.08)):'',
    verification(step,Math.min(1600,quota(.18)))
  ].filter(Boolean)
  if(files.length){
    const perFile=Math.floor(quota(.20)/files.length)
    for(const f of files)lines.push('上游候选文件 '+ends(f.path,perFile-8))
  }
  const remaining=width-lines.join('\n').length-1
  if(step.output&&remaining>0)lines.push(excerpt(step.output,remaining))
  return lines.join('\n')
}

function reports(steps,files,width,canRead=true){
  if(!steps.length)return ''
  const header=(canRead?'仅供参考。完整报告可用 readReport 查阅。':'仅供参考。长报告和文件可能有省略。')+(files.length?'候选文件尚未写入，可用 read 查看。':'')
  const quota=Math.floor((width-header.length)/steps.length)-2
  return [header,...steps.map(s=>report(s,files.filter(d=>d.step===s.id),quota))].join('\n\n')
}

// The desk has already picked the correct file revision for each branch.
export function handoffContext(parents,inherited){
  return reports(parents,inherited,14000)
}

export function previousContext(engine,job,step){
  const steps=job.steps.filter(s=>s.status==='done'&&s.id!==step.id&&s.kind!=='plan')
  const drafts=engine.db.drafts.filter(d=>d.job===job.id&&d.team===job.team&&d.status==='pending')
  const reportsText=reports(steps,[],14000,step.kind==='review')
  if(!drafts.length)return reportsText+'\n待审批清单为空'
  const quota=Math.floor(8000/drafts.length)-2
  const data=drafts.map(d=>{
    const who=steps.find(s=>s.id===d.step)?.ref||d.author
    const line=who+' 提交 '+ends(d.path,quota-who.length-8)
    const room=Math.min(3700,quota-line.length-1)
    if(room<24)return line
    return line+'\n'+ends(engine.db.content(d.id).content,room)
  })
  return reportsText+'\n待审批清单（未写入，内容可能有省略）\n'+data.join('\n\n')
}

export const privateData=value=>SECRET_TEXT.test(value)||/密码|密钥|口令|验证码|访问令牌|authorization\s*[:=]|https?:\/\/[^/\s]+@/i.test(value)

export function history(db,team){
  if(team.autoMemory===false)return ''
  const items=[]
  for(let i=db.jobs.length-1;i>=0&&items.length<2;i--){
    const j=db.jobs[i]
    if(j.team!==team.id||j.status!=='done'||j.preventMemory||j.warning||j.inspection||j.privateContext||
      db.drafts?.some(d=>d.job===j.id&&d.status==='rejected')||
      j.steps.some(s=>s.references?.some(n=>n.member))||privateData(j.prompt+'\n'+j.result))continue
    items.push('上次任务 '+excerpt(j.prompt,250)+'\n结论 '+excerpt(j.result,600))
  }
  return items.reverse().join('\n')
}
