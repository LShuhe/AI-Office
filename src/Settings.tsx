import { useRef, useState } from 'react'
import { Bot, Check, CircleAlert, FolderSearch, RefreshCw, Sparkles } from 'lucide-react'
import { providers, type Provider, type Run, type State, type Team } from './types'

type Props = {state: State; team: Team; run: Run; close: () => void}
type Api = 'deepseek' | 'compatible'
type Action = (name: string, body?: Record<string, unknown>) => Promise<boolean>
const clients = [['codex', Bot], ['claude', Sparkles], ['local', FolderSearch]] as const
const limits = [
  ['concurrency', '并发数', 1, 8],
  ['timeout', '单次超时（秒）', 15, 1200],
  ['apiLimit', '每任务 API 次数', 1, 100]
] as const

function validEndpoint(address: string) {
  try {
    const url = new URL(address)
    const local = /^(localhost|\[::1\]|127(?:\.\d+){3})$/.test(url.hostname)
    return !url.username && !url.password && !url.search && !url.hash &&
      (url.protocol === 'https:' || (url.protocol === 'http:' && local))
  } catch { return false }
}

function ApiSettings({api, state, active, busy, act}: {
  api: Api; state: State; active: boolean; busy: string; act: Action
}) {
  const {settings, keys} = state
  const compatible = api === 'compatible'
  const [address, setAddress] = useState(settings.baseUrl)
  const [model, setModel] = useState(settings.compatibleModel)
  const key = useRef<HTMLInputElement>(null)
  const [entered, setEntered] = useState(false)
  const [remove, setRemove] = useState(false)
  const [accepted, setAccepted] = useState(false)
  const [saved, setSaved] = useState(false)
  const changedAddress = compatible && address.trim() !== settings.baseUrl
  const invalid = compatible && !validEndpoint(address.trim())
  const dirty = entered || remove || changedAddress || (compatible && model.trim() !== settings.compatibleModel)
  const ready = compatible ? !!settings.compatibleModel : keys[api]
  const name = providers[api]

  function clearInput() {
    if (key.current) key.current.value = ''
    setEntered(false)
  }
  async function save() {
    const token = key.current?.value.trim()
    const body: Record<string, unknown> = {...settings}
    if (compatible) Object.assign(body, {baseUrl: address.trim(), compatibleModel: model.trim()})
    if (remove || token) body[api + 'Key'] = remove ? '' : token
    if (await act('settings', body)) {
      clearInput()
      setRemove(false)
      setAccepted(false)
      setSaved(true)
    }
  }

  return <details className="panel">
    <summary style={{cursor:'pointer'}}>
      <strong>{name} API</strong>
      <span className="hint" style={{marginLeft:10}}>
        {active && '整队使用中 · '}{dirty ? '有更改待保存' : keys[api] ? '已设置密钥' : compatible ? '密钥可选' : '未设置密钥'}
      </span>
    </summary>
    <div className="stack" style={{marginTop:14, gap:12}}>
      {compatible ? <>
        <label className="field">服务地址
          <input type="url" autoComplete="off" spellCheck={false} disabled={!!busy}
            value={address} placeholder="http://127.0.0.1:11434/v1" aria-invalid={invalid}
            onChange={e=>{
              setAddress(e.target.value)
              clearInput()
              setRemove(false)
              setAccepted(false)
              setSaved(false)
            }} />
          <span className="hint" style={invalid ? {color:'#b03d28'} : undefined}>
            {invalid ? '请填写 HTTPS 地址，去掉账号、参数与锚点。仅本机回环地址允许 HTTP。'
              : changedAddress && keys[api] ? '更改地址会清除原密钥。如新地址需要密钥，请重新输入。'
              : '兼容 OpenAI Chat Completions。使用 Ollama 时可填写本机的 /v1 地址。'}
          </span>
        </label>
        <label className="field">默认模型
          <input value={model} placeholder="填写服务中的模型名" autoComplete="off" spellCheck={false}
            disabled={!!busy} maxLength={128} onChange={e=>{setModel(e.target.value);setAccepted(false);setSaved(false)}} />
        </label>
      </> : <div className="hint">使用 DeepSeek 官方接口，默认模型为 deepseek-flash。</div>}
      <div className="row">
        <label className="field grow" style={{minWidth:0}}>API Key{compatible && '（可选）'}
          <input ref={key} type="password" autoComplete="off" spellCheck={false} disabled={!!busy || remove}
            placeholder={remove ? '保存后将移除密钥' : keys[api] && !changedAddress ? '留空保留当前密钥' : '输入 API Key'}
            onChange={e=>{setEntered(!!e.target.value.trim());setAccepted(false);setSaved(false)}} />
        </label>
        {keys[api] && !changedAddress && <button type="button" className="btn small" disabled={!!busy}
          style={{alignSelf:'flex-end'}} onClick={()=>{
            clearInput(); setRemove(!remove); setAccepted(false); setSaved(false)
          }}>{remove ? '撤销移除' : '移除密钥'}</button>}
      </div>
      <div className="row">
        <span className="hint grow" role="status">{saved ? '设置已保存。' : ''}密钥仅保存在本次服务的内存中，重启后需重新填写。</span>
        <button type="button" className="btn small" onClick={save} disabled={!!busy || !dirty || invalid}>保存接口</button>
      </div>
      {!active && <>
        <label className="row" style={{fontSize:13}}>
          <input type="checkbox" style={{width:16,height:16,flexShrink:0}} checked={accepted}
            disabled={!!busy || !ready || dirty} onChange={e=>setAccepted(e.target.checked)} />
          我同意将任务资料发送到此接口，并了解可能按用量收费。
        </label>
        <div className="row">
          <span className="hint grow">{dirty ? '请先保存接口。' : !ready ? (compatible ? '请先设置默认模型。' : '请先设置密钥。') : ''}</span>
          <button type="button" className="btn primary" disabled={!!busy || !accepted || !ready || dirty}
            onClick={()=>act('bind',{provider:api,model:''})}>整队使用{name}</button>
        </div>
      </>}
    </div>
  </details>
}

