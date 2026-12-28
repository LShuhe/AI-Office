import { detectCli, generateCli } from './providers/cli.mjs'
import { chatCompletion } from './providers/http.mjs'

const muse = 'Muse Code 暂未启用。尚未验证订阅计费与只读执行，未发起任何请求。'

/** Probe authentication locally. Never use a model call as a health check. */
export async function detectProviders() {
  const [codex, claude] = await Promise.all(['codex', 'claude'].map(detectCli))
  return { codex, claude, muse: { available: false, detail: muse } }
}

/** One text turn. Task state, tool authorization, retries and deadlines belong to the caller. */
export async function generate(options) {
  const { provider, model = '', system = '', prompt } = options
  if (typeof prompt !== 'string' || !prompt.trim() || typeof system !== 'string')
    throw new Error('请提供文本任务。')
  if (typeof model !== 'string' || model.length > 256 || /[\u0000-\u001f\u007f]/u.test(model))
    throw new Error('模型名称无效。')
  if (options.signal?.aborted) throw new DOMException('任务已中止。', 'AbortError')
  const request = { ...options, system, model: model.trim() }
  if (provider === 'codex' || provider === 'claude') return generateCli(request)
  if (provider === 'deepseek' || provider === 'compatible') return chatCompletion(request)
  if (provider === 'muse') throw new Error(muse)
  throw new Error('未知模型来源，请检查成员配置。')
}
