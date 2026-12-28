import { _electron as electron } from 'playwright-core'
import {createRequire} from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {spawnSync} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
import {Store} from '../server/store.mjs'
import {seedTestProjects} from '../tests/fixtures.mjs'

const root=path.resolve(import.meta.dirname,'..')
const base=path.resolve(os.tmpdir())
const profile=fs.mkdtempSync(path.join(base,'office-window-'))
const executablePath=createRequire(import.meta.url)('electron')
const env={...process.env,AI_OFFICE_NODE:process.execPath,AI_OFFICE_TEST_FOLDER:profile,
  AI_OFFICE_HOME:path.join(profile,'data'),AI_OFFICE_CODEX_PATH:path.join(profile,'no-codex.exe'),
  AI_OFFICE_CLAUDE_PATH:path.join(profile,'no-claude.exe')}
delete env.NODE_OPTIONS
delete env.ELECTRON_RUN_AS_NODE
const win=process.platform==='win32'
async function until(check,label){
  for(let i=0;i<120;i++){
    if(await check())return
    await delay(100)
  }
  throw Error('等待超时 · '+label)
}
function relaunch(){
  // Exercise the desktop launcher itself. Use a test-only entrypoint so the
  // second invocation cannot switch to the user's profile.
  const dir=path.join(profile,'launcher')
  const write=(file,source)=>{
    fs.mkdirSync(path.dirname(path.join(dir,file)),{recursive:true})
    fs.writeFileSync(path.join(dir,file),source)
  }
  write('node_modules/electron/package.json','{}')
  write('node_modules/electron/index.js','module.exports='+JSON.stringify(executablePath))
  write('dist/index.html','')
  write('desktop/app.cjs','require('+JSON.stringify(path.join(import.meta.dirname,'desktop-test.cjs'))+')')
  write('desktop/run.mjs',fs.readFileSync(path.join(root,'desktop/run.mjs')))
  const result=spawnSync(process.execPath,[path.join(dir,'desktop/run.mjs')],{
    cwd:dir,env,timeout:6000,windowsHide:true,encoding:'utf8'
  })
  assert.equal(result.status,0,result.stderr)
}
async function closeWindow(instance,response,remember=false){
  await instance.evaluate(({BrowserWindow,app},[response,remember])=>{
    if(typeof response==='number')app.testDesktop.responses.push({response,checkboxChecked:remember})
    BrowserWindow.getAllWindows()[0].close()
  },[response,remember])
}
async function trayAction(instance,id){
  await instance.evaluate(({app},id)=>{app.testDesktop.menu.getMenuItemById(id).click()},id)
}
async function cycle(reopen){
  const instance=await electron.launch({executablePath,cwd:root,env,chromiumSandbox:true,
    args:[path.join(import.meta.dirname,'desktop-test.cjs')],timeout:25000})
  let page,passed=false
  try{
    page=await instance.firstWindow({timeout:20000})
    page.setDefaultTimeout(17000)
    const button=name=>page.getByRole('button',{name,exact:true})
    await button('成员终端').waitFor()
    assert.equal(await instance.evaluate(({app})=>app.getPath('userData')),path.join(profile,'AI Office'))
    assert.ok(await page.evaluate(()=>typeof window.officeDesktop?.pickFolder==='function'))
    assert.match(page.url(),/^http:\/\/127\.0\.0\.1:\d+\/$/)
    const visible=()=>instance.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isVisible())
    const hidden=async()=>!(await visible())
    const prompts=()=>instance.evaluate(({app})=>app.testDesktop.prompts)
    if(win){
      await until(visible,'主窗口显示')
      assert.deepEqual(await instance.evaluate(({app})=>app.testDesktop.errors),[])
      if(!reopen){
        await closeWindow(instance,2,true)
        assert.equal(await visible(),true)
        assert.equal(await prompts(),1)
      }else{
        await closeWindow(instance)
        await until(hidden,'重启后沿用后台偏好')
        assert.equal(await prompts(),0)
        await instance.evaluate(({app})=>{app.testDesktop.tray.emit('click')})
        await until(visible,'单击托盘唤起')
        await trayAction(instance,'ask')
        await closeWindow(instance,2)
        assert.equal(await prompts(),1)
        assert.equal(await visible(),true)
      }
    }
    if(!reopen){
      await button('开始本地巡检').click()
      if(win){
        const url=new URL('/api/state',page.url())
        const job=async()=>(await (await fetch(url)).json()).jobs[0]
        await until(async()=>['running','queued'].includes((await job())?.status),'接到巡检任务')
        const first=await job()
        await closeWindow(instance,0,true)
        await until(hidden,'后台隐藏')
        assert.equal((await job()).status,'running')
        await until(async()=>(await job()).status==='done','后台完成')
        assert.equal((await job()).id,first.id)
        assert.equal(await hidden(),true)
        relaunch()
        await until(visible,'双击快捷方式唤起原窗口')
        assert.equal(instance.windows().length,1)
        assert.equal(new URL(page.url()).origin,url.origin)
        assert.equal(await prompts(),2)
        console.log('窗口隐藏后巡检继续并完成。再次启动时原服务、原窗口和任务均保留。')
      }
      await page.locator('.pendingRow').waitFor()
      await button('成员终端').click()
      await page.getByLabel('运行来源').selectOption('example')
      await page.getByLabel('运行方式').selectOption('test')
      await button('运行').click()
      await page.locator('.userOutput .consoleBox.pass').waitFor()
      assert.match(await page.locator('.userOutput pre').innerText(),/已通过 1 条断言/)
      await button('关闭').click()
    }else{
      await page.locator('.pendingRow').waitFor()
      await button('任务中心').click()
      await page.locator('.file').filter({hasText:'巡检项目目录'}).click()
      await page.getByRole('heading',{name:'任务结果'}).waitFor()
    }
    const state=await page.evaluate(async()=>{
      const s=await (await fetch('/api/state')).json()
      return [s.teams.length,s.jobs.length,s.jobs[0]?.status,s.jobs[0]?.calls,s.drafts.length,s.terminals.length]
    })
    assert.deepEqual(state,[2,1,'done',0,1,reopen?0:1])
    if(win)assert.deepEqual(await instance.evaluate(({app})=>app.testDesktop.errors),[])
    passed=true
    console.log(reopen?'桌面重启后保留已完成任务和待审批草稿，手动终端记录已清空。':'独立桌面成功启动，本地巡检、成员终端、预加载桥接通过。')
  }finally{
    if(page&&!page.isClosed()){
      const done=once(instance,'close')
      if(win&&passed){
        if(reopen)await closeWindow(instance,1)
        else await trayAction(instance,'quit')
      }else await instance.evaluate(({app})=>{app.quit()}).catch(()=>{})
      await done
    }else await instance.close().catch(()=>{})
  }
}
try{
  seedTestProjects(new Store(env.AI_OFFICE_HOME)).close()
  await cycle(false)
  await cycle(true)
}
finally{
  assert.equal(path.dirname(profile),base)
  assert.match(path.basename(profile),/^office-window-[a-z0-9]+$/i)
  fs.rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200})
}
