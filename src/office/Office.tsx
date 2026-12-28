import { useLayoutEffect, useRef, useState } from 'react'
import { labels } from '../types'
import type { OfficeProps } from './kit'
import { screenState } from './display'
import { openOffice, type Marker } from './scene'
import './office.css'

export type { OfficeProps, Member } from './kit'

export default function Office(props: OfficeProps) {
  const node = useRef<HTMLDivElement>(null)
  const unit = useRef<ReturnType<typeof openOffice> | null>(null)
  const [anchors, setAnchors] = useState<Marker[]>([])

  useLayoutEffect(() => {
    const engine = openOffice(node.current!, setAnchors)
    unit.current = engine
    return () => {
      unit.current = null
      engine.dispose()
    }
  }, [])
  useLayoutEffect(() => { unit.current?.update(props) })

  const controls = props.onViewChange ? '拖动画面旋转，滚轮缩放。点击人物查看工位，点击电脑打开工作台。' : undefined
  return <div className="ao-office" role="group" aria-label="三维办公室" aria-description={controls} data-pan={!!props.onViewChange}>
    <div ref={node} className="ao-surface" />
    {anchors.map(a => {
      const m = props.members.find(member => member.id === a.id)
      if (!m) return null
      const description = [m.name, m.role, labels[m.status]].filter(Boolean).join(' · ')
      const {key, title, color} = screenState(m)
      const live = m.status === 'running' || m.status === 'error' || m.status === 'waiting'
      const enter = () => unit.current?.highlight(m.id)
      const leave = () => unit.current?.highlight('')
      return <button key={m.id} type="button" title={live ? description + ' · ' + title : description}
        data-office-member={m.id} data-status={m.status} data-phase={key}
        aria-label={`查看 ${description}`} aria-pressed={props.selectedId === m.id}
        className="ao-nameplate" style={{ left: a.x, top: a.y, width: a.size }}
        onPointerEnter={enter} onPointerLeave={leave} onFocus={enter} onBlur={leave}
        onClick={() => props.onSelect(m.id)}>
        <i style={{ backgroundColor: color }} />
        <span>{m.name}</span>
        {live && <small>{title}</small>}
      </button>
    })}
  </div>
}
