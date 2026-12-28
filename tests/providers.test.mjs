import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { generate, detectProviders } from '../server/providers.mjs'

async function localApi(t, respond) {
  const requests = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req.setEncoding('utf8')) body += chunk
    requests.push({ path: req.url, method: req.method, auth: req.headers.authorization, body: JSON.parse(body) })
    await respond(res)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  return { baseUrl: 'http://127.0.0.1:' + server.address().port, requests }
}

test('DeepSeek streams split UTF-8 SSE, hides reasoning and reports actual usage', async t => {
  const { baseUrl, requests } = await localApi(t, async res => {
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
    res.write(': keep-alive\r\n\r\ndata: {"choices":[{"delta":{"reasoning_content":"hidden"}}]}\r\n\r\n')
    for (const content of ['<thi', 'nk>hidden</thi', 'nk>你好', '👋']) {
      const event = Buffer.from('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\r\n\r\n')
      const cut = event.indexOf('好') + 1
      res.write(event.subarray(0, cut))
      await delay(2)
      res.write(event.subarray(cut))
    }
    res.write('data: {"choices":[{"finish_reason":"stop"}]}\n\n')
    res.end('data: {"choices":[],"usage":{"prompt_tokens":15,"completion_tokens":7}}\n\ndata: [DONE]\n\n')
  })
  const deltas = [], activity = []
  const reply = await generate({
    provider: 'deepseek', baseUrl: baseUrl + '/', apiKey: 'test-secret', system: '负责设计', prompt: '你好',
    onDelta: text => deltas.push(text), onActivity: text => activity.push(text)
  })
  assert.deepEqual(reply, { text: '你好👋', usage: { input: 15, output: 7 } })
  assert.deepEqual(deltas, ['你好', '👋'])
  assert.doesNotMatch(activity.join(''), /test-secret|hidden|负责设计/)
  assert.deepEqual(requests, [{
    path: '/chat/completions', method: 'POST', auth: 'Bearer test-secret',
    body: {
      model: 'deepseek-flash', stream: true, thinking: { type: 'disabled' }, stream_options: { include_usage: true },
      messages: [{ role: 'system', content: '负责设计' }, { role: 'user', content: '你好' }]
    }
  }])
})

test('compatible local Chat Completions accepts non-stream JSON and optional credentials', async t => {
  const { baseUrl, requests } = await localApi(t, res => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message: { content: [{ type: 'text', text: '本地回复' }] } }] }))
  })
  const input = { provider: 'compatible', model: 'model:tag', prompt: '测试' }
  const deltas = []
  assert.deepEqual(await generate({ ...input, baseUrl: baseUrl + '/v1/' }), { text: '本地回复' })
  await generate({ ...input, baseUrl: baseUrl + '/v1/chat/completions/', onDelta: text => deltas.push(text) })
  assert.deepEqual(deltas, ['本地回复'])
  assert.deepEqual(requests.map(req => req.path), ['/v1/chat/completions', '/v1/chat/completions'])
  assert.equal(requests[0].auth, undefined)
  assert.deepEqual(requests[0].body, { model: 'model:tag', messages: [{ role: 'user', content: '测试' }], stream: false })
  assert.equal(requests[1].body.stream, true)
})

test('rejects insecure destinations, URL credentials, invalid models and unsupported providers', async () => {
  const input = { provider: 'compatible', model: 'm', prompt: '测试' }
  for (const baseUrl of ['http://example.invalid/v1', 'http://127.0.0.1.evil.invalid/', 'ftp://localhost',
    'http://user:fake-secret@localhost/v1', 'https://example.invalid?api_key=fake-secret', 'invalid']) {
    await assert.rejects(generate({ ...input, baseUrl }), error => /地址/.test(error.message) && !error.message.includes('fake-secret'))
  }
  await assert.rejects(generate({ ...input, model: '' }), /模型名称/)
  await assert.rejects(generate({ ...input, provider: 'deepseek' }), /API Key/)
  await assert.rejects(generate({ ...input, provider: 'muse' }), /暂未启用/)
  await assert.rejects(generate({ ...input, provider: 'other' }), /未知模型/)
  await assert.rejects(generate({ ...input, provider: 'codex', model: '--dangerous-option' }), /模型名称/)
  await assert.rejects(generate({ ...input, provider: 'claude', model: 'model --tools' }), /模型名称/)
})

