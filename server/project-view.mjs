import { createHash } from 'node:crypto'
import { setImmediate as yieldToServer } from 'node:timers/promises'
import { clean, listFiles, prepareEdit, readText } from './workspace.mjs'
import { check } from './store.mjs'

const FILES = 400, BYTES = 6 * 1024 * 1024, DIRECTORIES = 128, ENTRIES = 5000
const key = path => process.platform === 'win32' ? path.toLowerCase() : path
const source = /(?:\.(?:[cm]?[jt]sx?|html?|css|s[ac]ss|less|vue|svelte|svg|jsonc?|xml|ya?ml|toml|mdx?|txt|csv|sql|graphql|pyi?|java|kt|kts|cs|csproj|fs|cpp|cc|cxx|hpp|hxx|c|h|ino|go|rs|swift|m|mm|rb|php|sh|ps1|lua|gd|godot|tscn|tres|shader|glsl|wgsl)|(?:^|\/)(?:makefile|dockerfile|readme|license))$/i

// Only mount the requesting step's overlays. Neither the runner nor a search
// needs host paths, original draft content, or the rest of the job's files.
export async function projectView({root, overlays = [], entry, signal}) {
  signal?.throwIfAborted()
  check(Array.isArray(overlays) && overlays.length <= FILES, '暂存文件数量超限。')
  const target = entry === undefined ? undefined : clean(entry)
  const view = new Map()
  const parents = new Set()
  let bytes = 0, omitted = 0
  function add(path, content) {
    const id = key(path)
    bytes += Buffer.byteLength(content) - Buffer.byteLength(view.get(id)?.content ?? '')
    view.set(id, {path, content})
    check(bytes <= BYTES && view.size <= FILES, '指定的文件和暂存内容超过快照上限（400 个文件、6 MiB）。')
  }

  // Reserve space before the directory walk, even for entries in deep folders.
  for (const [i, item] of overlays.entries()) {
    if (i && i % 16 === 0) await yieldToServer()
    signal?.throwIfAborted()
    const edit = prepareEdit(root, item?.path, item?.content)
    check(item.baseHash === undefined || item.baseHash === edit.baseHash,
      '项目中的原件已变化，请重新读取并调整对应步骤。')
    const id = key(edit.path)
    check(!parents.has(id), '暂存文件与目录路径冲突。')
    for (let pos = id.indexOf('/'); pos >= 0; pos = id.indexOf('/', pos + 1)) {
      const dir = id.slice(0, pos)
      check(!view.has(dir), '暂存目录与文件路径冲突。')
      parents.add(dir)
    }
    add(edit.path, edit.content)
  }
  if (target) {
    const staged = view.get(key(target))
    add(target, staged ? staged.content : readText(root, target))
  }

  // Count failed reads too. Otherwise thousands of rejected texts could cost
  // much more time and memory than the snapshot itself.
  const queue = ['.']
  let visited = 0, reads = 0, scannedBytes = 0
  for (const dir of queue) {
    await yieldToServer()
    signal?.throwIfAborted()
    let entries
    try {
      entries = listFiles(root, dir)
    } catch (error) {
      if (dir === '.' && !view.size) throw error
      omitted++
      continue
    }
    for (const item of entries) {
      if (++visited > ENTRIES) {
        omitted += entries.length - entries.indexOf(item) + queue.length - queue.indexOf(dir) - 1
        break
      }
      if (visited % 24 === 0) await yieldToServer()
      signal?.throwIfAborted()
      if (item.dir) {
        if (queue.length < DIRECTORIES) queue.push(item.path)
        else omitted++
        continue
      }
      if (view.has(key(item.path))) continue
      if (!source.test(item.path) || view.size >= FILES || bytes + item.size > BYTES ||
          item.size > 256 * 1024 || reads >= 2 * FILES || scannedBytes + item.size > 2 * BYTES) {
        omitted++
        continue
      }
      let content
      try {
        reads++
        scannedBytes += item.size
        content = readText(root, item.path)
      } catch {
        omitted++
        continue
      }
      if (bytes + Buffer.byteLength(content) > BYTES) omitted++
      else add(item.path, content)
    }
    if (visited > ENTRIES) break
  }
  signal?.throwIfAborted()
  const hash = createHash('sha256')
  const files = [...view.keys()].sort().map(id => {
    const file = view.get(id)
    hash.update(JSON.stringify([id, file.content]))
    return file
  })
  return {files, omitted, fingerprint:hash.digest('hex')}
}

export function searchProject(files, {query, path = '.'}) {
  check(typeof query === 'string' && query.isWellFormed() && query.trim() &&
    query.length <= 200 && !/[\r\n\0]/.test(query), '请输入 1 到 200 个字符的单行查找内容。')
  const prefix = key(clean(path, true))
  const term = query.toLowerCase()
  let result = '', count = 0
  for (const file of files) {
    const id = key(file.path)
    if (prefix !== '.' && id !== prefix && !id.startsWith(prefix + '/')) continue
    if (!file.content.toLowerCase().includes(term)) continue
    for (const [num, line] of file.content.split(/\r\n?|\n/).entries()) {
      const pos = line.toLowerCase().indexOf(term)
      if (pos < 0) continue
      const start = Math.max(0, pos - 60), end = pos + term.length + 100
      const excerpt = (start ? '…' : '') + line.slice(start, end).toWellFormed() + (end < line.length ? '…' : '')
      const row = file.path + ':' + (num + 1) + ': ' + excerpt + '\n'
      if (++count > 32 || result.length + row.length > 5960) return result + '…结果已截断，请缩小查找范围。'
      result += row
    }
  }
  return result.trimEnd() || '未找到匹配的行。'
}

export function replaceOnce(content, {before, after}) {
  check([content, before, after].every(s => typeof s === 'string' && s.isWellFormed() &&
    Buffer.byteLength(s) <= 256 * 1024) && before.length, '请提供非空原文和替换文本，单项最多 256 KiB。')
  const text = content.replace(/\r\n?/g, '\n')
  const needle = before.replace(/\r\n?/g, '\n')
  let start = text.indexOf(needle)
  check(start >= 0, '原文未匹配，请重新读取文件。')
  check(text.indexOf(needle, start + 1) < 0, '原文匹配多处，请补充上下文以定位唯一位置。')

  // Project LF offsets back into the original so mixed endings outside the
  // matched region and literal replacement strings such as $& remain intact.
  let end = start + needle.length
  for (let p = content.indexOf('\r\n'); p >= 0 && p < end; p = content.indexOf('\r\n', p + 2)) {
    if (p < start) start++
    end++
  }
  const eol = content.slice(start, end).match(/\r\n?|\n/) ?? content.match(/\r\n?|\n/)
  const addition = eol ? after.replace(/\r\n?|\n/g, eol[0]) : after
  const result = content.slice(0, start) + addition + content.slice(end)
  check(Buffer.byteLength(result) <= 256 * 1024, '替换后文件超过 256 KiB。')
  return result
}
