export const providers = {local:'本地巡检',codex:'Codex',claude:'Claude Code',deepseek:'DeepSeek',compatible:'兼容接口'}
export type Provider = keyof typeof providers
export type Member = {id:string;name:string;role:string;color:string;provider:Provider;model:string;instructions:string;review:boolean}
export type Note = {id:string;member:string;title:string;text:string;updated:number;auto?:boolean;disabled?:boolean;source?:{job:string;step?:string;revision:number}}
export type Team = {id:string;name:string;description?:string;kind:string;example?:boolean;legacyExample?:boolean;root:string;managed:boolean;members:Member[];memory:string;notes?:Note[];autoMemory?:boolean;archived:boolean;created:number}
type Speaker = {member:string;name:string;provider:Provider;model:string}
export type Usage = Speaker & {reported:number;estimated:number;input:number;output:number;estimateIn:number;estimateOut:number}
export type Permission = {id:string;team:string;job:string;step:string;name:string;phase:'execute'|'share';spec:{tool:'shell'|'blender'|'git'|'web';command?:string;query?:string;source?:string;action?:string;strategy?:string};output?:string;provider:Provider;model:string}
type Discussion = {id:string;time:number;from:Speaker;to:Speaker;question:string;position?:string;judge?:Speaker;reply?:string;decision?:string}
type Move = {time:number;ref:string;from:string;to:string;actor:string;reason:string;request?:string;added?:string[]}
export type CheckRow = {path:string;kind:string;status:'pass'|'fail'|'skip';message:string;ms:number}
export type Trace = {time:number;kind:string;path:string;status:string;message:string}
export type WebAction={kind:'fill'|'click'|'press'|'expect';selector:string;value?:string}
export type Command='build'|'run'|'test'|'browser'|'python'|'typecheck'
export type Spec={command:Command;entry:string;code?:string;actions?:WebAction[]}
export type ConsoleRun={
  id:string;command:Command;entry:string;label:string;who:'agent'|'manual'|'acceptance'
  status:'running'|'cancelled'|'pass'|'fail';start:number;ms:number;output:string;revision?:string;count?:number;omitted?:number
  views?:{title:string;phase:string;controls:string;text:string}[]
}
export type Session=ConsoleRun & {team:string;member:string;job?:string;source:'example'|'project'|'drafts';spec:Spec}
export type Step = {
  id:string;member:string;name:string;provider:Provider;kind:'plan'|'work'|'review'|'summary'
  task:string;status:string;notes:string[];output:string;activity:string;preview?:string;error?:string
  ref?:string;after?:string[];checks?:CheckRow[];trace?:Trace[];staged?:{path:string;summary:string;bytes:number}[]
  references?:{id:string;title:string;member:string}[]
  handoff?:string;deliverable?:string;received?:{ref:string;name:string;files:string[]}[]
  discussions?:Discussion[];usage?:Usage[]
  runs?:ConsoleRun[]
  testCount?:number;calls?:number;inputTokens?:number;outputTokens?:number;started?:number;end?:number
  repairs?:number;attempts?:{time:number;checks:CheckRow[]}[];past?:{output:string;reason:string;time:number;checks?:CheckRow[]}[]
}
export type Entry = {id:string;time:number;member:string;name:string;text:string}
export type Job = {id:string;team:string;title?:string;prompt:string;mode:string;status:string;created:number;updated:number;events:Entry[];steps:Step[];result:string;error?:string;warning?:string;revision:number;calls:number;apiCalls:number;input:number;output:number;inspection:boolean;extended?:boolean;budget?:number;reviewsUsed?:number;acceptance?:Spec;acceptanceRuns?:ConsoleRun[];acceptanceRepairs?:number;moves?:Move[];autoSearch?:boolean}
export type Draft = {id:string;team:string;job:string;step:string;author:string;path:string;summary:string;status:string;time:number}
export type Chat = {id:string;team:string;thread:string;member:string;memberName?:string;prompt:string;created:number;pending:boolean;waiting?:boolean;output:string;error?:string;provider:Provider;usage?:Usage[]}
export type State = {teams:Team[];jobs:Job[];chats:Chat[];drafts:Draft[];terminals:Session[];permissions:Permission[];browser:boolean;settings:{concurrency:number;timeout:number;apiLimit:number;baseUrl:string;compatibleModel:string};probes:Record<string,{available:boolean;detail:string}>;keys:Record<string,boolean>}
export type Run = (action:string,body?:Record<string,unknown>)=>Promise<any>
export type ModalName = 'member'|'settings'|'memory'|'draft'|'file'|'computer'|'help'|'activity'
export type Desk = Member & {status:string;activity:string;job?:Job;step?:Step}
export const stage = {plan:'安排分工',work:'执行任务',review:'评审',summary:'汇总'}
export const labels:Record<string,string> = {idle:'空闲',waiting:'等待中',queued:'排队中',running:'进行中',paused:'已暂停',done:'已完成',cancelled:'已取消',error:'需处理',pending:'待审批',approved:'已写入',rejected:'已拒绝',obsolete:'已失效',superseded:'已交接更新'}
export const active=(j:Job)=>['running','queued'].includes(j.status)
export const clock=(ts:number)=>new Date(ts).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false})
export const dateLabel=(ts:number)=>new Date(ts).toLocaleDateString('zh-CN',{month:'short',day:'numeric'})+' '+clock(ts)
declare global { interface Window { officeDesktop?: { pickFolder:()=>Promise<string|null> } } }
