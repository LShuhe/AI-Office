import type { OfficeProps } from './kit'

type Pick = {id: string, desk: boolean}
type Drag = {id: number; x: number; y: number; start: Pick; angle: number; moved: boolean}

// Keep the toolbar the single source of truth. Coalesce touchpad and pen input
// so a burst of events produces at most one React update per animation frame.
export function navigation(node: HTMLDivElement, read: () => OfficeProps | undefined,
                           hit: (event: MouseEvent) => Pick, highlight: (id: string) => void) {
  let gesture: Drag | undefined
  let blockClick = false
  let pending: { angle: number; zoom: number } | undefined
  let request = 0, wheelDelta = 0, lastWheel = 0
  const area = node.parentElement || node
  const view = () => pending || { angle: read()?.angle ?? 0, zoom: read()?.zoom ?? 1 }
  function schedule(angle: number, zoom: number) {
    pending = {angle, zoom}
    if (request) return
    request = requestAnimationFrame(() => {
      request = 0
      const next = pending!
      pending = undefined
      read()?.onViewChange?.(next.angle, next.zoom)
    })
  }
  function down(e: PointerEvent) {
    if (!e.isPrimary || e.button !== 0 || gesture) return
    blockClick = false
    gesture = {id: e.pointerId, x: e.clientX, y: e.clientY, angle: view().angle, start: hit(e), moved: false}
    node.setPointerCapture(e.pointerId)
  }
  function move(e: PointerEvent) {
    if (!gesture) { if (e.pointerType !== 'touch') highlight(hit(e).id); return }
    if (gesture.id !== e.pointerId) return
    const dx = e.clientX - gesture.x, dy = e.clientY - gesture.y
    if (!gesture.moved && dx * dx + dy * dy < 25) return
    if (!gesture.moved) {
      gesture.moved = true
      highlight('')
      if (read()?.onViewChange) node.classList.add('ao-dragging')
    }
    if (read()?.onViewChange) {
      const degrees = dx * 180 / Math.max(node.clientWidth, 330)
      schedule(Math.round((gesture.angle - degrees) * 10) / 10, view().zoom)
    }
  }
  function end(e: PointerEvent) {
    if (!gesture || gesture.id !== e.pointerId) return
    const target = hit(e)
    const moved = gesture.moved || Math.hypot(e.clientX - gesture.x, e.clientY - gesture.y) >= 5
    blockClick = moved || e.type !== 'pointerup' || target.id !== gesture.start.id || target.desk !== gesture.start.desk
    gesture = undefined
    node.classList.remove('ao-dragging')
    if (node.hasPointerCapture(e.pointerId)) node.releasePointerCapture(e.pointerId)
    if (blockClick || e.pointerType === 'touch') highlight('')
  }
  function click(e: MouseEvent) {
    if (blockClick || gesture || e.button !== 0) return
    const {id, desk} = hit(e), props = read()
    if (id && props) (desk && props.onComputer || props.onSelect)(id)
  }
  function wheel(e: WheelEvent) {
    if (!read()?.onViewChange || gesture || e.ctrlKey || e.metaKey || !e.deltaY) return
    e.preventDefault()
    if (e.timeStamp - lastWheel > 160 || Math.sign(wheelDelta) !== Math.sign(e.deltaY)) wheelDelta = 0
    lastWheel = e.timeStamp
    wheelDelta += e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? node.clientHeight : 1)
    if (Math.abs(wheelDelta) < 32) return
    const direction = Math.sign(wheelDelta)
    wheelDelta = 0
    const {angle, zoom} = view()
    const next = Math.min(20, Math.max(6, Math.round(zoom * 10) - direction)) / 10
    if (next !== zoom) {
      highlight('')
      schedule(angle, next)
    }
  }
  const leave = () => highlight('')
  node.addEventListener('pointerdown', down)
  node.addEventListener('pointermove', move)
  node.addEventListener('pointerup', end)
  node.addEventListener('pointercancel', end)
  node.addEventListener('lostpointercapture', end)
  node.addEventListener('pointerleave', leave)
  node.addEventListener('click', click)
  area.addEventListener('wheel', wheel, {passive: false})
  return () => {
    cancelAnimationFrame(request)
    node.removeEventListener('pointerdown', down)
    node.removeEventListener('pointermove', move)
    node.removeEventListener('pointerup', end)
    node.removeEventListener('pointercancel', end)
    node.removeEventListener('lostpointercapture', end)
    node.removeEventListener('pointerleave', leave)
    node.removeEventListener('click', click)
    area.removeEventListener('wheel', wheel)
    if (gesture && node.hasPointerCapture(gesture.id)) node.releasePointerCapture(gesture.id)
    node.classList.remove('ao-dragging')
  }
}
