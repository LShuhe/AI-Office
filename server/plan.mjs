import {check,clean} from './store.mjs'

export const MAX_STEPS=12
const reference=id=>typeof id==='string'&&/^[A-Za-z][A-Za-z0-9_-]{0,23}$/.test(id)

export function planInstructions(extended) {
  const limits=extended?'最多 12 项，一名成员可以先后承担多项不同工作。':'每人最多一项。'
  return [
    '你只制定计划。拆成有明确交付的最少步骤，独立部分并行。'+limits,
    '各成员不要并行写同一路径。必须衔接时，将上游 id 放进下游 after，可读取上游的报告及未写入的文件。无依赖写 []。用 deliverable 写清下游要接收的成果和可检查的标准。',
    '开发任务按需安排成员实际构建、运行程序、浏览器操作与验收。联合测试安排在有依赖的最后一个执行步骤，保留用户指定入口。',
    'id 为字母开头的短英文代号且唯一。至少分派一项，禁止循环依赖。只返回 JSON 对象。',
    '{"summary":"一句话计划","plan":[{"id":"design","member":"所给成员ID","task":"具体工作","deliverable":"交付内容及完成条件","after":[]}]}'
  ].join('\n')
}

// Only accept dependency edges between explicit work items in this plan.
// Older one-step-per-worker responses without references still work.
export function parsePlan(obj,workers,extended=false) {
  check(Array.isArray(obj?.plan)&&obj.plan.length,'项目负责人没有返回可执行的分工。请重试或指定单人。')
  check(obj.plan.length<=MAX_STEPS,'计划过长，请将工作分为不超过 12 步。')
  const seen=new Set(), ids=new Set(), plan=[]
  for(const [i,a] of obj.plan.entries()){
    const w=workers.find(w=>w.id===a?.member)||workers.find(w=>w.name===a?.member)
    const valid=w&&typeof a.task==='string'&&a.task.trim()
    if(!extended && !a?.id && (!valid||seen.has(w.id)))continue
    check(valid,'计划包含无效的成员或工作内容。')
    check(extended||!seen.has(w.id),'普通任务每人最多负责一个步骤，请改用长任务或重新安排。')
    const ref=a.id??'w'+(i+1)
    check(reference(ref)&&!ids.has(ref),'步骤代号无效或重复。')
    const after=a.after??[]
    check(Array.isArray(after)&&after.every(reference)&&!after.includes(ref),'步骤依赖格式错误或引用了自身。')
    seen.add(w.id);ids.add(ref)
    const item={ref,member:w.id,task:clean(a.task,3000),after:[...new Set(after)]}
    if(a.deliverable)item.deliverable=clean(a.deliverable,800)
    plan.push(item)
  }
  check(plan.length,'项目负责人没有返回可执行的分工。请重试或指定单人。')
  check(plan.every(a=>a.after.every(k=>ids.has(k))),'计划引用了不存在的上游步骤。')
  const pending=[...plan],ordered=[],done=new Set()
  while(pending.length){
    const i=pending.findIndex(a=>a.after.every(id=>done.has(id)))
    check(i>=0,'分工存在循环依赖。请要求项目负责人重新规划。')
    const [a]=pending.splice(i,1)
    ordered.push(a);done.add(a.ref)
  }
  return {plan:ordered,summary:clean(obj.summary||'已分配 '+plan.length+' 项工作。',3000)}
}

// Initial plans and inserted prerequisites use the same ID resolution.
export function workSteps(plan,team,makeStep,parents=[]){
  const refs=new Map()
  return plan.map((a,i)=>{
    const w=team.members.find(x=>x.id===a.member)
    check(w,'分工包含无效成员。')
    const worker=makeStep(w,'work',a.task)
    worker.ref=a.ref||'w'+(i+1)
    if(a.deliverable)worker.deliverable=a.deliverable
    worker.after=a.after?.length?a.after.map(ref=>{
      check(refs.has(ref),'计划缺少依赖步骤。')
      return refs.get(ref)
    }):[...parents]
    if(worker.after.length)worker.activity='等待上游交付'
    refs.set(worker.ref,worker.id)
    return worker
  })
}

// Steps are stored in topological order, even when the model lists a consumer first.
export function upstream(j,s){
  if(s.kind==='review'||s.kind==='summary')return j.steps.filter(x=>x.kind==='work')
  const ids=new Set(s.after??[])
  for(const node of [...j.steps].reverse()){
    if(ids.has(node.id))for(const parent of node.after??[])ids.add(parent)
  }
  return j.steps.filter(x=>ids.has(x.id))
}

export function affectedBy(j,s){
  const ids=new Set([s.id])
  for(const x of j.steps){
    if(x.after?.some(id=>ids.has(id))||
       (s.kind==='work'&&['review','summary'].includes(x.kind))||
       (s.kind==='review'&&x.kind==='summary')) ids.add(x.id)
  }
  return j.steps.filter(x=>ids.has(x.id))
}

export function readySteps(j){
  const done=new Set(j.steps.filter(s=>s.status==='done').map(s=>s.id))
  for(const kind of ['plan','work','review','summary']){
    const pending=j.steps.filter(s=>s.kind===kind&&s.status!=='done')
    if(pending.length)return pending.filter(s=>s.status==='queued'&&(s.after??[]).every(id=>done.has(id)))
  }
  return []
}
