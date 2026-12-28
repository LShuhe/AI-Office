import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, posix } from 'node:path'
import { createRequire } from 'node:module'
import { clean as projectPath } from './workspace.mjs'

const app = dirname(import.meta.dirname)
const MiB = 1024 * 1024
const scripts = /\.(?:[cm]?[jt]s|[jt]sx)$/i
const html = /\.html?$/i
const text = (s,n=420) => String(s).slice(0,n).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ')
const failure = output => ({ok:false,output})
const cancel = () => new DOMException('本次执行已取消。','AbortError')

class ProjectError extends Error {}
function ensure(ok,message) {
  if (!ok) throw new ProjectError(message)
}

// Compile and execute in separate processes. Only the compiler can start the
// bundled esbuild binary. Candidate JS is loaded exclusively inside QuickJS.
function child(compile, payload, signal) {
  return new Promise((resolve,reject)=>{
    if(signal?.aborted)return reject(cancel())
    const worker = compile ? import.meta.filename : join(import.meta.dirname,'project-worker.mjs')
    const args = ['--permission','--no-addons','--max-old-space-size=192',
      '--allow-fs-read='+join(app,'node_modules'),'--allow-fs-read='+join(app,'package.json'),
      '--allow-fs-read='+worker]
    if(compile){
      args.push('--allow-fs-read='+join(import.meta.dirname,'workspace.mjs'))
      if(payload.command==='typecheck')args.push('--allow-fs-read='+join(import.meta.dirname,'typecheck.mjs'))
      else args.push('--allow-child-process')
    }
    const env=process.platform==='win32'?{SystemRoot:process.env.SystemRoot}:{}
    const proc=spawn(process.execPath,[...args,worker],{
      cwd:import.meta.dirname,windowsHide:true,env,shell:false,stdio:['pipe','pipe','ignore']
    })
    let data='',fault
    function stop(message) {
      fault??=message
      if(!proc.killed)proc.kill('SIGKILL')
    }
    const abort=()=>stop('已取消。')
    signal?.addEventListener('abort',abort,{once:true})
    const timer=setTimeout(()=>stop(compile?'构建超过 12 秒，已停止。':'执行进程超过 6 秒，已停止。'),compile?12000:6000)
    proc.on('error',()=>{fault='无法启动项目工具。'})
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data',chunk=>{
      if(!fault)data+=chunk
      if(data.length>(compile?20*MiB:65536))stop('工具输出过长。')
    })
    proc.on('close',status=>{
      clearTimeout(timer)
      signal?.removeEventListener('abort',abort)
      if(signal?.aborted)return reject(cancel())
      if(fault)return resolve(failure(fault))
      try {
        if(status===0)return resolve(JSON.parse(data))
      } catch {}
      resolve(failure((compile?'构建':'程序')+'进程未正常完成，请检查依赖或缩小项目。'))
    })
    proc.stdin.on('error',()=>{fault??='项目工具未能读取输入。'})
    proc.stdin.end(JSON.stringify(payload))
  })
}

export async function runBuild({files,entry,command,code='',signal,onLine}) {
  const lines=[]
  function emit(line){
    if(signal?.aborted)throw cancel()
    const message=text(line,640)
    lines.push(message)
    onLine?.(message)
    if(signal?.aborted)throw cancel()
  }
  function finish(ok,webFiles){
    return {ok, output:lines.join('\n'), ...(webFiles?{webFiles}:{})}
  }
  if(signal?.aborted)throw cancel()
  try {
    ensure(['run','test','build','typecheck'].includes(command),'不支持的项目命令。')
    if(command==='typecheck')ensure(/\.(?:[cm]?ts|tsx)$/i.test(entry),'类型检查需要 TypeScript 入口。')
    ensure(Array.isArray(files)&&files.length>0&&files.length<=600,'快照应包含 1 至 600 份文件。')
    ensure(typeof code==='string'&&Buffer.byteLength(code)<=16384,'测试脚本最多 16 KiB。')
    ensure(command==='test'||!code,'仅 test 可以指定断言。')
    ensure(scripts.test(entry)||(command==='build'&&html.test(entry)),'请选择 JS、TS、JSX 或 TSX 入口。HTML 仅可用于构建和浏览器测试。')
    const snapshot=new Map()
    let size=0
    for(const f of files){
      ensure(f&&typeof f.content==='string'&&projectPath(f.path)===f.path,'文件快照无效。')
      ensure(!snapshot.has(f.path),'快照存在重名文件。')
      const bytes=Buffer.byteLength(f.content)
      size+=bytes
      ensure(bytes<=256*1024&&size<=12*MiB,'快照超出单文件 256 KiB 或总计 12 MiB 上限。')
      snapshot.set(f.path,f.content)
    }
    ensure(snapshot.has(entry),'快照中缺少入口文件 '+text(entry))
    emit((command==='typecheck'?'检查 ':'构建 ')+entry+' · 使用成员快照')
    const built=await child(true,{entry,command,files:[...snapshot],code},signal)
    if(!built.ok){emit(built.output);return finish(false)}
    emit(built.output)
    if(command==='typecheck')return finish(true)
    for(const message of built.warnings)emit('警告 · '+message)
    if(command==='build'){
      if(!html.test(entry))return finish(true)
      for(const [path,content] of built.assets)snapshot.set(path,content)
      return finish(true,[...snapshot].map(([path,content])=>({path,content})))
    }
    emit(command==='test'?'运行同步测试 · QuickJS':'启动程序 · QuickJS')
    const result=await child(false,{command,code,source:built.source,names:built.names},signal)
    for(const line of result.logs??[])emit(line)
    emit(result.output)
    return finish(result.ok)
  } catch(error) {
    if(signal?.aborted)throw cancel()
    emit(error instanceof ProjectError?error.message:'快照或构建输入无效。')
    return finish(false)
  }
}

