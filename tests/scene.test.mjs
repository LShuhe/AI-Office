import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import test from 'node:test'

// Load the same TS modules Vite uses, without a browser or a build directory.
const src = new URL('../src/office/', import.meta.url).href
const hook = registerHooks({
  resolve(spec, context, next) {
    if (context.parentURL?.startsWith(src) && /^\.{1,2}\/\w+$/.test(spec)) spec += '.ts'
    return next(spec, context)
  }
})
const {openOffice} = await import('../src/office/scene.ts')
const {screenState} = await import('../src/office/display.ts')
const {navigation} = await import('../src/office/navigation.ts')
hook.deregister()

function surface() {
  const captures = new Set()
  const classes = new Set()
  const texts = []
  const canvas = Object.assign(new EventTarget(),{
    width: 0, height: 0, clientWidth: 810, clientHeight: 460, style: {},
    children: [], classList:{add:c=>classes.add(c), remove:c=>classes.delete(c)},
    setPointerCapture:id=>captures.add(id), releasePointerCapture:id=>captures.delete(id),
    hasPointerCapture:id=>captures.has(id),
    getBoundingClientRect:()=>({top:0,left:0}),
    append(...children){this.children.push(...children)},
    remove(){},setAttribute(){},texts
  })
  const image = (width,height)=>({width,height,data:new Uint8ClampedArray(width * height * 4)})
  const gradient = ()=>({addColorStop(){}})
  const ctx = {canvas,save(){},restore(){},transform(){},createLinearGradient:gradient,createRadialGradient:gradient,
    fillRect(){},fillText:text=>texts.push(text),measureText:text=>({width:text.length*20}),
    getImageData:(x,y,w,h)=>image(w,h),createImageData:image,
    putImageData(bitmap){canvas.coverage=bitmap.data.reduce((n,a,i)=>n+Number(i%4===3 && a>0),0)}
  }
  canvas.getContext=type=>type==='2d'?ctx:null
  return canvas
}
function environment(t) {
  const raf = new Map(), canvases=[]
  let id=0
  const media=Object.assign(new EventTarget(),{matches:false})
  const globals={
    window:{matchMedia:()=>media},
    document:Object.assign(new EventTarget(),{visibilityState:'visible',createElement:()=>{
      const c=surface(); canvases.push(c);return c
    }}),
    requestAnimationFrame:fn=>{raf.set(++id,fn);return id},
    cancelAnimationFrame:i=>raf.delete(i),
    ResizeObserver:class {
      constructor(notify){this.notify=notify}
      observe(node){node.resize=this.notify}
      disconnect(){}
    }
  }
  const before=Object.getOwnPropertyDescriptors(globalThis)
  Object.assign(globalThis,globals)
  t.after(()=>{for(const key of Object.keys(globals)){
    if(before[key])Object.defineProperty(globalThis,key,before[key])
    else delete globalThis[key]
  }})
  function frame() {
    const pass=[...raf.values()]
    raf.clear()
    pass.forEach(fn=>fn(performance.now()))
  }
  return {raf,frame,canvases}
}

function member(id, busy=false) {
  return {id:String(id),name:['Alex','Luna','Max','Nova','Leo','Yuki','Hugo','Kara'][id],role:'策划',
    color:'#e7b76b',status:busy?'running':'idle',activity:busy?'验证 main.js':'空闲'}
}
function fire(node, type, x, extra={}) {
  const e=Object.assign(new Event(type,{cancelable:true}),
    {clientX:x,clientY:12,pointerId:12,pointerType:'mouse',isPrimary:true,button:0,...extra})
  node.dispatchEvent(e)
  return e
}

test('任务阶段、验证、断点和回复状态来自成员的真实工作记录',()=>{
  const active={...member(1),status:'running',activity:'处理中',step:{kind:'review',task:'审查'}}
  assert.equal(screenState(active).title,'评审')
  assert.equal(screenState({...active,activity:'验证说明文件'}).title,'验证')
  assert.equal(screenState({...active,activity:'读取 README.md'}).title,'查阅')
  const job={status:'paused',steps:[{status:'done'},{status:'queued'}]}
  const paused=screenState({...active,job,status:'waiting'})
  assert.deepEqual([paused.title,paused.done,paused.total],['暂停',1,2])
  assert.equal(screenState({...active,job,activity:'正在回复'}).total,0)
  assert.equal(screenState({...active,status:'error'}).title,'异常')
})

