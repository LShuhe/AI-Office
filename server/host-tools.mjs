import {spawn,execFile} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {clean as workspacePath,readText} from './workspace.mjs'

const windows=process.platform==='win32'
const system=path.join(process.env.SystemRoot||'C:\\Windows','System32')
const busy=new Set()
const requireValue=(ok,message)=>{if(!ok)throw Error(message)}
const badChars=/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]|\r(?!\n)/u

function text(value,limit){
  requireValue(typeof value==='string'&&value.isWellFormed()&&value.trim()&&value.length<=limit&&!badChars.test(value),
    '文本为空、过长或含不可见控制符。')
  return value
}

// Check both at proposal and execution time. Never ask Git to discover a repo
// above the approved folder or follow a .git link to another checkout.
function location(file,directory){
  try{
    const stat=fs.lstatSync(file)
    return !stat.isSymbolicLink()&&path.relative(file,fs.realpathSync.native(file))===''&&
      (directory?stat.isDirectory():stat.isFile()&&stat.nlink===1)
  }catch{return false}
}
function local(file){
  return typeof file==='string'&&path.isAbsolute(file)&&(!windows||/^[a-z]:[\\/]/i.test(file))
}
function blendFile(root,input){
  const relative=workspacePath(text(input,512),true)
  requireValue(/\.blend$/i.test(relative),'只支持项目内的 .blend 文件。')
  const pieces=relative.split('/')
  let file=root
  for(const [i,part] of pieces.entries()){
    file=path.join(file,part)
    requireValue(location(file,i<pieces.length-1),'找不到 Blender 文件或路径含链接。')
  }
  return relative
}
function branchName(value){
  const name=text(value,128)
  requireValue(/^[\p{L}\p{N}][\p{L}\p{N}._/-]*$/u.test(name)&&!name.includes('..')&&!/^HEAD$/i.test(name)&&
    name.split('/').every(p=>p&&!p.startsWith('.')&&!/(\.|\.lock)$/i.test(p)),'请使用普通本地分支名。')
  return name
}

// The complete returned JSON is the approval preview. No raw argv, executable,
// work directory, environment or shell options are accepted from the model.
export function prepareHost(root,obj){
  requireValue(local(root)&&path.resolve(root)!==path.parse(root).root&&location(root,true),'请指定真实的本地项目目录。')
  requireValue(obj&&typeof obj==='object'&&!Array.isArray(obj),'本机工具参数无效。')
  const {tool,action}=obj
  const only=(...keys)=>requireValue(Object.keys(obj).every(k=>k==='tool'||keys.includes(k)),'本机工具请求含多余参数。')
  if(tool==='shell'){
    only('command')
    return {tool,command:text(obj.command,6000)}
  }
  if(tool==='blender'){
    only('action','path')
    requireValue(['inspect','render'].includes(action),'Blender 仅支持检查场景和渲染预览。')
    return {tool,action,path:blendFile(root,obj.path)}
  }
  requireValue(tool==='git','未知本机工具。')
  const repo=path.join(root,'.git')
  requireValue(location(repo,true)&&location(path.join(repo,'HEAD'),false)&&!fs.existsSync(path.join(repo,'commondir')),
    '请直接选择独立 Git 仓库的根目录。暂不支持子目录或链接工作树。')
  if(['status','diff'].includes(action)){
    only('action')
    return {tool,action}
  }
  if(['branch','switch','merge'].includes(action)){
    if(action!=='merge'){
      only('action','branch')
      return {tool,action,branch:branchName(obj.branch)}
    }
    only('action','branch','strategy')
    const strategy=obj.strategy??'ff-only'
    requireValue(['ff-only','clean'].includes(strategy),'仅支持快进或预检无冲突合并。')
    return {tool,action,branch:branchName(obj.branch),strategy}
  }
  requireValue(action==='commit','不支持此 Git 操作。')
  only('action','paths','message')
  const message=text(obj.message,300)
  requireValue(Array.isArray(obj.paths)&&obj.paths.length>0&&obj.paths.length<=12,'一次提交需明确列出 1 至 12 份文本文件。')
  const paths=obj.paths.map(p=>{
    const file=workspacePath(text(p,512))
    readText(root,file)
    return file
  })
  requireValue(new Set(paths.map(p=>windows?p.toLowerCase():p)).size===paths.length,'提交文件重复。')
  return {tool,action,paths,message}
}

