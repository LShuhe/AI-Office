import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import {prepareHost,runHost} from '../server/host-tools.mjs'

const windows=process.platform==='win32'
const git=(action,extra={})=>({tool:'git',action,...extra})
const shell=command=>({tool:'shell',command})
function sample(t){
  const base=fs.realpathSync.native(os.tmpdir())
  const root=fs.mkdtempSync(path.join(base,'ai-office-host-'))
  t.after(()=>{
    assert.equal(path.dirname(fs.realpathSync.native(root)),base)
    assert.match(path.basename(root),/^ai-office-host-\w+$/)
    fs.rmSync(root,{recursive:true,force:true,maxRetries:4})
  })
  const write=(file,value)=>fs.writeFileSync(path.join(root,file),value)
  const execute=(spec,signal)=>runHost({root,spec,signal})
  return {root,write,execute}
}

function repository(t){
  const fixture=sample(t)
  const {root,write}=fixture
  // Never inherit a linked repository or index from a developer's environment.
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^GIT_/i.test(key)))
  const cli=(...args)=>execFileSync('git',args,{cwd:root,env,windowsHide:true,encoding:'utf8',stdio:'pipe'}).trim()
  cli('init','-b','main')
  cli('config','user.name','Office Demo')
  cli('config','user.email','demo@example.invalid')
  cli('config','commit.gpgsign','false')
  cli('config','core.hooksPath',path.join(root,'.git','fixture-hooks'))
  write('one.txt','v1\n')
  cli('add','--','one.txt')
  cli('commit','-m','initial')
  return {...fixture,cli}
}

test('本机请求严格校验，保留真正执行的命令，拒绝额外参数和路径转义',async t=>{
  const {root,write,execute}=sample(t)
  const req=shell('  echo "本机"\n  echo second  ')
  assert.deepEqual(prepareHost(root,req),req)
  for(const obj of [null,{},shell(''),shell('echo\u202eabc'),shell('echo\u0000test'),shell('x'.repeat(6001)),
    {...req,cwd:'..'},{...req,env:{}},{tool:'blender',path:'../scene.blend',action:'inspect'},
    {tool:'blender',path:'scene.blend',action:'script'},git('status')]){
    assert.throws(()=>prepareHost(root,obj))
  }
  const spec={tool:'blender',action:'render',path:'draft.blend'}
  write('draft.blend','placeholder')
  assert.deepEqual(prepareHost(root,spec),spec)
  fs.unlinkSync(path.join(root,'draft.blend'))
  await assert.rejects(execute(spec),/找不到 Blender 文件/)
  assert.throws(()=>prepareHost(path.parse(root).root,req))
})

test('真实终端使用样例工作目录和精简环境，隐藏凭据并限制输出',async t=>{
  const {write,execute}=sample(t)
  write('sample.txt','office-local')
  process.env.AI_OFFICE_TEST_PRIVATE='must-not-leak'
  t.after(()=>{delete process.env.AI_OFFICE_TEST_PRIVATE})
  const result=await execute(shell(windows?
    "Get-Content -LiteralPath sample.txt\nWrite-Output '测试输出'\nWrite-Output $env:AI_OFFICE_TEST_PRIVATE\nWrite-Output 'Authorization: Bearer placeholder-value'\nWrite-Output ('x' * 10000)":
    'cat sample.txt; echo 测试输出; echo "$AI_OFFICE_TEST_PRIVATE"; echo "Authorization: Bearer placeholder-value"; head -c 10000 /dev/zero | tr "\\000" x'))
  assert.match(result,/office-local/)
  assert.match(result,/测试输出/)
  assert.doesNotMatch(result,/must-not-leak|placeholder-value/)
  assert.match(result,/截断/)
  assert.ok(result.length<=8000)
  await assert.rejects(execute(shell(windows?"throw 'password=secret-value'":"echo password=secret-value >&2; exit 2")),
    e=>e.message.includes('退出码')&&!e.message.includes('secret-value'))
})

test('同一项目本机操作互斥，可随任务取消并释放',async t=>{
  const {execute}=sample(t)
  const controller=new AbortController()
  const wait=execute(shell(windows?'Start-Sleep -Seconds 15':'sleep 15'),controller.signal)
  await assert.rejects(execute(shell('echo test')),/其他本机操作/)
  controller.abort()
  await assert.rejects(wait,{name:'AbortError'})
  assert.equal(await execute(shell('echo finished')),'finished')
  await assert.rejects(execute(shell('echo unused'),controller.signal),{name:'AbortError'})
})

test('Git 仅接受独立仓库、本地分支和指定文本文件，拒绝外部工作树及参数注入',t=>{
  const {root,write}=repository(t)
  fs.mkdirSync(path.join(root,'src'))
  assert.throws(()=>prepareHost(path.join(root,'src'),git('status')),/仓库/)
  write('src/.git','gitdir: ../.git')
  assert.throws(()=>prepareHost(path.join(root,'src'),git('status')),/仓库/)
  for(const branch of ['HEAD','--force','-','main~2','foo..bar','a//b','..','a/.hidden','feature.lock','bad;echo foo']){
    assert.throws(()=>prepareHost(root,git('branch',{branch})))
  }
  write('secret.txt','hidden')
  for(const obj of [git('push'),git('status',{branch:'a'}),git('switch',{branch:'main',force:true}),
    ...[['secret.txt'],['../outside.txt'],['.git/config'],['.'],['one.txt','one.txt'],[],['*']].map(paths=>git('commit',{paths,message:'unsafe'}))]){
    assert.throws(()=>prepareHost(root,obj))
  }
})

