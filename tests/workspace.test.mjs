import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyEdit, inspectProject, listFiles, prepareEdit, readText } from '../server/workspace.mjs';

function project(t) {
  const base = path.resolve(os.tmpdir());
  const tmp = fs.mkdtempSync(path.join(base, 'ai-office-files-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(tmp)), base);
    assert.match(path.basename(tmp), /^ai-office-files-[a-z0-9]+$/i);
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  });
  const root = path.join(tmp, '文档甲');
  const other = path.join(tmp, '文档乙');
  const backup = path.join(tmp, 'backup', 'first');
  fs.mkdirSync(root);
  fs.mkdirSync(other);
  return { tmp, root, other, backup };
}

test('预览只返回草稿，批准新文件后才创建父目录和文件', async t => {
  const { root, backup } = project(t);
  const draft = await prepareEdit(root, 'src\\ui\\界面.tsx', 'export const text = "你好";\n');
  assert.equal(draft.path, 'src/ui/界面.tsx');
  assert.equal(draft.before, null);
  assert.match(draft.summary, /新建文件 · 1 行/);
  assert.deepEqual(listFiles(root), []);
  assert.deepEqual(applyEdit(root, draft, backup), { path: draft.path });
  assert.equal(fs.existsSync(backup), false);
  assert.deepEqual(listFiles(root), [{ path: 'src', dir: true, size: 0 }]);
  assert.deepEqual(listFiles(root, 'src/ui'), [{ path: draft.path, size: Buffer.byteLength(draft.content), dir: false }]);
  assert.equal(readText(root, draft.path), draft.content);
  assert.throws(() => applyEdit(root, draft, backup), /冲突/);
});

test('覆盖前保留旧文件的原始 UTF-8 BOM、CRLF 和嵌套路径，重复批准不覆盖', t => {
  const { root, backup } = project(t);
  const before = '\uFEFF第一行\r\n第二行\r\n';
  const after = '\uFEFF第一行\r\n新内容\r\n';
  const rel = 'src/说明.txt';
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, rel), before);
  const draft = prepareEdit(root, rel, after);
  assert.equal(draft.before, before);
  assert.match(draft.summary, /第 2 行/);
  assert.equal(readText(root, rel), before);
  const result = applyEdit(root, draft, backup);
  assert.equal(result.backup, path.join(backup, rel));
  assert.deepEqual(fs.readFileSync(result.backup), Buffer.from(before));
  assert.equal(readText(root, rel), after);
  assert.throws(() => applyEdit(root, draft, backup), /冲突/);
  assert.equal(prepareEdit(root, rel, after).summary, '内容未变化');
  assert.deepEqual(applyEdit(root, prepareEdit(root, rel, after), backup), { path: rel });
  assert.throws(() => applyEdit(root, prepareEdit(root, rel, before), backup), /目标已存在/);
  assert.equal(readText(root, rel), after);
  assert.deepEqual(fs.readdirSync(path.join(root, 'src')), ['说明.txt']);
});

test('预览后文件变化、同内容的不同项目与草稿改路径均拒绝写入', t => {
  const { root, other, backup } = project(t);
  for (const folder of [root, other]) fs.writeFileSync(path.join(folder, 'file.txt'), '原文');
  fs.writeFileSync(path.join(root, 'extra.txt'), '原文');
  const draft = prepareEdit(root, 'file.txt', '建议');
  assert.throws(() => applyEdit(other, draft, backup), /冲突/);
  assert.throws(() => applyEdit(root, { ...draft, path: 'extra.txt' }, backup), /冲突/);
  fs.writeFileSync(path.join(root, 'file.txt'), '手动修改');
  assert.throws(() => applyEdit(root, draft, backup), /冲突/);
  assert.equal(readText(root, 'file.txt'), '手动修改');
  assert.equal(readText(other, 'file.txt'), '原文');
  assert.equal(fs.existsSync(backup), false);
  const created = prepareEdit(root, 'new.txt', '测试');
  fs.writeFileSync(path.join(root, 'new.txt'), '');
  assert.throws(() => applyEdit(root, created, backup), /冲突/);
  assert.equal(readText(root, 'new.txt'), '');
});

test('拒绝越界、设备、ADS、控制字符、凭据、依赖和无效根路径', async t => {
  const { root, other, backup } = project(t);
  const invalid = [
    '', '/etc/passwd', 'C:/Temp/file', 'X:foo.txt', '\\\\server\\share', '..', '.', 'a/..', '../outside',
    'a/./b', 'a/.git/index', 'src\\..\\..\\other', 'a//b', 'a. /b', 'bad\0name', 'hello\r.txt',
    'aux.js', 'NuL', 'com1.TXT', 'LPT².py', 'CON .txt', 'CONOUT$', 'file.txt:stream', 'file::$DATA',
    '.env', '.env.local', '.npmrc', '.ssh/config', 'src/.git/config', 'src/node_modules/a',
    'NTUSER.DAT', 'workspace/.codex/auth.json', 'data/secrets.json', 'azure-credentials.json',
    'service-account.json', 'SERVICE-ACCOUNT.private-key.txt', 'id_ed25519', 'client.pem', 'dist/foo', 'GIT~1/index',
    'a/界面.txt ', 'a/界面.txt.', 'a/🗂\u202eexe', 'a/a?b', '../文档乙/abc', path.join(other, 'abc'),
  ];
  const valid = prepareEdit(root, 'valid.txt', 'text');
  for (const rel of invalid) {
    assert.throws(() => readText(root, rel), /工作区|文件/, rel);
    assert.throws(() => prepareEdit(root, rel, 'text'), /工作区|文件/, rel);
    assert.throws(() => applyEdit(root, { ...valid, path: rel }, backup), /工作区|文件/, rel);
    if (rel !== '.') assert.throws(() => listFiles(root, rel), /工作区|文件/, rel);
  }
  assert.deepEqual(fs.readdirSync(root), []);
  fs.mkdirSync(path.join(root, '.git'));
  assert.throws(() => listFiles(path.join(root, '.git')), /敏感目录/);
  assert.throws(() => listFiles('relative'), /绝对路径/);
  assert.throws(() => listFiles('\\\\server\\share'), /绝对路径/);
  await assert.rejects(inspectProject(path.join(root, 'missing')), /工作区/);
});

