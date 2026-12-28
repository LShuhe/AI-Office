import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
process.chdir(root);

function run(program, args, env = process.env) {
  const child = spawnSync(program, args, { cwd: root, stdio: 'inherit', env });
  if (child.error) throw child.error;
  return child.status ?? 1;
}

function main() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 24 || (major === 24 && minor < 6)) {
    throw new Error('请先安装 Node.js 24.6 或更高版本。');
  }
  if (!existsSync('node_modules/electron/package.json')) {
    throw new Error('依赖尚未安装，请在 AI Office 目录运行 npm ci 后重试。');
  }
  const electron = createRequire(import.meta.url)('electron');
  if (!existsSync(electron)) throw new Error('Electron 安装不完整，请运行 npm ci。');

  if (!existsSync('dist/index.html')) {
    console.log('首次启动，正在构建 AI Office…');
    const npm = process.env.npm_execpath || join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
    const status = existsSync(npm)
      ? run(process.execPath, [npm, 'run', 'build'])
      : process.platform === 'win32'
        ? run('cmd.exe', ['/d', '/c', 'npm run build'])
        : run('npm', ['run', 'build']);
    if (status || !existsSync('dist/index.html')) {
      throw new Error('构建失败，请查看上方的构建信息。');
    }
  }
  const env = { ...process.env, AI_OFFICE_NODE: process.execPath };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  const args = [join(root, 'desktop', 'app.cjs')];
  if (process.platform !== 'win32') return run(electron, args, env);
  // The launcher's console can close as soon as Windows creates the app.
  const child = spawn(electron, args, {
    cwd: root, env, detached: true, windowsHide: true, stdio: 'ignore'
  });
  child.once('error', error => {
    console.error('AI Office 启动失败。' + error.message);
    process.exitCode = 1;
  });
  child.once('spawn', () => child.unref());
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error('AI Office 启动失败。' + error.message);
  process.exitCode = 1;
}