test('点人、点电脑、拖动与取消互斥，滚轮节流且不劫持浏览器缩放', t=>{
  const {frame,raf}=environment(t),node=surface()
  let angle=0,zoom=1,changes=0
  const clicks=[]
  const dispose=navigation(node,()=>({
    angle,zoom,onViewChange:(a,z)=>{angle=a;zoom=z;changes++},
    onSelect:id=>clicks.push('member'+id),onComputer:id=>clicks.push('desk'+id)
  }),e=>({id:e.clientX<30?'1':'',desk:e.clientX>15}),()=>{})
  const tap=x=>{for(const type of ['pointerdown','pointerup','click'])fire(node,type,x)}
  tap(10);tap(22)
  fire(node,'pointerdown',600)
  for (let x=540;x>=10;x-=10) fire(node,'pointermove',x)
  fire(node,'pointerup',10);fire(node,'click',10)
  assert.equal(raf.size,1)
  frame()
  assert.equal(changes,1)
  assert.ok(angle>=130 && angle<=132)
  fire(node,'pointerdown',10);fire(node,'pointercancel',10);fire(node,'click',10)
  assert.deepEqual(clicks,['member1','desk1'])
  assert.equal(fire(node,'wheel',15,{deltaY:-120,ctrlKey:true}).defaultPrevented,false)
  assert.equal(fire(node,'wheel',15,{deltaY:-120}).defaultPrevented,true)
  frame()
  assert.equal(zoom,1.1)
  for (const dir of [-1,1]) {
    for (let j=0;j<35;++j)fire(node,'wheel',10,{deltaY:120*dir})
    frame()
    assert.equal(zoom,dir===1 ? .6 : 2)
  }
  fire(node,'wheel',10,{deltaY:-120})
  dispose()
  assert.equal(raf.size,0)
  tap(10)
  assert.equal(clicks.length,2)
})

test('软件回退复用画布，刷新工位、旋转一周时名牌不裁切也不重叠',t=>{
  const {canvases,frame,raf}=environment(t)
  const node=surface()
  let marks=[],cases=0
  const office=openOffice(node,anchors=>{marks=anchors})
  const state={members:[member(0)],zoom:1,angle:0,onSelect(){}}
  office.update(state)
  frame()
  const fallback=node.children[1]
  assert.equal(fallback.hidden,false)
  assert.ok(fallback.coverage>fallback.width*fallback.height*.15)
  const coverage=fallback.coverage/fallback.width/fallback.height
  assert.equal(raf.size,0)
  const count=canvases.length
  office.update({...state,members:[member(0,true)]})
  assert.equal(canvases.length,count)
  assert.ok(canvases.some(c=>c.texts.includes('验证')))
  for (const n of [1,4,8]) {
    const members=Array.from({length:n},(_,i)=>member(i,true))
    for (const [w,h] of [[310,300],[390,598],[610,427],[810,460]]) {
      node.clientWidth=w;node.clientHeight=h;node.resize()
      const bar=w<480?20:23
      for (let angle=0;angle<360;angle+=15) {
        office.update({...state,members,angle})
        assert.equal(marks.length,n)
        const msg=[w,h,n,angle].join(' / ')
        for (const [i,m] of marks.entries()) {
          assert.ok(m.x>=m.size/2 && m.x+m.size/2<=w && m.y>=bar && m.y<=h,msg)
          for(const other of marks.slice(i+1)){
            assert.ok(Math.abs(m.x-other.x)>=(m.size+other.size)/2 || Math.abs(m.y-other.y)>=bar,msg)
          }
        }
        ++cases
      }
    }
  }
  t.diagnostic(cases+' projections, '+(coverage*100).toFixed(1)+'% software coverage')
  office.dispose()
  assert.equal(raf.size,0)
})