export default function Settings({state, team, run, close}: Props) {
  const [busy, setBusy] = useState('')
  const [saved, setSaved] = useState(false)
  const {settings, probes} = state
  const active = (provider: Provider)=>team.members.every(m=>m.provider === provider && !m.model)
  const act: Action = async (action, body) => {
    if (busy) return false
    setBusy(action)
    try {
      await run(action,body)
      if (action === 'bind') close()
      return true
    } catch {
      // The shared action handler has already shown a localized error.
      return false
    } finally { setBusy('') }
  }
  return <div className="stack">
    <div className="row">
      <strong className="grow" style={{overflowWrap:'anywhere'}}>{team.name} · {team.members.length} 人</strong>
      <button type="button" className="btn small" disabled={!!busy} onClick={()=>act('probe')}>
        <RefreshCw size={14}/>{busy === 'probe' ? '检测中…' : '重新检测'}
      </button>
    </div>
    <div className="panel stack">
      {clients.map(([provider,Icon])=>{
        const local = provider === 'local'
        const available = local || probes[provider]?.available
        const current = active(provider)
        return <div key={provider} className="row">
          <Icon size={20} style={{flexShrink:0}}/>
          <div className="grow" style={{minWidth:0}}>
            <strong>{providers[provider]}</strong>
            <div className="hint" style={{marginTop:3}}>
              {local ? '仅检查项目文件，无需模型，不支持聊天。' :
                probes[provider]?.detail || (busy === 'probe' ? '正在检查订阅登录…' : '请检测官方客户端的登录状态。')}
            </div>
          </div>
          <button type="button" aria-label={providers[provider]+(current ? ' 使用中' : ' 整队使用')}
            className={'btn small'+(!current && available && !local ? ' primary' : '')}
            disabled={!!busy || current || !available} onClick={()=>act('bind',{provider,model:''})}>
            {current ? <><Check size={14}/>使用中</> : '整队使用'}
          </button>
        </div>
      })}
    </div>
    <div className="row hint">
      <CircleAlert size={15} style={{flexShrink:0}}/>
      整队切换会覆盖成员的个人模型。想混用不同模型，可在成员详情单独设置。
    </div>
    <strong>全部办公室共用的设置</strong>
    {(['deepseek','compatible'] as const).map(api=>
      <ApiSettings key={api} api={api} state={state} active={active(api)} busy={busy} act={act} />
    )}
    <details className="panel">
      <summary style={{cursor:'pointer'}}>
        <strong>运行限制</strong>
        <span className="hint" style={{marginLeft:10}}>并发 {settings.concurrency} · {settings.timeout} 秒 · 每任务 {settings.apiLimit} 次 API</span>
      </summary>
      <form className="stack" style={{marginTop:14}} onChange={()=>setSaved(false)} onSubmit={async e=>{
        e.preventDefault()
        const data = new FormData(e.currentTarget)
        const body = {...settings}
        for (const [key] of limits) body[key] = Number(data.get(key))
        setSaved(await act('settings',body))
      }}>
        <div style={{display:'grid',gap:10,gridTemplateColumns:'repeat(auto-fit, minmax(120px, 1fr))'}}>
          {limits.map(([key,label,min,max])=><label key={key} className="field">
            {label}
            <input required type="number" name={key} min={min} max={max} step={1} disabled={!!busy} defaultValue={settings[key]}/>
            <span className="hint">{min}–{max}</span>
          </label>)}
        </div>
        <div className="row">
          <span className="hint grow" role="status">{saved && '限制已保存。'}次数限制不包含单独聊天，无法限制实际费用。</span>
          <button type="submit" className="btn small" disabled={!!busy}>保存限制</button>
        </div>
      </form>
    </details>
  </div>
}
