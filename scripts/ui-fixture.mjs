// Isolated browser acceptance fixture. All model replies are local test data.
import {start} from '../server/main.mjs'
import {seedTestProjects} from '../tests/fixtures.mjs'
import {setTimeout as delay} from 'node:timers/promises'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {mkdtempSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

const dir=mkdtempSync(join(tmpdir(),'ai-office-ui-'))
async function generate({prompt,system,signal}){
  await delay(90,undefined,{signal})
  if(system.includes('单独讨论'))return {text:'独立消息回执'}
  if(prompt.includes('总目标：开发计分台')){
    const json=data=>({text:JSON.stringify(data)})
    if(prompt.includes('可派工成员'))return json({summary:'计算与交互',plan:[
      {id:'logic',member:'Luna',task:'实现加分'},
      {id:'page',member:'Max',task:'制作计分页面',after:['logic']}
    ]})
    if(prompt.includes('成员报告和候选文件'))return {text:'计分台交付完毕'}
    if(prompt.includes('待评审：'))return json({summary:'等待最终联合验收'})
    if(prompt.includes('我的任务：实现加分'))return json({summary:'函数已实现',edits:[
      {path:'score.ts',content:'export function add(n:number,d:number){return n+d}'}
    ],commands:[{command:'test',entry:'score.ts',code:'assert(add(1,2)===3)'}]})
    const repair=prompt.includes('联合验收没有通过')
    if(repair&&!prompt.includes('patch app.ts 结果'))return json({tool:'patch',path:'app.ts',before:'add(0, 4)',after:'add(0, 5)'})
    return json({summary:'完成页面',edits:repair?[]:[
      {path:'index.html',content:'<!doctype html><title>计分台</title><button id="add">加 5 分</button><output id="score">0 分</output><script type="module" src="./app.ts"></script>'},
      {path:'app.ts',content:"import {add} from './score'; document.querySelector('#add')!.addEventListener('click',()=>{document.querySelector('#score')!.textContent=add(0, 4)+' 分'})"}
    ]})
  }
  if(prompt.includes('总目标：演练接力开发')){
    const json=data=>({text:JSON.stringify(data)})
    if(prompt.includes('可派工成员'))return json({summary:'先写函数然后演练交接',plan:[
      {id:'make',member:'Luna',task:'实现求和'},
      {id:'use',member:'Max',task:'接收后添加说明',after:['make']}
    ]})
    if(prompt.includes('成员报告和候选文件'))return {text:'演练交付完毕'}
    if(prompt.includes('待评审：'))return json({summary:'已复核断言记录'})
    if(prompt.includes('我的任务：实现求和')){
      const retry=prompt.includes('验证未通过')
      return json({summary:retry?'已修复求和':'待验证的初稿',edits:[{path:'sum.js',content:retry?'function sum(a,b){return a+b}':'function sum(a,b){return a-b}'}],tests:[{path:'sum.js',code:"assert(sum(2,3)===5, '求和错误')"}]})
    }
    if(!prompt.includes('read sum.js 结果'))return json({tool:'read',path:'sum.js'})
    return json({summary:'交接后增加文档',edits:[{path:'README.md',content:'# 使用说明\n\n调用 sum(2,3) 得到 5。\n'}]})
  }
  if(prompt.includes('可派工成员'))return {text:JSON.stringify({summary:'测试分工',plan:[{member:'Luna',task:'设计清单'},{member:'Max',task:'制作样例'}]})}
  if(prompt.includes('待评审：'))return {text:'{"summary":"完成评审"}'}
  if(prompt.includes('成员报告和候选文件'))return {text:'测试任务完成'}
  return {text:JSON.stringify({summary:prompt.includes('切换到手柄')?'已改手柄':'独立执行完成'})}
}
const {office,server,close}=start({dir,port:0,probe:false,generate})
seedTestProjects(office.db)
office.probes={codex:{available:true,detail:'仅用于测试的本地替身'}}
await once(server,'listening')
console.log('http://127.0.0.1:'+server.address().port)
const input=createInterface({input:process.stdin})
input.once('close',close)