test('Git 实际建分支、切换、检查差异、只提交指定文件、快进合并',async t=>{
  const {cli,execute,write}=repository(t)
  const feature={branch:'topic/score'}
  const main={branch:'main'}
  assert.match(await execute(git('status')),/main/)
  await execute(git('branch',feature))
  assert.equal(cli('branch','--show-current'),'main')
  await execute(git('switch',feature))
  assert.equal(cli('branch','--show-current'),feature.branch)
  write('one.txt','v2\n')
  write('score test.txt','score 5\n')
  assert.match(await execute(git('diff')),/\+v2/)
  await assert.rejects(execute(git('switch',main)),/工作区不干净/)
  await execute(git('commit',{paths:['score test.txt'],message:'新增计分测试'}))
  assert.equal(cli('show','HEAD:score test.txt'),'score 5')
  assert.equal(cli('show','HEAD:one.txt'),'v1')
  assert.match(cli('status','--porcelain'),/one.txt/)
  await execute(git('commit',{paths:['one.txt'],message:'v2'}))
  await execute(git('switch',main))
  assert.equal(cli('show','HEAD:one.txt'),'v1')
  await execute(git('merge',feature))
  assert.equal(cli('show','HEAD:one.txt'),'v2')
  assert.equal(cli('rev-parse','HEAD'),cli('rev-parse',feature.branch))
  assert.equal(cli('status','--porcelain'),'')
})

test('Git 已暂存或分叉时不覆盖已有变更，不启动冲突合并',async t=>{
  const {root,cli,execute,write}=repository(t)
  const feature={branch:'other'}
  await execute(git('branch',feature))
  write('one.txt','main change\n')
  cli('add','--','one.txt')
  write('extra.txt','keep this\n')
  await assert.rejects(execute(git('commit',{paths:['extra.txt'],message:'no'})),/暂存区/)
  assert.equal(cli('diff','--cached','--name-only'),'one.txt')
  await assert.rejects(execute(git('merge',feature)),/工作区不干净/)
  cli('add','--','extra.txt')
  cli('commit','-m','main')
  await execute(git('switch',feature))
  write('one.txt','independent change\n')
  await execute(git('commit',{paths:['one.txt'],message:'other'}))
  const head=cli('rev-parse','HEAD')
  await assert.rejects(execute(git('merge',{branch:'main'})),/退出码/)
  await assert.rejects(execute(git('merge',{branch:'main',strategy:'clean'})),/未开始合并/)
  assert.equal(cli('rev-parse','HEAD'),head)
  assert.equal(cli('status','--porcelain'),'')
  assert.equal(fs.existsSync(path.join(root,'.git','MERGE_HEAD')),false)
})

test('明确批准无冲突合并后，分叉的两个分支都进入合并提交',async t=>{
  const {cli,execute,write}=repository(t)
  await execute(git('branch',{branch:'topic'}))
  write('one.txt','主线改动\n')
  await execute(git('commit',{paths:['one.txt'],message:'main work'}))
  const main=cli('rev-parse','HEAD')
  await execute(git('switch',{branch:'topic'}))
  write('two.txt','并行改动\n')
  await execute(git('commit',{paths:['two.txt'],message:'topic work'}))
  const topic=cli('rev-parse','HEAD')
  await execute(git('merge',{branch:'main',strategy:'clean'}))
  assert.equal(cli('rev-parse','HEAD^1'),topic)
  assert.equal(cli('rev-parse','HEAD^2'),main)
  assert.equal(cli('status','--porcelain'),'')
})

// Optional, only on a machine with an explicitly selected Blender installation.
if(process.env.AI_OFFICE_TEST_BLENDER){
  test('Blender 在临时样例上检查场景并渲染，原文件保持不变',async t=>{
    const {root,execute}=sample(t)
    const input=path.join(root,'scene.blend')
    const code=[
      'import bpy,sys',
      's=bpy.context.scene',
      's.render.engine="CYCLES"',
      's.cycles.samples=1',
      's.render.resolution_x=s.render.resolution_y=64',
      'bpy.ops.wm.save_as_mainfile(filepath=sys.argv[-1])'
    ].join('\n')
    execFileSync(process.env.AI_OFFICE_TEST_BLENDER,['--background','--factory-startup','--disable-autoexec','--offline-mode',
      '--python-exit-code','15','--python-expr',code,'--',input],{cwd:root,windowsHide:true,timeout:90000,stdio:'pipe'})
    const before=fs.readFileSync(input)
    const spec={tool:'blender',action:'inspect',path:'scene.blend'}
    assert.match(await execute(spec),/"objects":3/)
    const result=await execute({...spec,action:'render'})
    const relative=result.match(/ai-office-render-\w+\/preview\.png/)?.[0]
    assert.ok(relative,result)
    const bytes=fs.readFileSync(path.join(root,relative))
    assert.equal(bytes.subarray(1,4).toString(),'PNG')
    assert.equal(bytes.readUInt32BE(16),64)
    assert.deepEqual(fs.readFileSync(input),before)
  })
}