function environment(){
  const keys=['PATH','PATHEXT','SystemRoot','windir','ComSpec','ProgramData','ProgramFiles','APPDATA','LOCALAPPDATA',
    'USERPROFILE','USERNAME','HOMEDRIVE','HOMEPATH','HOME','USER','LANG','TMP','TEMP','TMPDIR','XDG_RUNTIME_DIR']
  const env=Object.fromEntries(keys.filter(k=>process.env[k]).map(k=>[k,process.env[k]]))
  env.NO_COLOR='1'
  return env
}
function binary(root,name,extra=[]){
  const override=process.env['AI_OFFICE_'+name.toUpperCase()+'_PATH']
  const dirs=(process.env.PATH||'').split(path.delimiter).map(d=>d.replace(/^"|"$/g,'')).filter(local)
  const candidates=override?[override]:[...dirs.map(d=>path.join(d,name+(windows?'.exe':''))),...extra]
  for(const file of candidates){
    if(!local(file)||windows&&!/\.exe$/i.test(file))continue
    try{
      const target=fs.realpathSync.native(file)
      const relative=path.relative(root,target)
      if(!(relative.startsWith('..'+path.sep)||path.isAbsolute(relative)))continue
      fs.accessSync(target,fs.constants.X_OK)
      if(fs.statSync(target).isFile())return target
    }catch{ /* Not installed here. */ }
  }
}
function stop(child){
  child.stdout.destroy()
  child.stderr.destroy()
  if(!child.pid||child.exitCode!==null||child.signalCode!==null)return
  if(windows){
    execFile(path.join(system,'taskkill.exe'),['/PID',String(child.pid),'/T','/F'],
      {env:environment(),windowsHide:true,timeout:1000},()=>{
        if(child.exitCode===null&&child.signalCode===null)child.kill()
      })
  }else{
    try{process.kill(-child.pid,'SIGKILL')}catch{child.kill('SIGKILL')}
  }
}
function execute({root,signal,env},program,args){
  signal.throwIfAborted()
  return new Promise((resolve,reject)=>{
    const child=spawn(program,args,{cwd:root,env,windowsHide:true,detached:!windows,shell:false,stdio:['ignore','pipe','pipe']})
    const cancel=()=>stop(child)
    signal.addEventListener('abort',cancel,{once:true})
    let out='',err='',failed=false
    // Drain both streams even after the preview fills, including verbose renders.
    child.stdout.setEncoding('utf8').on('data',chunk=>{if(out.length<65536)out=(out+chunk).slice(0,65536)})
    child.stderr.setEncoding('utf8').on('data',chunk=>{if(err.length<16384)err=(err+chunk).slice(0,16384)})
    child.on('error',()=>{failed=true})
    child.once('close',code=>{
      signal.removeEventListener('abort',cancel)
      if(signal.aborted)return reject(signal.reason)
      if(failed)return reject(Error('无法启动本机程序，请检查安装路径和执行权限。'))
      if(code!==0)return reject(Error('进程未正常完成，退出码 '+(code??'未知')+'\n'+err+'\n'+out))
      resolve(out)
    })
  })
}

