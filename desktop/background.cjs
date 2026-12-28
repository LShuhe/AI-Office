const { app, Tray, Menu, dialog } = require('electron');
const { readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');

const choices = [
  ['ask', '每次询问'],
  ['hide', '后台继续运行'],
  ['quit', '完全退出']
];

// Keep the original window and its connection to the local service. A hidden
// window must always have an existing way back before we intercept closing it.
async function attachBackground(window, show, quit) {
  const file = path.join(app.getPath('userData'), 'window-close.txt');
  let mode = 'ask';
  try {
    const saved = readFileSync(file, 'utf8').trim();
    if (choices.some(([key]) => key === saved)) mode = saved;
  } catch { /* First launch, or a missing preference. */ }

  const icon = await app.getFileIcon(process.execPath, { size: 'small' });
  if (icon.isEmpty()) throw Error('找不到托盘图标。');
  const tray = new Tray(icon);
  let prompting = false;
  function save(next) {
    mode = next;
    try {
      writeFileSync(file, next, 'utf8');
    } catch {
      dialog.showErrorBox('AI Office', '未能保存关闭偏好，本次选择仅在当前运行期间有效。');
    }
    updateMenu();
  }
  function updateMenu() {
    tray.setContextMenu(Menu.buildFromTemplate([
      { id: 'show', label: '打开 AI Office', click: show },
      { id: 'minimize', label: '后台继续运行', click: () => window.hide() },
      { id: 'close-mode', label: '关闭窗口时', submenu: choices.map(([key, label]) => ({
        id: key, label, type: 'radio', checked: mode === key, click: () => save(key)
      })) },
      { type: 'separator' },
      { id: 'quit', label: '完全退出并停止任务', click: quit }
    ]));
  }
  async function close(event) {
    if (tray.isDestroyed()) return;
    event.preventDefault();
    if (prompting) return;
    if (mode === 'quit') return quit();
    if (mode === 'hide') return window.hide();
    prompting = true;
    try {
      const result = await dialog.showMessageBox(window, {
        type: 'question', title: 'AI Office', message: '关闭窗口后，是否让任务继续运行？',
        detail: '后台运行会继续使用模型额度。点击系统托盘的 AI Office 图标或双击桌面快捷方式即可返回。完全退出会停止服务，未完成任务可在下次启动后手动继续。',
        buttons: ['后台继续运行', '完全退出', '取消'], defaultId: 0, cancelId: 2,
        checkboxLabel: '记住选择（可在托盘右键菜单中更改）'
      });
      if (tray.isDestroyed() || window.isDestroyed() || ![0, 1].includes(result.response)) return;
      const action = result.response === 0 ? 'hide' : 'quit';
      if (result.checkboxChecked) save(action);
      if (action === 'hide') window.hide();
      else quit();
    } catch {
      show();
      dialog.showErrorBox('AI Office', '无法显示关闭选项。请右键单击系统托盘的 AI Office 图标选择完全退出。');
    } finally {
      prompting = false;
    }
  }
  try {
    tray.setToolTip('AI Office · 点击打开，右键管理后台运行');
    tray.on('click', show);
    tray.on('double-click', show);
    updateMenu();
    window.on('close', close);
  } catch (error) {
    tray.destroy();
    throw error;
  }
  return () => {
    window.removeListener('close', close);
    tray.destroy();
  };
}

module.exports = { attachBackground };
