// A virtual compiler host: resolution consults only the supplied snapshot and
// a fixed set of files that ship with AI Office. No project scripts or config.
import {readFileSync,readdirSync} from 'node:fs'
import {join,posix} from 'node:path'
import ts from 'typescript'

export function typecheck({files,entry}){
  const options={
    target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,
    moduleResolution:ts.ModuleResolutionKind.Bundler,
    strict:true,skipLibCheck:true,noEmit:true,allowJs:true,checkJs:false,
    allowImportingTsExtensions:true,jsx:ts.JsxEmit.ReactJSX,
    resolveJsonModule:true,types:[],lib:['lib.es2022.d.ts','lib.dom.d.ts','lib.dom.iterable.d.ts']
  }
  const sources=new Map()
  for(const [name,text] of files){
    // Manifests can influence module resolution. Ignore project loader rules.
    if(/(?:^|\/)package\.json$/i.test(name))continue
    sources.set('/project/'+name,text)
  }
  const modules=join(import.meta.dirname,'..','node_modules')
  const lib=join(modules,'typescript','lib')
  for(const name of readdirSync(lib)){
    if(/^lib[.a-z0-9-]*\.d\.ts$/.test(name))sources.set('/lib/'+name,readFileSync(join(lib,name),'utf8'))
  }
  for(const [dir,list] of [
    ['@types/react',['index','global','jsx-runtime','jsx-dev-runtime']],
    ['@types/react-dom',['index','client']],['csstype',['index']]
  ]){
    for(const name of list)sources.set('/node_modules/'+dir+'/'+name+'.d.ts',readFileSync(join(modules,dir,name+'.d.ts'),'utf8'))
  }
  const id=f=>posix.resolve('/project',f.replaceAll('\\','/'))
  const host={
    getSourceFile(name,target){
      const src=sources.get(id(name))
      return src===undefined?undefined:ts.createSourceFile(name,src,target,false)
    },
    getDefaultLibLocation:()=>'/lib',getDefaultLibFileName:()=>'/lib/lib.d.ts',
    getCurrentDirectory:()=>'/project',getCanonicalFileName:name=>name,
    getNewLine:()=>'\n',getDirectories:()=>[],useCaseSensitiveFileNames:()=>true,
    fileExists:name=>sources.has(id(name)),readFile:name=>sources.get(id(name)),writeFile:()=>{}
  }
  const program=ts.createProgram(['/project/'+entry],options,host)
  const errors=ts.getPreEmitDiagnostics(program).filter(x=>x.category===ts.DiagnosticCategory.Error)
  const count=program.getSourceFiles().filter(f=>f.fileName.startsWith('/project/')).length
  const warnings=errors.slice(0,7).map(d=>{
    let where=''
    if(d.file&&d.start!==undefined){
      const p=d.file.getLineAndCharacterOfPosition(d.start)
      where=d.file.fileName.replace(/^\/project\//,'')+':'+(p.line+1)+':'+(p.character+1)+' · '
    }
    return where+'TS'+d.code+' · '+ts.flattenDiagnosticMessageText(d.messageText,' ').slice(0,300)
  })
  if(!count&&!errors.length)return {ok:false,output:'没有可以检查的入口。'}
  return {ok:!errors.length,warnings:[],output:'严格类型检查 · '+count+' 个项目文件 · '+errors.length+' 个错误'+(warnings.length?'\n'+warnings.join('\n'):'')}
}
