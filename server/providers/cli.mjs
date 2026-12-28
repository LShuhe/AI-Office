import { spawn, execFile } from 'node:child_process'
import { access, mkdtemp, rmdir, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'

const windows = process.platform === 'win32'
const native = name => join(process.env.SystemRoot || 'C:\\Windows', 'System32', name + '.exe')
const exec = promisify(execFile)
const label = { claude: 'Claude Code', codex: 'Codex' }
const no = detail => ({ available: false, detail })
const abortError = () => new DOMException('任务已中止。', 'AbortError')

// Pass OS essentials, not the server's API keys, custom endpoints, or preload
// variables. Both sign-in checks and generation use this exact environment.
function environment() {
  const allowed = [
    'PATH', 'PATHEXT', 'SystemRoot', 'windir', 'ComSpec', 'ProgramData', 'ProgramFiles',
    'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'APPDATA', 'LOCALAPPDATA',
    'HOME', 'USER', 'LANG', 'LC_ALL', 'XDG_CONFIG_HOME', 'XDG_RUNTIME_DIR', 'TMPDIR',
    'TMP', 'TEMP', 'DBUS_SESSION_BUS_ADDRESS', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR',
    'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy'
  ]
  const env = Object.fromEntries(allowed.filter(key => process.env[key]).map(key => [key, process.env[key]]))
  env.NO_COLOR = '1'
  env.DISABLE_AUTOUPDATER = '1'
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1'
  return env
}

async function windowsStoreCodex() {
  // Store installations do not necessarily register a working app execution
  // alias. Query only OpenAI's registered package, not the entire WindowsApps tree.
  const base = 'HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages'
  const query = args => exec(native('reg'), ['query', ...args], {
    windowsHide: true, timeout: 1600, maxBuffer: 64 * 1024, env: environment()
  }).then(result => result.stdout)
  try {
    const entries = await query([base, '/f', 'OpenAI.Codex_*', '/k'])
    const trusted = /OpenAI\.Codex_[\d.]+_(?:x64|arm64)__2p2nqsd0c76g0/gi
    const packages = (entries.match(trusted) || []).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
    for (const id of packages.slice(0, 2)) {
      const folder = (await query([base + '\\' + id, '/v', 'PackageRootFolder'])).match(/REG_SZ\s+([^\r\n]+)/)?.[1]?.trim()
      if (folder && /^[A-Z]:\\Program Files\\WindowsApps\\/i.test(folder) && folder.toLowerCase().endsWith('\\' + id.toLowerCase())) {
        const candidate = await command(join(folder, 'app', 'resources', 'codex.exe'))
        if (candidate) return candidate
      }
    }
  } catch { /* A restricted account can still supply AI_OFFICE_CODEX_PATH. */ }
}

async function command(file) {
  if (!file || !isAbsolute(file) || (windows && !/^[A-Z]:[\\/]/i.test(file))) return
  const js = /\.(m?js|cjs)$/i.test(file)
  if (windows && !js && !/\.exe$/i.test(file)) return
  try {
    const info = await stat(file)
    if (!info.isFile() || info.size === 0) return
    await access(file, js ? constants.R_OK : constants.X_OK)
    return js ? [process.execPath, file] : [file]
  } catch { /* Not installed in this location. */ }
}

async function findCli(provider) {
  // Overrides are trusted host environment settings, never HTTP parameters.
  const override = process.env['AI_OFFICE_' + provider.toUpperCase() + '_PATH']
  if (override) return command(override)
  const dirs = [...new Set([...(process.env.PATH || '').split(delimiter), join(homedir(), '.local', 'bin')])]
  const candidates = []
  for (const entry of dirs) {
    const dir = entry.trim().replace(/^"|"$/g, '')
    if (!isAbsolute(dir) || resolve(dir) === process.cwd() || /[\\/]node_modules[\\/]\.bin$/i.test(dir)) continue
    candidates.push(join(dir, provider + (windows ? '.exe' : '')))
    if (!windows) continue
    // Avoid executing .cmd / .ps1 shims via a shell. Resolve their known npm entry points.
    if (provider === 'claude') {
      const pkg = join(dir, 'node_modules', '@anthropic-ai', 'claude-code')
      candidates.push(join(pkg, 'bin', 'claude.exe'), join(pkg, 'cli.js'))
    } else {
      candidates.push(join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js'))
    }
  }
  const found = (await Promise.all(candidates.map(command))).find(Boolean)
  if (found) return found
  if (windows && provider === 'codex') return windowsStoreCodex()
}

// A mapped drive in PATH may be offline. Bound discovery separately from
// the login command so status checks cannot hold up the settings screen.
async function locate(provider, signal) {
  const timer = new AbortController()
  const limit = delay(5500, null, { signal: signal ? AbortSignal.any([timer.signal, signal]) : timer.signal })
  try { return await Promise.race([findCli(provider), limit]) }
  catch (error) { if (signal?.aborted) throw abortError(); throw error }
  finally { timer.abort() }
}

function stopProcess(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  if (windows) {
    // Restricted Windows sessions may stall /T. Bound the wait and still
    // terminate our direct child if the process-tree helper is unavailable.
    execFile(native('taskkill'), ['/PID', String(child.pid), '/T', '/F'],
      { windowsHide: true, timeout: 800, env: environment() }, () => {
        if (child.exitCode === null && child.signalCode === null) child.kill()
      })
  } else {
    try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
  }
}

async function run(command, args, input, signal) {
  // Never make the selected project or a shared temp directory the CLI's
  // workspace. The office is the only component authorized for project I/O.
  let cwd
  try { cwd = await mkdtemp(join(tmpdir(), 'ai-office-cli-')) }
  catch { throw new Error('无法创建客户端临时目录，请检查本机临时目录权限。') }
  try { return await execute(command, args, input, signal, cwd) }
  finally { await rmdir(cwd).catch(() => {}) }
}

function execute([bin, ...prefix], args, input, signal, cwd) {
  return new Promise((resolveRun, reject) => {
    if (signal?.aborted) return reject(abortError())
    const child = spawn(bin, [...prefix, ...args], {
      env: environment(), cwd, windowsHide: true, detached: !windows,
      shell: false, stdio: ['pipe', 'pipe', 'pipe']
    })
    let stdout = '', stderr = '', failure
    const cancel = () => {
      failure = abortError()
      stopProcess(child)
    }
    signal?.addEventListener('abort', cancel, { once: true })
    child.stdout.setEncoding('utf8').on('data', s => {
      if (failure) return
      stdout += s
      if (stdout.length > 8 * 1024 * 1024) {
        failure = new Error('客户端输出过长，请拆分任务。')
        stopProcess(child)
      }
    })
    child.stderr.setEncoding('utf8').on('data', s => { stderr = (stderr + s).slice(-8192) })
    child.on('error', () => { failure ??= new Error('官方客户端启动失败，请检查安装路径和权限。') })
    child.on('close', code => {
      signal?.removeEventListener('abort', cancel)
      if (failure) reject(failure)
      else resolveRun({ code, stdout, stderr })
    })
    // An early auth or option error can close stdin before the prompt is read.
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
}

const claudeSafe = ['--safe-mode', '--setting-sources', '']

async function signedIn(provider, bin, signal) {
  if (!bin) return no('未发现 ' + label[provider] + '，请先安装官方客户端。')
  const args = provider === 'codex' ? ['login', 'status'] : [...claudeSafe, 'auth', 'status', '--json']
  const { stdout, stderr, code } = await run(bin, args, '', signal)
  if (provider === 'codex') {
    if (code === 0 && /Logged in (?:using|with) ChatGPT\b/i.test(stdout + '\n' + stderr))
      return { available: true, detail: '已通过 ChatGPT 登录 Codex，实际额度以账户为准。' }
  } else {
    let auth
    try { auth = JSON.parse(stdout) } catch { /* Never expose account output. */ }
    if (code === 0 && auth?.loggedIn === true && /^claude[._-]?ai$/i.test(auth.authMethod)
        && /^firstparty$/i.test(auth.apiProvider) && /^(pro|max|ultra|enterprise|team)$/i.test(auth.subscriptionType))
      return { available: true, detail: '已通过 Claude 订阅登录，实际额度以账户为准。' }
  }
  return no(label[provider] + ' 未确认订阅登录。请在官方客户端登录，系统不会改用 API Key。')
}

async function probe(provider, bin, signal) {
  const timeout = AbortSignal.timeout(8000)
  try {
    return await signedIn(provider, bin, signal ? AbortSignal.any([signal, timeout]) : timeout)
  } catch {
    if (signal?.aborted) throw abortError()
    return no(label[provider] + ' 登录检测失败，请检查客户端版本和安装权限。')
  }
}

export async function detectCli(provider) {
  try { return await probe(provider, await locate(provider)) }
  catch { return no(label[provider] + ' 客户端不可用。') }
}

function cliArgs(provider, model) {
  if (model && !/^[a-zA-Z0-9][a-zA-Z0-9._:/+\[\]-]{0,127}$/.test(model))
    throw new Error('订阅模型名称无效。')
  const modelArgs = model ? ['--model', model] : []
  if (provider === 'claude') return [
    ...claudeSafe, '--print', '--output-format', 'json', '--no-session-persistence',
    '--tools', '', '--strict-mcp-config', '--permission-mode', 'dontAsk', '--no-chrome', ...modelArgs
  ]
  return [
    '-a', 'never', 'exec', '--json', '--ephemeral', '--skip-git-repo-check',
    '--ignore-user-config', '--sandbox', 'read-only', '--no-read-memories', '--no-subagents',
    '--web-search', 'disabled', '-c', 'forced_login_method="chatgpt"', '-c', 'project_doc_max_bytes=0',
    ...['shell_tool', 'unified_exec', 'hooks', 'plugins', 'apps', 'computer_use', 'browser_use']
      .flatMap(feature => ['--disable', feature]),
    ...modelArgs, '-'
  ]
}

function parseReply(provider, { stdout, stderr, code }) {
  let text = '', usage, ok = false
  if (code === 0) {
    // Claude's --output-format json is one JSON document. Codex uses JSONL.
    for (const line of provider === 'claude' ? [stdout] : stdout.split(/\r?\n/)) {
      let item
      try { item = JSON.parse(line) } catch { continue }
      if (!item) continue
      if (provider === 'codex') {
        if (['command_execution', 'file_change', 'mcp_tool_call', 'collab_tool_call', 'web_search', 'dynamic_tool_call'].includes(item.item?.type))
          throw new Error('Codex 尝试调用内置工具，已拒绝接收本轮结果。')
        if (item.type === 'item.completed' && item.item?.type === 'agent_message')
          text = item.item.text
        if (item.type === 'turn.failed') break
        if (item.type !== 'turn.completed') continue
        ok = true
      } else {
        if (item.type !== 'result' || item.is_error || item.subtype !== 'success') continue
        ok = true
        text = item.result
      }
      const u = item.usage
      if (Number.isSafeInteger(u?.input_tokens) && Number.isSafeInteger(u?.output_tokens)) {
        const cache = provider === 'claude' ? (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0) : 0
        usage = { input: u.input_tokens + cache, output: u.output_tokens }
      }
    }
  }
  if (!ok || typeof text !== 'string' || !text.trim()) {
    const diagnostic = stderr + '\n' + stdout.slice(-8192)
    if (/\b429\b|quota|rate.limit|usage.limit/i.test(diagnostic))
      throw new Error(label[provider] + ' 额度不足或限流，请等待额度恢复。')
    if (/unexpected argument|unknown (?:option|feature)|invalid value/i.test(diagnostic))
      throw new Error(label[provider] + ' 不支持当前参数，请更新官方客户端或检查模型名称。')
    throw new Error(label[provider] + ' 未完成本轮回复，请检查登录、模型权限和网络。')
  }
  return { text, ...(usage ? { usage } : {}) }
}

export async function generateCli({ provider, model, prompt, system, onActivity, onDelta, signal }) {
  const args = cliArgs(provider, model)
  const bin = await locate(provider, signal)
  const status = await probe(provider, bin, signal)
  if (!status.available) throw new Error(status.detail)
  onActivity?.(label[provider] + ' 正在处理本轮任务')
  const input = (system ? system + '\n\n' : '') + prompt
  const reply = parseReply(provider, await run(bin, args, input, signal))
  onDelta?.(reply.text)
  return reply
}