async function git(ctx,spec){
  const {root,env}=ctx
  const program=binary(root,'git')
  requireValue(program,'未找到 Git，请设置 AI_OFFICE_GIT_PATH。')
  Object.assign(env,{GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0',GIT_NO_LAZY_FETCH:'1',GIT_ALLOW_PROTOCOL:''})
  const call=(...args)=>execute(ctx,program,['--no-pager','--literal-pathspecs','-c','core.fsmonitor=false',
    '-c','core.quotepath=false','-c','maintenance.auto=false','-c','submodule.recurse=false',...args])
  const top=(await call('rev-parse','--show-toplevel')).trim()
  requireValue(top&&path.relative(root,top)==='','仓库工作目录与授权目录不同。')
  const {action,branch}=spec
  const status=['status','--porcelain=v1','--untracked-files=normal']
  if(action==='status')return call(...status,'--branch')
  if(action==='diff'){
    const diff=['diff','--no-ext-diff','--no-textconv','--ignore-submodules=all']
    return '未暂存\n'+await call(...diff)+'\n已暂存\n'+await call(...diff,'--cached')
  }
  const interrupted=['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-merge','rebase-apply','sequencer','index.lock']
  requireValue(!interrupted.some(k=>fs.existsSync(path.join(root,'.git',k))),'仓库有未完成的操作，请先手动处理。')
  if(action==='branch'){
    await call('branch','--no-track','--',branch,'HEAD')
    return '已创建本地分支 '+branch+'，当前分支未切换。'
  }
  if(action==='commit'){
    requireValue(!(await call('diff','--cached','--name-only','--no-ext-diff','--no-textconv')).trim(),
      '暂存区已有改动，请先手动处理，避免混入本次提交。')
    await call('var','GIT_AUTHOR_IDENT')
    await call('var','GIT_COMMITTER_IDENT')
    await call('add','--',...spec.paths)
    try{return await call('commit','--only','-m',spec.message,'--',...spec.paths)}
    catch(err){throw Error('提交未确认成功，请核对指定文件的暂存状态。\n'+err.message)}
  }
  requireValue(!(await call(...status)).trim(),'工作区不干净，请先处理已有变更和未跟踪文件。')
  const ref='refs/heads/'+branch
  await call('show-ref','--verify',ref)
  if(action==='switch'){
    await call('switch','--no-guess','--no-overwrite-ignore','--',branch)
    return '已切换至本地分支 '+branch
  }
  await call('symbolic-ref','--quiet','HEAD')
  if(spec.strategy==='clean'){
    const resolveRef=async name=>(await call('rev-parse','--verify',name+'^{commit}')).trim()
    const before=await resolveRef('HEAD')
    const incoming=await resolveRef(ref)
    // Compute in the object store first. An ordinary conflict must not
    // leave an index with unresolved stages or start an interactive merge.
    try{await call('merge-tree','--write-tree',before,incoming)}
    catch(error){
      ctx.signal.throwIfAborted()
      throw Error('合并预检发现冲突或无法完成，未开始合并。\n'+error.message)
    }
    requireValue(before===await resolveRef('HEAD')&&incoming===await resolveRef(ref)&&!(await call(...status)).trim(),
      '预检期间工作区或分支发生变化，请重新检查。')
    return call('merge','--ff','--no-autostash','--no-overwrite-ignore','--no-edit','--',incoming)
  }
  return call('merge','--ff-only','--no-autostash','--no-overwrite-ignore','--no-edit','--',ref)
}

async function blenderPath(ctx){
  const found=binary(ctx.root,'blender')
  if(found||!windows||process.env.AI_OFFICE_BLENDER_PATH)return found
  // Discover the registered binary without ever executing the file association.
  const reg=key=>execute(ctx,path.join(system,'reg.exe'),['query','HKCR\\'+key,'/ve'])
  try{
    const kind=(await reg('.blend')).match(/REG_SZ\s+(blender\.[\d.]+|blendfile)\s*$/im)?.[1]
    if(kind){
      const command=await reg(kind+'\\shell\\open\\command')
      const dir=command.match(/REG_SZ\s+"?([A-Z]:\\[^"\r\n]+)\\blender(?:-launcher)?\.exe\b/i)?.[1]
      if(dir)return binary(ctx.root,'blender',[path.join(dir,'blender.exe')])
    }
  }catch{ctx.signal.throwIfAborted()}
}

const sceneScript=[
  'import bpy,itertools,json,sys',
  's=bpy.context.scene',
  'r=s.render',
  'info=dict(scene=s.name,objects=len(s.objects),sample=[o.name for o in itertools.islice(s.objects,24)],camera=s.camera.name if s.camera else None,frame=s.frame_current,engine=r.engine,width=r.resolution_x,height=r.resolution_y)',
  'print("AI_OFFICE_SCENE="+json.dumps(info))',
  'if sys.argv[-1] != "inspect":',
  '    r.use_compositing=r.use_sequencer=r.use_multiview=False',
  '    scale=min(r.resolution_percentage/100,1280/max(r.resolution_x,r.resolution_y))',
  '    r.resolution_x,r.resolution_y=max(1,int(r.resolution_x*scale)),max(1,int(r.resolution_y*scale))',
  '    r.resolution_percentage=100',
  '    if hasattr(s,"cycles"): s.cycles.samples=min(s.cycles.samples,32)',
  '    r.image_settings.file_format="PNG"',
  // Save the rendered image to a literal path. RenderSettings.filepath expands
  // braces such as Windows sandbox directory names as Blender templates.
  '    r.filepath="//preview.png"',
  '    bpy.ops.render.render()',
  '    bpy.data.images["Render Result"].save_render(filepath=sys.argv[-1],scene=s)'
].join('\n')

