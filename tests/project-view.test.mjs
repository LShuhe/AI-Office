import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { projectView, searchProject, replaceOnce } from '../server/project-view.mjs'
import { prepareEdit } from '../server/workspace.mjs'

function fixture(t) {
  const base = path.resolve(os.tmpdir())
  const tmp = fs.mkdtempSync(path.join(base, 'ai-office-view-'))
  const root = path.join(tmp, '独立项目')
  fs.mkdirSync(root)
  t.after(() => {
    assert.equal(path.dirname(path.resolve(tmp)), base)
    assert.match(path.basename(tmp), /^ai-office-view-[a-z0-9]+$/i)
    fs.rmSync(tmp, {recursive:true, force:true, maxRetries:3})
  })
  function put(name, content) {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), {recursive:true})
    fs.writeFileSync(file, content)
  }
  return {root, put, tmp}
}

test('跨文件快照按磁盘、上游、个人顺序覆盖，优先读取尚未落盘的入口，指纹只看最后版本', async t => {
  const {root, put} = fixture(t)
  put('src/code.ts', '磁盘')
  put('info.md', '说明')
  const inherited = prepareEdit(root, 'src/code.ts', '上游')
  const own = prepareEdit(root, 'src/code.ts', '个人')
  const fresh = prepareEdit(root, 'ui/new/main.tsx', '入口')
  const a = await projectView({root, overlays:[inherited, fresh, own], entry:'ui\\new\\main.tsx'})
  assert.deepEqual(a.files, [
    {path:'info.md', content:'说明'},
    {path:'src/code.ts', content:'个人'},
    {path:'ui/new/main.tsx', content:'入口'}
  ])
  assert.equal(a.omitted, 0)
  assert.equal(fs.existsSync(path.join(root, 'ui')), false)
  assert.equal(fs.readFileSync(path.join(root, 'src/code.ts'), 'utf8'), '磁盘')
  const b = await projectView({root, overlays:[own, fresh]})
  assert.equal(b.fingerprint, a.fingerprint)
  assert.notEqual((await projectView({root, overlays:[inherited, fresh]})).fingerprint, a.fingerprint)
  put('info.md', '修改后的说明')
  assert.notEqual((await projectView({root, overlays:[own, fresh]})).fingerprint, a.fingerprint)

  if (process.platform === 'win32') {
    const current = await projectView({root, overlays:[own, {path:'SRC\\Code.ts',content:'改写'}], entry:'src/code.ts'})
    assert.equal(current.files.length, 2)
    assert.deepEqual(current.files[1], {path:'src/code.ts', content:'改写'})
  }
})

test('过期上游、新建时撞名、虚拟文件与目录冲突均拒绝，缺少入口不可回退成其他文件', async t => {
  const {root, put} = fixture(t)
  put('existing.ts', 'a')
  const stale = prepareEdit(root, 'existing.ts', 'b')
  const newFile = prepareEdit(root, 'proposed.json', '{}')
  put('existing.ts', 'changed')
  put('proposed.json', '[]')
  await assert.rejects(projectView({root, overlays:[stale, {path:'existing.ts', content:'c'}]}), /原件已变化/)
  await assert.rejects(projectView({root, overlays:[newFile]}), /原件已变化/)
  await assert.rejects(projectView({root, entry:'absent.ts'}), /找不到/)
  const a = {path:'shape.ts', content:'x'}, b = {path:'shape.ts/nested.ts', content:'x'}
  for (const overlays of [[a,b], [b,a]]) {
    await assert.rejects(projectView({root, overlays}), /冲突/)
  }
})

test('排除依赖、隐藏目录、凭据、非文本及过大文件，指定禁用入口或暂存内容仍会拒绝', async t => {
  const {root, put} = fixture(t)
  const secret = 'const apiKey = "do-not-output-this-value"'
  for (const name of ['.git/index.js', '.env', 'node_modules/lib/index.js', 'vendor/name.ts', 'settings/credentials.json']) {
    put(name, 'excluded')
  }
  put('src/config.ts', secret)
  put('src/invalid.txt', Buffer.from([0xC0, 0x81]))
  put('src/unknown.bin', 'binary')
  put('src/large.ts', 'x'.repeat(262145))
  const sources = ['app.py','app.java','app.cs','guide.md','view.svg','assets/style.css','index.html','package.json']
  for (const name of sources) put(name, 'visible')
  const snapshot = await projectView({root})
  assert.deepEqual(snapshot.files.map(f => f.path), sources.sort())
  assert.equal(snapshot.omitted, 4)
  assert.doesNotMatch(JSON.stringify(snapshot), /excluded|do-not-output|binary/)
  for (const entry of ['../foo.ts', 'assets/../app.py', '.env', 'node_modules/lib/index.js',
    'settings/credentials.json', 'src/config.ts', 'src/invalid.txt', 'src/unknown.bin', 'src/large.ts']) {
    await assert.rejects(projectView({root, entry}))
    await assert.rejects(projectView({root, overlays:[{path:entry,content:'x'}]}))
  }
  await assert.rejects(projectView({root, overlays:[{path:'src/safe.js', content:secret}]}), /凭据/)
})

