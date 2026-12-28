import fs from 'node:fs';
import path from 'node:path';
import { isUtf8 } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { setImmediate as yieldToServer } from 'node:timers/promises';

const TEXT_LIMIT = 256 * 1024;
const DEVICES = /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|(?:com|lpt)[0-9¹²³])(?: *\.|$)/i;
const PRIVATE = /(?:^|[._-])(?:env|credentials?|secrets?|passwords?|passwd|cookies?|tokens?|api[-_]?keys?|private[-_]?keys?|service[-_]?accounts?|id_(?:rsa|dsa|ecdsa|ed25519)|kubeconfig|keystore)(?:$|[._-])|^auth\.(?:json|ya?ml|toml|ini|txt)|\.(?:key|pem|pfx|p12|jks|kdbx|ppk|crt|der)$/i;
const EXCLUDED = /^(?:node_modules|vendor|__pycache__|venv|coverage|dist|build|target|desktop\.ini|thumbs\.db|ntuser\.dat|system volume information|\$recycle.bin)$/i;
const BINARY = /\.(?:exe|dll|sys|com|so|dylib|bin|class|jar|zip|rar|7z|gz|tar|pdf|docx?|xlsx?|pptx?|db|sqlite3?|gif|png|jpe?g|webp|ico|avif|psd|woff2?|ttf|mp[34]|wav|mov|ogg|glb|blend|fbx|wasm|pyd|pyc|lnk)$/i;
export const SECRET_TEXT = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-(?:proj-|ant-)?[\w-]{20,}|gh[pousr]_[\w]{20,}|github_pat_\w{20,}|AKIA[A-Z0-9]{16}|bearer[ \t]+[\w.+/-]{14,})|(?:^|\W|_)(?:api[-_]?key|client[-_]?secret|password|access[-_]?token|refresh[-_]?token)["']?[ \t]*[:=][ \t]*(?:["'][^"'\r\n]{8,}["']|[\w+/-]{10,}[ \t]*$)/im;

class WorkspaceError extends Error {}
function stop(message) {
  throw new WorkspaceError(message);
}

// Avoid returning native filesystem errors with absolute paths to a model.
function friendly(error) {
  if (error instanceof WorkspaceError) return error;
  const hints = {
    ENOENT: '找不到文件或文件夹，请刷新工作区。',
    ENOTDIR: '指定位置不是文件夹。',
    EISDIR: '指定位置是文件夹，请选择一个文件。',
    EACCES: '无权访问该位置，请检查工作区权限。',
    EPERM: '系统阻止了操作，请检查文件权限或占用状态。',
    EBUSY: '文件正在被占用，请稍后重试。',
    ENOSPC: '磁盘空间不足，无法保存。',
    EEXIST: '目标已存在，请重新生成预览。',
    ENAMETOOLONG: '文件路径太长。',
  };
  return new WorkspaceError(hints[error.code] || '无法完成工作区操作，请检查目录和文件状态。');
}

function validName(name) {
  return name.length > 0 && name.length <= 255 && !name.startsWith('.')
    && !/[\\/:*?"<>|\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]|[. ]$|~\d+(?:\.|$)/u.test(name)
    && !DEVICES.test(name) && !PRIVATE.test(name) && !EXCLUDED.test(name);
}

export function clean(input, directory = false) {
  if (directory && input === '.') return '.';
  if (typeof input !== 'string' || !input.isWellFormed() || input.length > 1024) stop('文件路径无效。');
  const parts = input.split(/[\\/]/);
  if (parts.length > 48 || !parts.every(validName)) {
    stop('工作区只允许项目内的相对路径，不能访问隐藏目录、凭据或保留名称。');
  }
  const rel = parts.join('/');
  if (!directory && BINARY.test(rel)) stop('不支持读取或写入二进制文件。');
  return rel;
}

function checkedStat(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false, bigint: true });
  if (!stat) return null;
  if (stat.isSymbolicLink() || (!stat.isDirectory() && !(stat.isFile() && stat.nlink === 1n))) {
    stop('工作区禁止访问链接、设备和特殊文件。');
  }
  // Also reject aliases and intermediate reparse points (including junctions).
  if (path.relative(file, fs.realpathSync.native(file)) !== '') stop('工作区不允许路径重定向。');
  return stat;
}

function absolute(input) {
  if (typeof input !== 'string' || !path.isAbsolute(input) || /^[\\/]{2}/.test(input)
      || input.includes('\0') || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(input))) {
    stop('请选择本地项目的绝对路径。');
  }
  const dir = path.resolve(input);
  if (dir === path.parse(dir).root) stop('请指定具体的项目目录。');
  return dir;
}