test('never follows API redirects or echoes upstream secrets in errors', async t => {
  const { baseUrl, requests } = await localApi(t, res => {
    res.writeHead(307, { location: '/other' })
    res.end('fake-secret')
  })
  await assert.rejects(generate({ provider: 'deepseek', baseUrl, apiKey: 'fake-secret', prompt: '测试' }),
    error => /重定向/.test(error.message) && !error.message.includes('fake-secret'))
  assert.equal(requests.length, 1)
})

test('truncated SSE and server errors cannot pass as complete answers', async t => {
  const frames = [
    [200, 'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n', /中断/],
    [200, 'data: {"choices":[{"finish_reason":"length"}]}\n\n', /长度/],
    [200, 'data: {"error":{"message":"fake-secret"}}\n\n', /调用失败/],
    [200, 'data: fake-secret\n\n', /无法解析/],
    [401, 'fake-secret', /授权/],
    [429, 'fake-secret', /限流/]
  ]
  let index = 0
  const { baseUrl } = await localApi(t, res => {
    const [code, data] = frames[index++]
    res.writeHead(code, { 'content-type': 'text/event-stream' })
    res.end(data)
  })
  for (const [, , pattern] of frames) {
    await assert.rejects(generate({ provider: 'compatible', baseUrl, model: 'm', prompt: '测试', stream: true }),
      error => pattern.test(error.message) && !error.message.includes('fake-secret'))
  }
})

test('aborting the request stops in-flight API streaming', async t => {
  const { baseUrl } = await localApi(t, res => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('data: {"choices":[{"delta":{"content":"hello"}}]}\n\n')
  })
  const control = new AbortController()
  const signal = AbortSignal.any([control.signal, AbortSignal.timeout(3000)])
  await assert.rejects(generate({
    provider: 'compatible', baseUrl, model: 'm', prompt: '测试', signal, onDelta: () => control.abort()
  }), { name: 'AbortError' })
  assert.equal(control.signal.aborted, true)
})

async function fakeCli(t, code) {
  const folder = await mkdtemp(join(tmpdir(), 'office test '))
  const file = join(folder, 'mock client.mjs')
  await writeFile(file, "const args = process.argv.slice(2)\n" + code)
  const vars = {
    AI_OFFICE_CODEX_PATH: file, AI_OFFICE_CLAUDE_PATH: file,
    OPENAI_API_KEY: 'fake-key', CODEX_API_KEY: 'fake-key', ANTHROPIC_API_KEY: 'fake-key',
    ANTHROPIC_AUTH_TOKEN: 'fake-token', ANTHROPIC_BASE_URL: 'https://example.invalid'
  }
  for (const [key, value] of Object.entries(vars)) {
    const before = process.env[key]
    process.env[key] = value
    t.after(() => { if (before === undefined) delete process.env[key]; else process.env[key] = before })
  }
  t.after(async () => {
    await unlink(file + '.pid').catch(() => {})
    await unlink(file)
    await rmdir(folder)
  })
  return file
}

const authenticated = String.raw`
  import assert from 'node:assert/strict'
  import { basename } from 'node:path'
  assert.match(basename(process.cwd()), /^ai-office-cli-/)
  for (const key of ['OPENAI_API_KEY','CODEX_API_KEY','ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','ANTHROPIC_BASE_URL'])
    assert.equal(process.env[key], undefined)
  if (args.join(' ') === 'login status') {
    console.error('Logged in using ChatGPT')
    process.exit(0)
  }
  if (args.includes('auth')) {
    assert.deepEqual(args, ['--safe-mode','--setting-sources','','auth','status','--json'])
    console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'max', email: 'private@example.invalid' }))
    process.exit(0)
  }
  let request = ''
  for await (const chunk of process.stdin.setEncoding('utf8')) request += chunk
`

