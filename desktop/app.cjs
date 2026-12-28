const { app, BrowserWindow, dialog, ipcMain, Menu } = require('electron');
const { spawn, spawnSync } = require('node:child_process');
const { mkdirSync } = require('node:fs');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { attachBackground } = require('./background.cjs');

const root = path.resolve(__dirname, '..');
let window;
let server;
let startupTimer;
let shutdownTimer;
let stopping = false;
let exitCode = 0;
let detachBackground;

function showOffice() {
  if (stopping || !window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function stop(message) {
  if (stopping) return;
  stopping = true;
  detachBackground?.();
  clearTimeout(startupTimer);
  if (message) {
    exitCode = 1;
    console.error(message);
    dialog.showErrorBox('AI Office', message);
  }
  if (!server?.pid || server.exitCode !== null || server.signalCode !== null) {
    app.exit(exitCode);
    return;
  }

  // Only force the process tree owned by this window if orderly shutdown stalls.
  const child = server;
  child.stdin.end('shutdown\n');
  shutdownTimer = setTimeout(() => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (process.platform === 'win32') {
      const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
      const killed = spawnSync(taskkill, ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true, stdio: 'ignore', timeout: 2500
      });
      if (killed.status !== 0) child.kill('SIGKILL');
    } else {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
    }
    app.exit(exitCode);
  }, 5000);
}

async function openOffice(origin) {
  window = new BrowserWindow({
    title: 'AI Office', width: 1440, height: 930, minWidth: 900, minHeight: 640,
    show: false, backgroundColor: '#f8f7f3',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      additionalArguments: ['--ai-office-origin=' + origin],
      partition: 'ai-office',
      sandbox: true, contextIsolation: true, webSecurity: true, nodeIntegration: false,
      nodeIntegrationInSubFrames: false, webviewTag: false, navigateOnDragDrop: false
    }
  });
  const contents = window.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  for (const name of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview']) {
    contents.on(name, event => event.preventDefault());
  }
  contents.session.setPermissionCheckHandler((_wc, permission) => permission === 'clipboard-sanitized-write');
  contents.session.setPermissionRequestHandler((_wc, permission, reply) => reply(permission === 'clipboard-sanitized-write'));
  contents.on('render-process-gone', () => stop('工作台进程意外退出，请重新启动。'));

  let picking = false;
  ipcMain.handle('office:pick-folder', async event => {
    if (stopping || picking || contents.isDestroyed() || event.sender !== contents ||
        !event.senderFrame || event.senderFrame !== contents.mainFrame ||
        event.senderFrame.url.split('#', 1)[0] !== origin + '/') return null;
    picking = true;
    try {
      const result = await dialog.showOpenDialog(window, {
        title: '选择项目文件夹', buttonLabel: '使用此文件夹',
        properties: ['openDirectory', 'dontAddToRecent']
      });
      return result.canceled ? null : result.filePaths[0] ?? null;
    } finally {
      picking = false;
    }
  });

  await window.loadURL(origin + '/');
  clearTimeout(startupTimer);
  if (stopping) return;
  if (process.platform === 'win32') {
    try {
      detachBackground = await attachBackground(window, showOffice, () => stop());
      if (stopping) detachBackground();
    } catch {
      // Without a tray, keep the previous quit-on-close behavior.
      if (!stopping) dialog.showErrorBox('AI Office', '系统托盘不可用。本次关闭窗口将完全退出，运行任务时请保持窗口开启。');
    }
  }
  showOffice();
}

function start() {
  if (stopping) return;
  Menu.setApplicationMenu(null);
  const { AI_OFFICE_NODE: node, ...env } = process.env;
  if (!node || !path.isAbsolute(node)) throw new Error('请通过 npm run desktop 启动。');
  server = spawn(node, [path.join(root, 'server', 'main.mjs')], {
    cwd: root, env: { ...env, PORT: '0' }, stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true, detached: process.platform !== 'win32'
  });
  server.once('error', error => stop('本地服务启动失败。' + error.message));
  server.stdin.on('error', () => {}); // The server may already be closing.
  server.once('exit', () => {
    clearTimeout(shutdownTimer);
    server = null;
    if (stopping) app.exit(exitCode);
    else stop('本地服务意外退出，请检查项目依赖和数据目录是否可用，或运行 npm start 查看错误。');
  });

  startupTimer = setTimeout(() => stop('等待本地服务超时，请检查项目依赖，或运行 npm start 查看错误。'), 30000);
  const lines = createInterface({ input: server.stdout, crlfDelay: Infinity });
  lines.on('line', line => {
    console.log(line);
    if (stopping || window) return;
    const match = /^AI_OFFICE_URL=(http:\/\/127\.0\.0\.1:([1-9]\d{0,4}))\/?$/.exec(line);
    if (!match || Number(match[2]) > 65535) return;
    openOffice(match[1]).catch(error => stop('工作台加载失败。' + error.message));
  });
}

app.setName('AI Office');
const profile = path.join(app.getPath('appData'), 'AI Office');
mkdirSync(profile, { recursive: true });
app.setPath('userData', profile);
app.setPath('sessionData', profile);
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showOffice);
  app.on('window-all-closed', () => stop());
  app.on('before-quit', event => {
    event.preventDefault();
    stop();
  });
  process.on('SIGINT', () => stop());
  process.on('SIGTERM', () => stop());
  app.whenReady().then(start).catch(error => stop('启动失败。' + error.message));
}
