import { labels } from '../types'
import { accent, statusColor, type Member } from './kit'

const stages = {
  plan: ['分工', '#9c97eb'],
  work: ['执行', '#55bc8c'],
  read: ['查阅', '#63bdb7'],
  chat: ['回复', '#6ab9cf'],
  review: ['评审', '#a294eb'],
  verify: ['验证', '#42c7b8'],
  terminal: ['运行', '#75d0af'],
  browser: ['网页', '#8dc4ec'],
  edit: ['修改', '#ffba81'],
  summary: ['汇总', '#6cabe2']
} as const

// Only phase metadata is shown in the room. The detailed work view remains
// the place to inspect source files, replies and submitted changes.
export function screenState(m: Member) {
  const busy = m.status === 'running'
  const reply = busy && m.activity === '正在回复'
  const paused = m.status === 'paused' || m.status === 'waiting' && m.job?.status === 'paused'
  const phase = reply ? 'chat' : /^终端 浏览器/.test(m.activity) ? 'browser'
    : /^终端 /.test(m.activity) ? 'terminal'
    : /^(暂存|局部修改)/.test(m.activity) ? 'edit'
    : /验证|运行检查/.test(m.activity) ? 'verify'
    : /^(读取|浏览|梳理项目|检查 )/.test(m.activity) ? 'read'
    : m.step?.kind === 'review' ? 'review'
    : m.step?.kind === 'plan' ? 'plan'
    : m.step?.kind === 'summary' ? 'summary' : 'work'
  const key = busy ? phase : paused ? 'paused' : m.status
  const title = busy ? stages[phase][0] : paused ? '暂停' : m.status === 'error' ? '异常'
    : m.status === 'waiting' ? '等待' : m.status === 'done' ? '完成' : labels[m.status] || '空闲'
  const color = busy ? stages[phase][1] : statusColor[key] || statusColor.idle
  const steps = reply ? [] : m.job?.steps || []
  const done = steps.filter(s => s.status === 'done').length
  const line = (paused ? labels.paused : m.activity || m.step?.task || labels[m.status] || '').slice(0, 120)
  return {key, title, color, line, done, total: steps.length}
}
export type ScreenState = ReturnType<typeof screenState>

function fit(ctx: CanvasRenderingContext2D, value: string, width: number) {
  const text = value.replace(/\s+/g, ' ').trim()
  if (ctx.measureText(text).width <= width) return text
  let clipped = ''
  for (const letter of text) {
    if (ctx.measureText(clipped + letter + '…').width > width) break
    clipped += letter
  }
  return clipped + '…'
}

export function drawMonitor(ctx: CanvasRenderingContext2D, m: Member | undefined, index: number, state = m && screenState(m)) {
  const {width, height} = ctx.canvas
  const rect = (fill: string, x: number, y: number, w: number, h: number) => {
    ctx.fillStyle = fill
    ctx.fillRect(x, y, w, h)
  }
  const write = (value: string, font: number, color: string, x: number, y: number, max: number) => {
    ctx.font = '600 ' + font + 'px system-ui, "Microsoft YaHei", sans-serif'
    ctx.fillStyle = color
    ctx.fillText(fit(ctx, value, max), x, y)
  }
  rect('#18262d', 0, 0, width, height)
  if (!m || !state) return
  const {color, title, total, done, key, line} = state
  const tint = accent(m, index)
  rect('#31444b', 0, 0, width, 45)
  rect(tint, 15, 13, 19, 19)
  write(m.name, 25, '#fff7e8', 48, 31, 202)
  write(m.role, 22, '#cfdbdc', 262, 31, 150)
  // Large colour blocks and a stage word are legible at small projections.
  // The progress ribbon is drawn only when real step counts are available.
  rect(color, 16, 59, 124, 126)
  write(title, title.length > 2 ? 34 : 49, '#12232b', 28, 137, 104)
  write(line, 28, '#eef1ef', 160, 110, 250)
  if (total) {
    write('全组  ' + done + ' / ' + total, 25, '#b7c8ca', 160, 154, 250)
    const size = (width - 31) / total
    for (let i = 0; i < total; ++i) rect(i < done ? '#80d6a4' : '#475761', 16 + i * size, 207, size - 6, 15)
  } else {
    rect(key === 'idle' ? tint : color, 160, 138, 55, 7)
    rect('#344c55', 16, 211, width - 32, 5)
  }
}
