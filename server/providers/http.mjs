import { isIPv4 } from 'node:net'

const MAX_BYTES = 8 * 1024 * 1024

export function endpoint(provider, baseUrl) {
  const raw = baseUrl?.trim() || (provider === 'deepseek' ? 'https://api.deepseek.com' : 'http://127.0.0.1:11434/v1')
  let url
  try { url = new URL(raw) }
  catch { throw new Error('API 地址无效，请填写完整的服务地址。') }
  const host = url.hostname
  const local = host === 'localhost' || host === '[::1]' || (isIPv4(host) && host.startsWith('127.'))
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
    throw new Error('仅本机回环地址允许 HTTP，其他 API 必须使用 HTTPS。')
  if (url.username || url.password || url.search || url.hash)
    throw new Error('请勿在 API 地址中填写用户名、密码、参数或锚点。')
  url.pathname = url.pathname.replace(/\/+$/, '')
  if (!url.pathname.endsWith('/chat/completions'))
    url.pathname = url.pathname.replace(/\/+$/, '') + '/chat/completions'
  return url
}

function apiError(status) {
  if (status >= 300 && status < 400) return 'API 返回重定向，已阻止转发凭据。请填写最终服务地址。'
  if (status === 401 || status === 403) return 'API 授权失败，请核对密钥和模型权限。'
  if (status === 402) return 'API 余额不足，请检查账户。'
  if (status === 404) return '找不到模型或接口，请检查服务地址和模型名称。'
  if (status === 429) return 'API 已限流或达到额度，稍后重试。'
  if (status >= 500) return 'API 服务暂不可用，请稍后重试。'
  return 'API 未接受请求，请核对模型和调用格式。'
}

async function* frames(body, isStream) {
  const decoder = new TextDecoder()
  let size = 0, buffer = '', data = []
  for await (const chunk of body) {
    size += chunk.length
    if (size > MAX_BYTES) throw new Error('模型回复过大，请拆分任务后重试。')
    buffer += decoder.decode(chunk, { stream: true })
    if (!isStream) continue
    let nl
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).replace(/\r$/, '')
      buffer = buffer.slice(nl + 1)
      if (!line) {
        if (data.length) yield data.join('\n')
        data = []
      } else if (line.startsWith('data:')) {
        data.push(line.slice(5).trimStart())
      }
    }
  }
  buffer += decoder.decode()
  if (!isStream) { yield buffer; return }
  if (buffer.startsWith('data:')) data.push(buffer.slice(5).trimStart())
  if (data.length) yield data.join('\n')
}

// Some local reasoning models inline an opening <think> block instead of
// sending reasoning_content separately. Never stream that prefix to the UI.
function answerWriter(onDelta) {
  let text = '', pending = '', normal = false
  return {
    write(chunk) {
      if (!chunk) return
      if (!normal) {
        pending += chunk
        const trimmed = pending.trimStart()
        if ('<think>'.startsWith(trimmed)) return
        if (trimmed.startsWith('<think>')) {
          const end = trimmed.indexOf('</think>')
          if (end < 0) return
          pending = trimmed.slice(end + 8).trimStart()
        }
        chunk = pending
        pending = ''
        normal = true
      }
      if (chunk) { text += chunk; onDelta?.(chunk) }
    },
    result() {
      if (!text.trim()) throw new Error('模型没有返回可用的文本。请检查模型是否支持文本对话。')
      return text
    }
  }
}

export async function chatCompletion({ provider, baseUrl, apiKey, model, prompt, system, signal, onActivity, onDelta, stream = !!onDelta }) {
  const deepseek = provider === 'deepseek'
  const url = endpoint(provider, baseUrl)
  const key = apiKey?.trim() || ''
  if (deepseek && !key) throw new Error('尚未配置 DeepSeek API Key。')
  if (!deepseek && !model) throw new Error('请为兼容接口填写模型名称。')
  const headers = { 'content-type': 'application/json', accept: stream ? 'text/event-stream, application/json' : 'application/json' }
  if (key) headers.authorization = 'Bearer ' + key
  const messages = []
  if (system) messages.push({ role: 'system', content: system })
  messages.push({ role: 'user', content: prompt })
  const payload = { model: model || 'deepseek-flash', messages, stream }
  if (deepseek) {
    payload.thinking = { type: 'disabled' }
    if (stream) payload.stream_options = { include_usage: true }
  }
  onActivity?.(deepseek ? '正在请求 DeepSeek' : '正在请求兼容模型')
  try {
    const res = await fetch(url, {
      method: 'POST', headers, body: JSON.stringify(payload), signal,
      redirect: 'manual', credentials: 'omit'
    })
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      throw new Error(apiError(res.status) + '（HTTP ' + res.status + '）')
    }
    if (!res.body) throw new Error('API 返回空响应。')
    const isStream = /text\/event-stream/i.test(res.headers.get('content-type') || '')
    let complete = !isStream, usage
    const answer = answerWriter(onDelta)
    for await (const frame of frames(res.body, isStream)) {
      const raw = frame.trim()
      if (raw === '[DONE]') { complete = true; break }
      if (!raw) continue
      let event
      try { event = JSON.parse(raw) }
      catch { throw new Error('API 返回的数据无法解析，请检查接口是否兼容 Chat Completions。') }
      if (event?.error) throw new Error('API 报告模型调用失败，请检查配置与额度。')
      const tokens = event?.usage
      if (Number.isSafeInteger(tokens?.prompt_tokens) && Number.isSafeInteger(tokens?.completion_tokens))
        usage = { input: tokens.prompt_tokens, output: tokens.completion_tokens }
      const choice = event?.choices?.[0]
      if (!choice) continue
      if (choice.finish_reason === 'length') throw new Error('模型回复已达到长度上限，请拆分任务。')
      if (choice.finish_reason && choice.finish_reason !== 'stop')
        throw new Error('模型未正常完成文本回复。')
      if (choice.finish_reason === 'stop') complete = true
      const content = choice.delta?.content ?? choice.message?.content
      if (typeof content === 'string') answer.write(content)
      if (Array.isArray(content)) for (const item of content) {
        if (item?.type === 'text' && typeof item.text === 'string') answer.write(item.text)
      }
    }
    if (!complete) throw new Error('模型回复中断，未收到结束标记。')
    return { text: answer.result(), ...(usage ? { usage } : {}) }
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') throw new DOMException('任务已中止。', 'AbortError')
    if (error instanceof TypeError) throw new Error('无法连接模型服务，请检查地址、网络和本地服务状态。')
    throw error
  }
}