test('不可经目录链接、预览后替换的路径或硬链接访问另一项目', async t => {
  const { root, other, backup, tmp } = project(t);
  const linked = path.join(root, 'shared');
  const source = path.join(other, 'outside.txt');
  const draft = prepareEdit(root, 'shared/new.txt', '不可写入');
  fs.writeFileSync(source, 'private');
  const hardlink = path.join(root, 'hardlink.txt');
  const denied = error => ['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code);
  const simulated = new Set();
  try {
    fs.symlinkSync(other, linked, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (!denied(error)) throw error;
    fs.mkdirSync(linked);
    simulated.add(linked);
  }
  try {
    fs.linkSync(source, hardlink);
  } catch (error) {
    if (!denied(error)) throw error;
    fs.writeFileSync(hardlink, 'private');
    simulated.add(hardlink);
  }
  if (simulated.size) {
    t.diagnostic(`系统阻止创建 ${simulated.size} 种链接，使用对应 lstat 属性检验拒绝逻辑`);
    const lstat = fs.lstatSync;
    t.mock.method(fs, 'lstatSync', (file, options) => {
      const stat = lstat(file, options);
      if (simulated.has(file)) {
        if (file === linked) stat.isSymbolicLink = () => true;
        if (file === hardlink) stat.nlink = options?.bigint ? 2n : 2;
      }
      return stat;
    });
  }
  assert.throws(() => listFiles(linked), /链接|重定向/);
  assert.throws(() => readText(root, 'shared/outside.txt'), /链接|重定向/);
  assert.throws(() => readText(root, 'hardlink.txt'), /链接/);
  assert.throws(() => prepareEdit(root, 'shared/new.txt', 'x'), /链接|重定向/);
  assert.throws(() => applyEdit(root, draft, backup), /链接|重定向/);
  assert.deepEqual(listFiles(root), []);
  assert.doesNotMatch(await inspectProject(root), /shared|outside.txt|hardlink/);
  assert.equal(fs.existsSync(path.join(other, 'new.txt')), false);
  fs.writeFileSync(path.join(root, 'in.txt'), '保留');
  const approved = prepareEdit(root, 'in.txt', '替换');
  assert.throws(() => applyEdit(root, approved, path.join(linked, 'backup')), /链接|重定向/);
  assert.equal(readText(root, 'in.txt'), '保留');
  assert.equal(fs.existsSync(path.join(other, 'backup')), false);
  assert.equal(fs.existsSync(path.join(tmp, 'backup')), false);
});

test('拒绝二进制、超限文件、UTF-8 错误、明显明文密钥，边界处仍可读', t => {
  const { root } = project(t);
  for (const [name, bytes, error] of [
    ['binary.txt', Buffer.from([0, 2, 1]), /二进制/],
    ['not-utf8.md', Buffer.from([255, 254]), /UTF-8/],
    ['large.txt', '文'.repeat(100000), /256 KiB/],
    ['test.png', 'not a png', /二进制/],
    ['data.js', 'const apiKey = "never-send-secret"', /凭据/],
    ['data.txt', '-----BEGIN RSA PRIVATE KEY-----', /凭据/],
    ['settings.txt', 'SERVICE_API_KEY=never-send-this-value', /凭据/],
  ]) {
    fs.writeFileSync(path.join(root, name), bytes);
    assert.throws(() => readText(root, name), error);
    assert.throws(() => prepareEdit(root, name, '不覆盖'), error);
  }
  assert.throws(() => prepareEdit(root, 'bad.txt', 'a\0b'), /二进制/);
  assert.throws(() => prepareEdit(root, 'bad.txt', '\uD800'), /UTF-8/);
  assert.throws(() => prepareEdit(root, 'bad.txt', 'a'.repeat(262145)), /256 KiB/);
  fs.writeFileSync(path.join(root, 'ok.txt'), 'a'.repeat(262144));
  assert.equal(readText(root, 'ok.txt').length, 262144);
});

test('概况根据可见文件推断技术栈，内容和凭据目录不进入摘要，限制长度', async t => {
  const { root } = project(t);
  for (const dir of ['src', '.git', 'node_modules']) fs.mkdirSync(path.join(root, dir));
  for (const file of ['project.godot', 'src/game.gd', 'src/game.ts', '.env.local', '.git/index', 'node_modules/dependency', 'id_rsa']) {
    fs.writeFileSync(path.join(root, file), '不应进入摘要的文件正文');
  }
  const overview = await inspectProject(root);
  assert.match(overview, /3 个/);
  assert.match(overview, /TypeScript/);
  assert.match(overview, /Godot/);
  assert.match(overview, /src\/game.gd/);
  assert.doesNotMatch(overview, /不应进入摘要|\.git|\.env|node_modules|id_rsa/);
  assert.deepEqual(listFiles(root).map(i => i.path), ['src', 'project.godot']);
  for (let i = 0; i < 48; i++) fs.writeFileSync(path.join(root, `a${i}-${'x'.repeat(74)}.js`), '');
  assert.ok((await inspectProject(root)).length <= 3000);
});