function workspace(root) {
  const dir = absolute(root);
  if (dir.split(path.sep).some(part => /^(?:\.git|\.svn|\.ssh|\.aws|\.kube|\.gnupg|node_modules)$/i.test(part))) {
    stop('敏感目录或依赖不能作为工作区。');
  }
  if (!checkedStat(dir)?.isDirectory()) stop('工作区不存在或不是文件夹。');
  fs.accessSync(dir, fs.constants.R_OK);
  return dir;
}

// All relative paths here have passed clean(). Never use recursive mkdir on a model-supplied path.
function locate(root, rel, createParents = false) {
  const parts = rel.split('/');
  let file = root;
  for (const [index, part] of parts.entries()) {
    file = path.join(file, part);
    let stat = checkedStat(file);
    if (index === parts.length - 1) return { file, stat };
    if (!stat) {
      if (!createParents) return { file: path.join(root, rel), stat: null };
      fs.mkdirSync(file, { mode: 0o700 });
      stat = checkedStat(file);
    }
    if (!stat?.isDirectory()) stop('文件的上级路径必须是文件夹。');
  }
}

function validateText(text) {
  if (typeof text !== 'string' || !text.isWellFormed()) stop('文件内容必须是有效的 UTF-8 文本。');
  if (Buffer.byteLength(text) > TEXT_LIMIT) stop('单个文本文件不能超过 256 KiB。');
  if (/[\x00-\x08\x0b\x0e-\x1f]/.test(text)) stop('不支持二进制文件。');
  if (SECRET_TEXT.test(text)) stop('文件疑似包含凭据，已阻止读取或修改。');
  return text;
}

function loadText({ file, stat }) {
  if (!stat) stop('找不到文件，请先刷新工作区。');
  if (!stat.isFile()) stop('请选择文本文件。');
  if (stat.size > BigInt(TEXT_LIMIT)) stop('单个文本文件不能超过 256 KiB。');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    if (stat.dev !== opened.dev || stat.ino !== opened.ino || opened.nlink !== 1n
        || opened.size !== stat.size || opened.mtimeNs !== stat.mtimeNs) stop('读取时文件已变化，请重试。');
    const bytes = Buffer.alloc(Number(stat.size) + 1);
    let used = 0;
    while (used < bytes.length) {
      const count = fs.readSync(fd, bytes, used, bytes.length - used, null);
      if (count === 0) break;
      used += count;
    }
    if (used !== bytes.length - 1) stop('读取时文件大小发生变化，请重试。');
    const data = bytes.subarray(0, used);
    if (!isUtf8(data)) stop('文件为二进制或不是 UTF-8 编码。');
    return validateText(data.toString('utf8'));
  } finally {
    fs.closeSync(fd);
  }
}

export function readText(root, relativePath) {
  try {
    return loadText(locate(workspace(root), clean(relativePath)));
  } catch (error) { throw friendly(error); }
}

function snapshot(root, rel) {
  const entry = locate(root, rel);
  const before = entry.stat ? loadText(entry) : null;
  const baseHash = createHash('sha256').update(JSON.stringify([root, rel, before])).digest('hex');
  return { ...entry, before, baseHash };
}

function summary(before, content) {
  const lines = text => text ? text.split(/\r\n|\r|\n/).length - Number(/[\r\n]$/.test(text)) : 0;
  if (before === null) return `新建文件 · ${lines(content)} 行`;
  if (before === content) return '内容未变化';
  let pos = 0;
  while (pos < before.length && before[pos] === content[pos]) pos++;
  const first = before.slice(0, pos).split(/\r\n|\r|\n/).length;
  return `修改文件 · 从第 ${first} 行开始 · ${lines(before)} 行 → ${lines(content)} 行`;
}

export function prepareEdit(root, relativePath, content) {
  try {
    const rel = clean(relativePath);
    validateText(content);
    const { before, baseHash } = snapshot(workspace(root), rel);
    return { path: rel, content, before, baseHash, summary: summary(before, content) };
  } catch (error) { throw friendly(error); }
}

function ensureBackupDir(dir) {
  const anchor = path.parse(dir).root;
  let current = anchor;
  for (const part of dir.slice(anchor.length).split(path.sep)) {
    current = path.join(current, part);
    if (!checkedStat(current)) fs.mkdirSync(current, { mode: 0o700 });
    if (!checkedStat(current)?.isDirectory()) stop('备份目录不可用，未覆盖原文件。');
  }
  return dir;
}