async function blender(ctx,spec){
  const program=await blenderPath(ctx)
  requireValue(program,'未找到 Blender，请设置 AI_OFFICE_BLENDER_PATH。')
  const render=spec.action==='render'
  const file=path.join(ctx.root,blendFile(ctx.root,spec.path))
  const dir=render?fs.mkdtempSync(path.join(ctx.root,'ai-office-render-')):null
  const output=render?path.join(dir,'preview.png'):'inspect'
  try{
    const result=await execute(ctx,program,['--background','--factory-startup','--disable-autoexec','--offline-mode',file,
      '--python-exit-code','15','--python-expr',sceneScript,'--',output])
    const info=result.match(/^AI_OFFICE_SCENE=(.+)$/m)?.[1]
    requireValue(info,'Blender 未返回场景信息。')
    if(render)requireValue(location(output,false)&&fs.statSync(output).size>0,'Blender 没有生成预览图。')
    return '场景 '+JSON.stringify(JSON.parse(info))+(render?'\n已渲染 '+path.relative(ctx.root,output).split(path.sep).join('/'):'')
  }catch(error){
    if(dir)try{fs.rmdirSync(dir)}catch{ /* Never remove non-empty output. */ }
    throw error
  }
}

function redact(value){
  const safe=String(value)
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'')
    .replace(/[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,'')
    .replace(/-----BEGIN [^\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\r\n]*PRIVATE KEY-----|$)/gi,'[私钥已隐藏]')
    .replace(/(https?:\/\/)[^/\s@]+@/gi,'$1[已隐藏]@')
    .replace(/\b(?:sk-[\w-]{16,}|gh[pousr]_[\w]{16,}|github_pat_\w{16,}|AKIA[A-Z0-9]{16}|bearer\s+\S+)/gi,'[已隐藏]')
    .replace(/(?:api[-_]?key|secret|password|passwd|authorization|token|cookie)["']?\s*[:=][^\r\n]*/gi,'[凭据已隐藏]')
    .trim()
  return safe.length>8000?safe.slice(0,7980)+'\n…[输出已截断]':safe
}

// Must only be called with the server-held spec after individual human approval.
// Shell, Git and Blender run with local user privileges, outside the JS sandbox.
export async function runHost({root,spec,signal}){
  signal?.throwIfAborted()
  spec=prepareHost(root,spec)
  const id=windows?path.resolve(root).toLowerCase():path.resolve(root)
  requireValue(!busy.has(id),'同一项目有其他本机操作正在运行。')
  const timeout=AbortSignal.timeout(spec.tool==='blender'?180000:60000)
  const ctx={root,signal:signal?AbortSignal.any([timeout,signal]):timeout,env:environment()}
  busy.add(id)
  try{
    let result
    if(spec.tool==='git')result=await git(ctx,spec)
    else if(spec.tool==='blender')result=await blender(ctx,spec)
    else{
      const setup="[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\n$OutputEncoding = [Console]::OutputEncoding\n$ErrorActionPreference = 'Stop'\n"
      result=windows?await execute(ctx,path.join(system,'WindowsPowerShell','v1.0','powershell.exe'),
        ['-NoLogo','-NoProfile','-NonInteractive','-Command',setup+spec.command]):await execute(ctx,'/bin/sh',['-c',spec.command])
    }
    return redact(result)||'执行成功，无标准输出。'
  }catch(error){
    signal?.throwIfAborted()
    if(timeout.aborted)throw Error('本机工具执行超时，请核对本机实际状态。')
    throw Error(redact(error.message))
  }finally{busy.delete(id)}
}