test('subscriptions verify login, isolate CLI tools, pass task via stdin and return final text only', async t => {
  await fakeCli(t, authenticated + String.raw`
    assert.equal(request, '负责设计\n\n检查 \n--tools script')
    assert.equal(args.includes('script'), false)
    assert.equal(args[args.indexOf('--model') + 1], 'test-model')
    if (args.includes('exec')) {
      for (const flag of ['--json','--ephemeral','--skip-git-repo-check','--ignore-user-config','--no-subagents',
        'forced_login_method="chatgpt"', 'project_doc_max_bytes=0','shell_tool','unified_exec','hooks'])
        assert.ok(args.includes(flag))
      assert.equal(args.at(-1), '-')
      assert.equal(args[args.indexOf('--sandbox') + 1], 'read-only')
      console.log(JSON.stringify({ type: 'item.completed', item: { type: 'reasoning', text: 'hidden' } }))
      console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'interim' } }))
      console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '完成' } }))
      console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 20, cached_input_tokens: 4, output_tokens: 3 } }))
    } else {
      for (const flag of ['--safe-mode','--print','--strict-mcp-config','--no-session-persistence','--no-chrome'])
        assert.ok(args.includes(flag))
      assert.equal(args[args.indexOf('--tools') + 1], '')
      assert.equal(args[args.indexOf('--permission-mode') + 1], 'dontAsk')
      console.log(JSON.stringify({ type: 'result', subtype: 'success', result: '完成',
        usage: { input_tokens: 3, cache_creation_input_tokens: 5, cache_read_input_tokens: 12, output_tokens: 3 } }, null, 2))
    }
  `)
  const status = await detectProviders()
  assert.ok(status.codex.available)
  assert.ok(status.claude.available)
  assert.equal(status.muse.available, false)
  assert.doesNotMatch(JSON.stringify(status), /private@|fake-key/)
  for (const provider of ['codex', 'claude']) {
    const deltas = []
    const reply = await generate({
      provider, model: 'test-model', prompt: '检查 \n--tools script', system: '负责设计',
      cwd: 'not-an-actual-directory', onDelta: text => deltas.push(text)
    })
    assert.deepEqual(reply, { text: '完成', usage: { input: 20, output: 3 } })
    assert.deepEqual(deltas, ['完成'])
  }
})

test('API key authentication never qualifies for subscription execution', async t => {
  await fakeCli(t, String.raw`
    if (args.includes('login')) console.error('Logged in using an API key - fake-key')
    if (args.includes('auth')) console.log(JSON.stringify({ loggedIn: true, authMethod: 'api_key', email: 'private@example.invalid' }))
  `)
  const status = await detectProviders()
  assert.doesNotMatch(JSON.stringify(status), /fake-key|private@/)
  for (const provider of ['codex', 'claude']) {
    assert.equal(status[provider].available, false)
    await assert.rejects(generate({ provider, prompt: '测试' }), /不会改用 API Key/)
  }
})

test('invalid explicit CLI paths fail closed without probing globally installed clients', async t => {
  await fakeCli(t, '')
  process.env.AI_OFFICE_CODEX_PATH = 'codex.exe'
  process.env.AI_OFFICE_CLAUDE_PATH = './claude'
  const status = await detectProviders()
  for (const provider of ['codex', 'claude']) {
    assert.equal(status[provider].available, false)
    await assert.rejects(generate({ provider, prompt: '测试' }), /未发现/)
  }
})

test('CLI failures and unexpected native tools cannot publish partial results', async t => {
  await fakeCli(t, authenticated + String.raw`
    if (request === 'quota') {
      console.error('429 and fake-secret')
      process.exitCode = 1
    }
    if (request === 'tool') console.log(JSON.stringify({ type:'item.started', item: { type:'command_execution' } }))
    console.log(JSON.stringify({ type:'item.completed', item: { type:'agent_message', text:'fake-secret' } }))
    if (request !== 'partial') console.log(JSON.stringify({ type:'turn.completed' }))
  `)
  for (const [prompt, pattern] of [['quota', /限流/], ['partial', /未完成/], ['tool', /内置工具/]]) {
    const deltas = []
    await assert.rejects(generate({ provider: 'codex', prompt, onDelta: text => deltas.push(text) }),
      error => pattern.test(error.message) && !error.message.includes('fake-secret'))
    assert.deepEqual(deltas, [])
  }
})

test('aborting an active CLI run closes the child process', async t => {
  const file = await fakeCli(t, authenticated + String.raw`
    import { writeFileSync } from 'node:fs'
    writeFileSync(process.argv[1] + '.pid', String(process.pid))
    setTimeout(() => process.exit(1), 5000)
  `)
  const controller = new AbortController()
  const pending = assert.rejects(generate({ provider: 'codex', prompt: '测试', signal: controller.signal }), { name: 'AbortError' })
  let pid
  for (let i = 0; i < 100 && !pid; i++) {
    await delay(25)
    pid = Number(await readFile(file + '.pid', 'utf8').catch(() => ''))
  }
  controller.abort()
  await pending
  assert.ok(pid)
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
})
