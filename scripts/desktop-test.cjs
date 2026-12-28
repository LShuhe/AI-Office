// Boot the real desktop main process in its own temporary profile.
const {app,dialog,Tray}=require('electron')
const path=require('node:path')
const base=process.env.AI_OFFICE_TEST_FOLDER
if(!base||!path.isAbsolute(base)||!/^office-window-[\w-]+$/.test(path.basename(base))||
  process.env.AI_OFFICE_HOME!==path.join(base,'data'))throw Error('需要独立的临时数据目录')
app.setPath('appData',base)
// Intercept only native UI in this isolated test bootstrap. The actual window,
// tray, service, close listener and single-instance lock stay in use.
app.testDesktop={responses:[],errors:[],prompts:0}
const setMenu=Tray.prototype.setContextMenu
Tray.prototype.setContextMenu=function(menu){
  app.testDesktop.tray=this
  app.testDesktop.menu=menu
  return setMenu.call(this,menu)
}
dialog.showMessageBox=async(_,options)=>{
  const test=app.testDesktop
  test.prompts++
  if(!options.checkboxLabel||options.cancelId!==2)test.errors.push('关闭对话框配置不完整')
  const result=test.responses.shift()
  if(!result)test.errors.push('意外显示关闭对话框')
  return result??{response:2}
}
dialog.showErrorBox=(_,message)=>app.testDesktop.errors.push(message)
app.on('browser-window-created',(_,window)=>{
  window.setFocusable(false)
  window.setOpacity(0)
})
require('../desktop/app.cjs')