test('链接不会进入快照，也不能用作入口或被暂存区遮盖', async t => {
  const {root, tmp} = fixture(t)
  const other = path.join(tmp, 'other')
  fs.mkdirSync(other)
  fs.writeFileSync(path.join(other, 'file.ts'), 'not in project')
  const link = path.join(root, 'shared')
  try {
    fs.symlinkSync(other, link, process.platform === 'win32' ? 'junction' : 'dir')
  } catch (e) {
    if (!['EPERM','EACCES','ENOTSUP'].includes(e.code)) throw e
    t.diagnostic('当前环境不允许创建链接，模拟目录链接的文件属性。')
    fs.mkdirSync(link)
    const lstat = fs.lstatSync
    t.mock.method(fs, 'lstatSync', (file, options) => {
      const stat = lstat(file, options)
      if (file === link) stat.isSymbolicLink = () => true
      return stat
    })
  }
  assert.deepEqual((await projectView({root})).files, [])
  await assert.rejects(projectView({root, entry:'shared/file.ts'}), /链接|重定向/)
  await assert.rejects(projectView({root, overlays:[{path:'shared/file.ts',content:'x'}]}), /链接|重定向/)
})

test('达到数量与容量上限时仍保留入口、个人暂存文件和遗漏数', async t => {
  const {root, put} = fixture(t)
  for (let i=0; i<400; i++) put('f'+i+'.ts', 'x')
  put('z/main.ts', 'target')
  const overlays = [{path:'z/a.ts', content:'草稿'}]
  const snapshot = await projectView({root, entry:'z/main.ts', overlays})
  assert.equal(snapshot.files.length, 400)
  assert.equal(snapshot.omitted, 2)
  assert.deepEqual(snapshot.files.slice(-2), [...overlays, {path:'z/main.ts',content:'target'}])
  const full = 'a'.repeat(256 * 1024)
  const large = Array.from({length:24}, (_,i) => ({path:'file'+i+'.ts',content:full}))
  const max = await projectView({root, overlays:large})
  assert.equal(max.files.length, 24)
  assert.equal(max.omitted, 401)
  await assert.rejects(projectView({root, overlays:large, entry:'z/main.ts'}), /快照上限/)
})

test('取消后停止遍历，含刚启动和扫描中两个时机', async t => {
  const {root, put} = fixture(t)
  for (let i=0; i<28; i++) put('f'+i+'.ts', 'x')
  const controller = new AbortController()
  const signal = controller.signal
  const running = projectView({root, signal})
  setImmediate(() => controller.abort())
  await assert.rejects(running, {name:'AbortError'})
  await assert.rejects(projectView({root, signal}), {name:'AbortError'})
})

test('普通字符串查找返回相对路径和行号，限制目录前缀、输出长度和输入', () => {
  const files = [
    {path:'src/index.ts',content:'ok\r\nconst value = "CoDe.*"\r\n'},
    {path:'src/utils/f.ts',content:'code.*'},
    {path:'src-other/f.ts',content:'code.*'},
    {path:'only.ts',content:'code not a regexp'}
  ]
  assert.equal(searchProject(files, {query:'code.*',path:'src'}),
    'src/index.ts:2: const value = "CoDe.*"\nsrc/utils/f.ts:1: code.*')
  assert.equal(searchProject(files, {query:'code.*',path:'src\\utils\\f.ts'}),'src/utils/f.ts:1: code.*')
  assert.match(searchProject(files, {query:'code.*',path:'only.ts'}), /未找到/)
  if (process.platform === 'win32') assert.match(searchProject(files, {query:'code.*',path:'SRC'}), /src\/index.ts:2/)
  for (const query of ['', ' ', 'a\nb', '*'.repeat(201), null]) assert.throws(() => searchProject(files, {query}))
  for (const path of ['', '../', '.git', 'secrets.json']) assert.throws(() => searchProject(files, {query:'ok',path}))
  const text = ('x'.repeat(300) + '命中' + '尾'.repeat(180) + '\n').repeat(100)
  const hits = searchProject([{path:'a.js',content:text}], {query:'命中'})
  assert.ok(hits.length <= 6000)
  assert.match(hits, /a.js:1: ….*命中/)
  assert.match(hits, /截断/)
})

test('唯一片段替换保留 BOM、相邻原文、混合换行和特殊字符，歧义、空匹配与超限拒绝', () => {
  const text = '\uFEFFhead\r\nabc\r\n1\r\n2\r\n3\r\ntail\n'
  assert.equal(replaceOnce(text, {before:'1\n2\n3',after:'x\n$&'}), '\uFEFFhead\r\nabc\r\nx\r\n$&\r\ntail\n')
  assert.equal(replaceOnce('a\r\nb', {before:'\nb',after:''}), 'a')
  assert.equal(replaceOnce('X\nY\n', {before:'X\r\nY',after:'Y\r\nZ'}), 'Y\nZ\n')
  assert.throws(() => replaceOnce('aaa', {before:'aa',after:'b'}), /多处/)
  assert.throws(() => replaceOnce('ab\r\nab\n', {before:'ab\n',after:'x'}), /多处/)
  assert.throws(() => replaceOnce('b', {before:'',after:'c'}), /非空/)
  assert.throws(() => replaceOnce('abcd', {before:'BC',after:'c'}), /未匹配/)
  assert.throws(() => replaceOnce('abc', {before:'b',after:'x'.repeat(262144)}), /256 KiB/)
})