const libraries = new Map([
  ['react','react/cjs/react.production.js'],
  ['react/jsx-runtime','react/cjs/react-jsx-runtime.production.js'],
  ['react/jsx-dev-runtime','react/cjs/react-jsx-dev-runtime.production.js'],
  ['react-dom','react-dom/cjs/react-dom.production.js'],
  ['react-dom/client','react-dom/cjs/react-dom-client.production.js'],
  ['scheduler','scheduler/cjs/scheduler.production.js']
])
function builtIn(name){
  const [pkg,...parts]=libraries.get(name).split('/')
  let resolve=createRequire(import.meta.url)
  if(pkg==='scheduler')resolve=createRequire(resolve.resolve('react-dom/package.json'))
  return readFileSync(join(dirname(resolve.resolve(pkg+'/package.json')),...parts),'utf8')
}

function localPath(snapshot,from,request,web=false){
  const bad='不允许外部路径或越过项目边界 · '+text(request,100)
  if(web){
    try {request=decodeURIComponent(request.split(/[?#]/,1)[0])}
    catch {throw new ProjectError(bad)}
  }
  ensure(request&&!/[\\:*?\u0000-\u001f]/.test(request)&&!request.startsWith('//'),bad)
  ensure(web||request.startsWith('./')||request.startsWith('../'),'仅允许快照内的相对导入和内置 React 依赖 · '+text(request,100))
  const file=request.startsWith('/')?posix.normalize(request.slice(1)):posix.join(posix.dirname(from),request)
  ensure(file!=='..'&&!file.startsWith('../')&&!file.startsWith('/'),bad)
  const candidates=[file]
  if(!web){
    if(/\.js$/.test(file))candidates.push(file.slice(0,-3)+'.ts',file.slice(0,-3)+'.tsx')
    for(const suffix of ['.tsx','.ts','.jsx','.js','.mjs','.cjs','.json']){
      candidates.push(file+suffix,file+'/index'+suffix)
    }
  }
  const match=candidates.find(n=>snapshot.has(n))
  ensure(match,'找不到快照模块 '+text(request,120)+' · 引用自 '+text(from,120))
  return match
}

// A concatenated import("./" + x) may trigger esbuild's filesystem glob before
// onResolve. Reject dynamic paths before handing any candidate JS to the bundler.
function inspect(ts,file,source,execute,classic=false){
  const tree=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true)
  function fail(node,message){
    const {line,character}=tree.getLineAndCharacterOfPosition(node.getStart(tree))
    throw new ProjectError(file+':'+(line+1)+':'+(character+1)+' · '+message)
  }
  const diagnostic=tree.parseDiagnostics[0]
  if(diagnostic){
    const {line,character}=tree.getLineAndCharacterOfPosition(diagnostic.start??0)
    throw new ProjectError(file+':'+(line+1)+':'+(character+1)+' · '+ts.flattenDiagnosticMessageText(diagnostic.messageText,' '))
  }
  if(classic&&ts.isExternalModule(tree))fail(tree,'含模块语法的脚本需要 type="module"。')
  function visit(node){
    const requireName=ts.isIdentifier(node)&&node.text==='require'&&!ts.isTypeOfExpression(node.parent)
    if(requireName||node.kind===ts.SyntaxKind.ImportKeyword){
      const call=node.parent
      if(!ts.isCallExpression(call)||call.expression!==node||call.arguments.length!==1||
          !ts.isStringLiteral(call.arguments[0]))fail(node,'只允许静态模块路径，不能动态拼接或间接加载。')
      if(classic)fail(node,'请使用 type="module" 和静态导入。')
      if(execute&&node.kind===ts.SyntaxKind.ImportKeyword)fail(node,'同步执行请使用静态导入。')
    }
    if(execute&&(node.kind===ts.SyntaxKind.AsyncKeyword||ts.isAwaitExpression(node)))fail(node,'仅支持同步程序，网页异步操作请使用浏览器测试。')
    ts.forEachChild(node,visit)
  }
  visit(tree)
}

function snapshotPlugin(ts,snapshot,entries,execute){
  const problem=e=>({errors:[{text:e instanceof ProjectError?text(e.message):'无法读取快照模块或内置依赖。'}]})
  const classic=new Set(entries.filter(x=>x.classic).map(x=>x.file))
  return {name:'office',setup(build){
    build.onResolve({filter:/.*/},args=>{
      try {
        const {path,kind,importer,namespace}=args
        if(kind==='entry-point'){
          const item=entries.find(x=>x.id===path)
          ensure(item,'找不到入口。')
          return {path:item.file,namespace:'snapshot'}
        }
        ensure(namespace==='snapshot'||namespace==='bundled','禁止从磁盘解析模块。')
        const css=['url-token','import-rule','composes-from'].includes(kind)
        if(!css&&libraries.has(path)&&(path!=='scheduler'||namespace==='bundled'))return {path,namespace:'bundled'}
        if(kind==='url-token'&&/^(?:#|data:image\/(?:svg\+xml|png|jpeg|gif|webp)[;,])/i.test(path))return {path,external:true}
        ensure(namespace==='snapshot','内置包依赖不可用。')
        return {path:localPath(snapshot,importer,path,css),namespace:'snapshot'}
      }catch(e){return problem(e)}
    })
    build.onLoad({filter:/.*/},args=>{
      try{
        const {path,namespace}=args
        if(namespace==='bundled'&&libraries.has(path))return {contents:builtIn(path),loader:'js'}
        ensure(namespace==='snapshot'&&snapshot.has(path),'禁止从磁盘加载模块。')
        const contents=snapshot.get(path)
        let loader=posix.extname(path).slice(1).toLowerCase()
        if(scripts.test(path)){
          inspect(ts,path,contents,execute,classic.has(path))
          loader=loader.replace(/^[cm]([jt]s)$/,'$1')
        }else if(loader==='svg')loader='dataurl'
        else ensure(['json','css'].includes(loader),'不支持这种依赖类型 · '+text(path))
        return {contents,loader}
      }catch(e){return problem(e)}
    })
  }}
}

// Keep classic scripts intact. Moving them into a module would hide window
// globals used by later inline handlers. Only modules and CSS are rewritten.
function htmlEntries(parse,snapshot,entry,entries){
  const source=snapshot.get(entry)
  const nodes=[parse(source,{sourceCodeLocationInfo:true})],changes=[]
  while(nodes.length){
    const node=nodes.pop()
    if(node.childNodes)for(let i=node.childNodes.length-1;i>=0;i--)nodes.push(node.childNodes[i])
    const tag=node.tagName
    if(!['script','link','style','base'].includes(tag))continue
    const attr=k=>node.attrs.find(a=>a.name===k)?.value
    if(tag==='base'){
      ensure(attr('href')===undefined,'离线网页不支持 base href，请使用项目内的相对路径。')
      continue
    }
    if(tag==='link'&&!attr('rel')?.toLowerCase().split(/\s+/).includes('stylesheet'))continue
    const type=attr('type')?.trim().toLowerCase()||''
    if(tag==='script'&&['application/json','application/ld+json'].includes(type))continue
    const module=type==='module',classic=tag==='script'&&!module
    if(classic)ensure(!type||/^(?:text|application)\/(?:java|ecma)script$/.test(type),'不支持的网页脚本类型 · '+text(type))
    if(tag==='style')ensure(!type||type==='text/css','不支持的样式类型 · '+text(type))
    const key=tag==='script'?'src':'href'
    const href=attr(key)
    const loc=node.sourceCodeLocation
    ensure(loc?.startTag&&(tag==='link'||loc.endTag),'网页脚本或样式标签未闭合。')
    let file
    if(href!==undefined){
      file=localPath(snapshot,entry,href,true)
      if(tag==='script'){
        ensure(scripts.test(file),'网页脚本必须是 JS 或 TS 系列文件。')
        if(classic)ensure(/\.[cm]?js$/i.test(file),'TS 和 JSX 脚本需要 type="module"。')
      }else ensure(/\.css$/i.test(file),'样式表必须是本地 CSS 文件。')
    }else{
      ensure(tag!=='link','样式表缺少 href。')
      const content=source.slice(loc.startTag.endOffset,loc.endTag.startOffset)
      if(!content.trim())continue
      file=entry+'-inline-'+loc.startLine+'-'+loc.startCol+(tag==='style'?'.css':'.js')
      ensure(!snapshot.has(file),'内联资源和文件名冲突。')
      snapshot.set(file,content)
    }
    let item=entries.find(e=>e.file===file&&e.classic===classic)
    if(!item){
      ensure(entries.length<48,'网页包含超过 48 个脚本或样式入口。')
      item={id:'part-'+entries.length,file,classic}
      entries.push(item)
    }
    if(classic||tag==='style')continue
    ensure(!attr('integrity'),'离线重建会改变资源内容，无法沿用 integrity 校验。')
    changes.push({loc,item,key,href})
  }
  return assets=>{
    const edits=[]
    for(const {loc,item,key,href} of changes){
      const url='/'+assets+'/'+item.id
      const ref=key+'="'+url+(key==='src'?'.js':'.css')+'"'
      if(href===undefined){
        edits.push([loc.startTag.endOffset-1,loc.endTag.startOffset,' '+ref+'>'])
      }else{
        const attr=loc.attrs[key]
        edits.push([attr.startOffset,attr.endOffset,ref])
      }
      if(key==='src'&&item.css)edits.push([loc.startOffset,loc.startOffset,'<link rel="stylesheet" href="'+url+'.css">'])
    }
    let next=source
    for(const [start,end,value] of edits.sort((a,b)=>b[0]-a[0]))next=next.slice(0,start)+value+next.slice(end)
    return next
  }
}

function diagnostic({location:l,text:message}){
  const file=l?.file?.replace(/^snapshot:/,'')
  return text((file?file+':'+l.line+':'+(l.column+1)+' · ':'')+message)
}

async function compile({files,entry,command,code}){
  if(command==='typecheck'){
    const {typecheck}=await import('./typecheck.mjs')
    return typecheck({files,entry})
  }
  const snapshot=new Map(files),entries=[]
  const isPage=html.test(entry)
  let render
  if(isPage){
    const {parse}=await import('parse5')
    render=htmlEntries(parse,snapshot,entry,entries)
    if(!entries.length)return {ok:true,output:'HTML 解析完成 · 无本地脚本和样式入口',warnings:[],assets:[]}
  }else entries.push({id:'main',file:entry})
  const [{default:ts},esbuild]=await Promise.all([import('typescript'),import('esbuild')])
  if(code)inspect(ts,'assert.js',code,true,true)
  let outdir='office-bundle'
  while(files.some(([name])=>name===outdir||name.startsWith(outdir+'/')))outdir+='-x'
  const result=await esbuild.build({
    entryPoints:entries.map(e=>({in:e.id,out:e.id})),
    bundle:true,splitting:isPage,write:false,outdir,metafile:true,logLevel:'silent',
    format:'esm',target:'es2022',platform:'browser',charset:'utf8',jsx:'automatic',
    minify:command==='build',tsconfigRaw:{compilerOptions:{verbatimModuleSyntax:true}},
    logOverride:{'unsupported-dynamic-import':'error','unsupported-require-call':'error','import-is-undefined':'error','css-syntax-error':'error'},
    plugins:[snapshotPlugin(ts,snapshot,entries,command!=='build')]
  })
  const warnings=result.warnings.slice(0,4).map(diagnostic)
  const outputs=Object.entries(result.metafile.outputs)
  const total=outputs.reduce((n,[,o])=>n+o.bytes,0)
  ensure(total<=8*MiB&&outputs.every(([,o])=>o.bytes<=4*MiB),'构建结果过大，请缩小模块。')
  const size=Object.keys(result.metafile.inputs).length+' 个模块 · '+outputs.length+' 个产物 · '+total+' 字节'
  const response={ok:true,output:'构建成功 · '+size,warnings}
  if(isPage){
    const assets=result.outputFiles.map(f=>[outdir+'/'+posix.basename(f.path.replaceAll('\\','/')),f.text])
    for(const e of entries)e.css=assets.some(([name])=>name===outdir+'/'+e.id+'.css')
    response.assets=[...assets,[entry,render(outdir)]]
  }else if(command!=='build'){
    const output=result.outputFiles.find(x=>x.path.endsWith('main.js'))
    const meta=outputs.find(([name])=>name.endsWith('main.js'))?.[1]
    ensure(output&&meta&&output.contents.length<=2*MiB,'缺少执行产物或产物大于 2 MiB。')
    response.source=output.text
    response.names=meta.exports
  }
  return response
}

if(import.meta.main){
  let data=''
  process.stdin.setEncoding('utf8')
  for await(const part of process.stdin){
    data+=part
    if(data.length>26*MiB)process.exit(1)
  }
  try{
    process.stdout.write(JSON.stringify(await compile(JSON.parse(data))))
  }catch(error){
    const reason=error instanceof ProjectError?text(error.message):
      error.errors?.slice(0,3).map(diagnostic).join(' · ')||'编译器未能解析项目，请检查源码及工作台依赖。'
    process.stdout.write(JSON.stringify(failure('构建失败 · '+reason)))
  }
}
