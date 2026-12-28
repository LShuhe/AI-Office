import { spawn } from 'node:child_process'
import { dirname, join, extname } from 'node:path'

const JS = new Set(['.js', '.mjs', '.cjs'])
const SYNTAX = new Set([...JS, '.jsx', '.ts', '.mts', '.cts', '.tsx'])
const labels = { syntax: '语法', json: 'JSON', test: '断言', unsupported: '文件' }
const states = { pass: '通过', fail: '失败', skip: '跳过' }
const abort = () => new DOMException('文件验证已取消。', 'AbortError')
const tidy = (text,n=360) => String(text).slice(0,n).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
const worker = join(import.meta.dirname, 'check-worker.mjs')
const app = dirname(import.meta.dirname)

// Only the bundled checker and its dependencies are readable by the subprocess.
// Neither the project directory nor user-supplied names become process arguments.
function runWorker(jobs, signal, receive) {
  const args = ['--permission', '--no-addons', '--max-old-space-size=128',
    '--allow-fs-read=' + join(app, 'node_modules'), '--allow-fs-read=' + join(app, 'package.json'),
    '--allow-fs-read=' + worker, worker]
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abort())
    const env = process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}
    const proc = spawn(process.execPath, args, {
      cwd: import.meta.dirname, shell: false, env, windowsHide: true, stdio: ['pipe','pipe','ignore']
    })
    let output = '', count = 0, fault = '', observerError
    function terminate(message) {
      if (!fault) fault = message
      if (!proc.killed) proc.kill('SIGKILL')
    }
    const cancel = () => terminate('已取消')
    const timer = setTimeout(() => terminate('验证进程超过 8 秒，已终止。'), 8000)
    signal?.addEventListener('abort', cancel, { once:true })
    proc.on('error', () => { fault = '无法启动本地验证进程。' })
    proc.stdin.on('error', () => { fault ||= '验证进程未收到完整输入。' })
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', chunk => {
      if (fault) return
      output += chunk
      if (output.length > 32768) return terminate('验证输出超出上限。')
      const lines = output.split('\n')
      output = lines.pop()
      for (const line of lines) {
        let r
        try { r = JSON.parse(line) } catch {}
        if (count >= jobs.length || !r || !Object.hasOwn(states, r.status) ||
            typeof r.message !== 'string' || !Number.isFinite(r.ms)) {
          return terminate('验证进程返回格式错误。')
        }
        try { receive(jobs[count++], r) }
        catch (error) { observerError = error; return terminate('无法记录验证进度。') }
      }
    })
    proc.on('close', () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      if (signal?.aborted) return reject(abort())
      if (observerError) return reject(observerError)
      // Preserve completed checks while never turning interrupted work into a pass.
      try {
        for (let i = count; i < jobs.length; ++i) receive(jobs[i], {
          status: i === count ? 'fail' : 'skip',
          message: fault || '验证进程未能完成，请检查安装或缩小文件。', ms:0
        })
      } catch(error) { return reject(error) }
      resolve()
    })
    proc.stdin.end(JSON.stringify(jobs))
  })
}

export async function checkFiles({files, tests = [], signal, onLine}) {
  if (signal?.aborted) throw abort()
  if (!Array.isArray(files) || !Array.isArray(tests)) throw new TypeError('候选文件和测试应为数组。')
  const results = [], jobs = [], sources = new Map()
  function emit(job, { status, message, ms }) {
    if (signal?.aborted) return
    const { index, path, kind } = job
    const row = { path, kind, status, message:tidy(message), ms }
    results[index] = row
    onLine?.(labels[kind] + states[status] + ' · ' + tidy(path,110) + ' · ' + row.message)
  }
  function prepare(item, i, test) {
    const path = typeof item?.path === 'string' ? item.path : ''
    const ext = extname(path).toLowerCase()
    const kind = test ? 'test' : ext === '.json' ? 'json' : SYNTAX.has(ext) ? 'syntax' : 'unsupported'
    const index = test ? files.length + i : i
    const job = {index, path:tidy(path,1024)||'未命名', kind}
    const skip = message => emit(job, {status:'skip', message, ms:0})
    if (i >= (test ? 3 : 6)) return skip(test ? '每轮最多 3 份断言。' : '每轮最多检查 6 个文件。')
    if (!path || path !== job.path || /(^|[\\/])\.\.?([\\/]|$)|^[\\/]|:/.test(path)) return skip('文件名无效。')
    if (kind === 'unsupported') return skip('此文件类型暂不支持离线验证。')
    const text = test ? item.code : item.content
    if (typeof text !== 'string' || !text.isWellFormed() || text.includes('\0')) return skip('需要有效文本。')
    if (Buffer.byteLength(text) > (test ? 16384 : 262144)) return skip(test ? '测试脚本超过 16 KiB。' : '文件超过 256 KiB。')
    if (test) {
      if (!JS.has(ext)) return skip('只对单文件 JS 运行断言。')
      if (!sources.has(path)) return skip('找不到对应的候选文件。')
      job.target = sources.get(path)
    } else {
      if (sources.has(path)) return skip('重复的文件路径。')
      sources.set(path, index)
    }
    jobs.push({...job, ext, text})
  }
  files.forEach((f,i) => prepare(f,i,false))
  tests.forEach((t,i) => prepare(t,i,true))
  if (signal?.aborted) throw abort()
  if (jobs.length) await runWorker(jobs, signal, emit)
  return results
}