// The caller supplies the server-side draft approved by the user and a private backup directory.
// No await between conflict detection, staging, and promotion: same-process writers serialize.
export function applyEdit(root, edit, backupDir) {
  try {
    const dir = workspace(root);
    const rel = clean(edit?.path);
    const content = validateText(edit.content);
    const check = () => {
      const state = snapshot(dir, rel);
      if (state.baseHash !== edit.baseHash || state.before !== edit.before) {
        stop('文件版本冲突，内容或路径已改变，请重新预览。');
      }
      return state;
    };
    const { before, stat } = check();
    if (before === content) return { path: rel };
    const { file } = locate(dir, rel, true);
    const temporary = path.join(path.dirname(file), `.office-${randomUUID()}.tmp`);
    const fd = fs.openSync(temporary, 'wx', stat ? Number(stat.mode & 0o777n) : 0o600);
    let committed = false;
    try {
      try {
        fs.writeFileSync(fd, content, 'utf8');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      if (before === null) {
        check();
        // The Windows sandbox and some file systems forbid hard links. COPYFILE_EXCL
        // still refuses to replace a destination that appeared after the preview.
        fs.copyFileSync(temporary, file, fs.constants.COPYFILE_EXCL);
        return { path: rel };
      }
      const backup = locate(ensureBackupDir(absolute(backupDir)), rel, true).file;
      fs.writeFileSync(backup, before, { flag: 'wx', mode: 0o600, flush: true });
      check();
      fs.renameSync(temporary, file);
      committed = true;
      return { path: rel, backup };
    } finally {
      if (!committed) fs.unlinkSync(temporary);
    }
  } catch (error) { throw friendly(error); }
}

// A listing exposes names and sizes only. Text and binary checks run at the content boundary.
function* entries(dir, rel, budget) {
  const folder = rel === '.' ? dir : locate(dir, rel).file;
  const handle = fs.opendirSync(folder);
  try {
    for (let item; (item = handle.readSync()) !== null;) {
      if (--budget.left < 0) return;
      if (!validName(item.name) || item.isSymbolicLink()) continue;
      const name = rel === '.' ? item.name : `${rel}/${item.name}`;
      if (name.length > 1024) continue;
      try {
        const stat = checkedStat(path.join(folder, item.name));
        if (stat) yield { path: name, dir: stat.isDirectory(), size: stat.isDirectory() ? 0 : Number(stat.size) };
      } catch (error) {
        if (!(error instanceof WorkspaceError) && !['EPERM', 'EACCES', 'ENOENT'].includes(error.code)) throw error;
      }
    }
  } finally {
    handle.closeSync();
  }
}

export function listFiles(root, relativeDir = '.') {
  try {
    const budget = { left: 5000 };
    const files = [...entries(workspace(root), clean(relativeDir, true), budget)];
    if (budget.left < 0) stop('目录太大，请指定更具体的子目录。');
    return files.sort((a, b) => Number(b.dir) - Number(a.dir) || a.path.localeCompare(b.path, 'zh-CN'));
  } catch (error) { throw friendly(error); }
}

const STACK = [
  [/^package\.json$/i, 'Node.js'], [/\.tsx?$/i, 'TypeScript'], [/\.(jsx|tsx)$/i, 'JSX'],
  [/^vite\.config\./i, 'Vite'], [/\.vue$/i, 'Vue'], [/\.m?js$/i, 'JavaScript'],
  [/\.html?$/i, 'HTML'], [/\.s?css$/i, 'CSS'], [/\.py$|^pyproject\.toml$/i, 'Python'],
  [/^Cargo\.toml$|\.rs$/i, 'Rust'], [/\.go$/i, 'Go'], [/\.(cpp|hpp|c|cc|h)$/i, 'C/C++'],
  [/\.ino$/i, 'Arduino'], [/\.(cs|csproj)$/i, 'C#'], [/\.java$/i, 'Java'],
  [/\.unity$/i, 'Unity'], [/^project\.godot$|\.gd$/i, 'Godot'], [/\.blend$/i, 'Blender'],
];

export async function inspectProject(root) {
  try {
    const dir = workspace(root);
    const queue = ['.'];
    const stack = new Set();
    const samples = [];
    const budget = { left: 3000 };
    let count = 0;
    let clipped = false;
    for (const folder of queue) {
      try {
        for (const item of entries(dir, folder, budget)) {
          if (item.dir) {
            if (item.path.split('/').length < 12) queue.push(item.path);
            else clipped = true;
          } else {
            count++;
            const name = path.basename(item.path);
            for (const [pattern, tag] of STACK) if (pattern.test(name)) stack.add(tag);
            if (samples.length < 45) samples.push(item.path);
          }
          if (budget.left % 80 === 0) await yieldToServer();
        }
      } catch (error) {
        if (folder === '.') throw error;
        clipped = true;
      }
      if (budget.left < 0) { clipped = true; break; }
    }
    const lines = [
      `项目概况 · ${path.basename(dir)}`,
      `可见文件 ${count} 个${clipped ? '（部分扫描）' : ''}，已过滤依赖、隐藏目录和常见凭据文件。`,
      `技术栈推测 · ${[...stack].join('、') || '暂无明显标记'}`,
      samples.length ? '文件路径示例' : '项目内未发现可展示的文件。',
      ...samples.sort().map(name => `- ${name}`),
    ];
    const text = lines.join('\n');
    return text.length > 3000 ? text.slice(0, text.lastIndexOf('\n', 2996)) + '\n…' : text;
  } catch (error) { throw friendly(error); }
}
