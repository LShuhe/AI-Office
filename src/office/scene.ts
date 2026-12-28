import * as T from 'three'
import { Kit, type OfficeProps } from './kit'
import { buildRoom } from './room'
import { buildStations } from './stations'
import { drawMonitor, screenState } from './display'
import { renderSoftware } from './software'
import { navigation } from './navigation'

export type Marker = { id: string, x: number, y: number, size: number }
type Point = { x: number, y: number }
type Pick = { id: string, body: Point, desk: Point }

function lightRoom(scene: T.Scene) {
  const light = new T.DirectionalLight('#fff0d8', 1.96)
  light.position.set(-7, 12, 6)
  light.castShadow = true
  const shadow = light.shadow
  Object.assign(shadow.camera, { left: -10, right: 10, top: 10, bottom: -10, near: .5, far: 39 })
  shadow.camera.updateProjectionMatrix()
  shadow.mapSize.set(1536, 1536)
  shadow.normalBias = .019
  shadow.bias = -.00019
  shadow.radius = 2.2
  const fill = new T.DirectionalLight('#f1f8ff', .86)
  fill.position.set(6, 5, 2)
  const sky = new T.HemisphereLight('#fffdf6', '#f2dfcf', 1.66)
  scene.add(sky, light, fill)
  return light
}

// Project the stable outer envelope, including the two cutaway walls. Cache
// the world points so a rotation does not traverse each desk and key, and
// crossing a cutaway angle does not suddenly jump to a new scale.
function roomBounds(root: T.Group) {
  const corners: T.Vector3[] = []
  const world = new T.Matrix4()
  root.updateMatrixWorld(true)
  root.traverse(m => {
    if (!(m instanceof T.Mesh)) return
    if (!m.geometry.boundingBox) m.geometry.computeBoundingBox()
    const box = m.geometry.boundingBox!
    const count = m instanceof T.InstancedMesh ? m.count : 1
    for (let j = 0; j < count; ++j) {
      if (m instanceof T.InstancedMesh) {
        m.getMatrixAt(j, world)
        world.premultiply(m.matrixWorld)
      } else world.copy(m.matrixWorld)
      for (let corner = 0; corner < 8; ++corner) {
        corners.push(new T.Vector3(corner & 1 ? box.max.x : box.min.x,
          corner & 2 ? box.max.y : box.min.y, corner & 4 ? box.max.z : box.min.z).applyMatrix4(world))
      }
    }
  })
  return corners
}

function frame(corners: T.Vector3[], camera: T.OrthographicCamera, w: number, h: number, zoom: number, yaw: number) {
  const ratio = w / h
  const elev = T.MathUtils.clamp(.591 - (ratio - 1.38) * .204, .412, .781)
  camera.position.set(Math.sin(yaw) * 26, Math.tan(elev) * 26, Math.cos(yaw) * 26)
  camera.lookAt(0, 0, 0)
  camera.updateMatrixWorld(true)
  const box = new T.Box3(), v = new T.Vector3()
  for (const corner of corners) box.expandByPoint(v.copy(corner).applyMatrix4(camera.matrixWorldInverse))
  const center = box.getCenter(new T.Vector3()), size = box.getSize(new T.Vector3())
  const side = .511 * Math.max(size.x / ratio, size.y) / T.MathUtils.clamp(zoom, .6, 2)
  camera.left = center.x - ratio * side
  camera.right = center.x + ratio * side
  camera.bottom = center.y - side
  camera.top = center.y + side
  camera.updateProjectionMatrix()
  return h / (2 * side)
}

function placeNames(marks: Marker[], picks: Pick[], w: number, h: number, unit: number) {
  const used: Marker[] = []
  const bar = w < 480 ? 20 : 23
  for (const m of marks.sort((a, b) => a.y - b.y)) {
    const x = m.x, y = m.y
    let best = Infinity
    for (const dy of [0, -bar, bar * -2, bar, 2 * bar, -3 * bar]) {
      for (const dx of [0, -.59, .59, -1, 1]) {
        const mx = T.MathUtils.clamp(x + dx * m.size, m.size / 2 + 3, w - m.size / 2 - 3)
        const my = T.MathUtils.clamp(y + dy, bar + 4, h - 4)
        let penalty = Math.abs(mx - x) + Math.abs(my - y) * 1.1
        for (const other of used) {
          if (Math.abs(mx - other.x) < (m.size + other.size) / 2 + 3 && Math.abs(my - other.y) < bar + 2) penalty += 550
        }
        for (const other of picks) {
          if (Math.abs(mx - other.body.x) < .365 * unit + m.size / 2 &&
              Math.abs(my - bar / 2 - other.body.y + .278 * unit) < bar / 2 + .314 * unit) penalty += 115
          if (Math.abs(mx - other.desk.x) < .35 * unit + m.size / 2 &&
              Math.abs(my - bar / 2 - other.desk.y) < bar / 2 + .18 * unit) penalty += 88
        }
        if (penalty < best) {
          best = penalty
          m.x = mx
          m.y = my
        }
      }
    }
    used.push(m)
  }
  return used
}

export function openOffice(node: HTMLDivElement, mark: (markers: Marker[]) => void) {
  const scene = new T.Scene()
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, .1, 110)
  const k = new Kit()
  const room = buildRoom(k)
  const corners = roomBounds(room.root)
  const sun = lightRoom(scene)
  const noMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
  const canvas = document.createElement('canvas')
  canvas.className = 'ao-world'
  canvas.setAttribute('aria-hidden', 'true')
  let renderer: T.WebGLRenderer | null = null
  try {
    const context = canvas.getContext('webgl2', { alpha: true, antialias: true, powerPreference: 'low-power' })
    if (context) {
      renderer = new T.WebGLRenderer({ canvas, context, alpha: true, antialias: true })
      renderer.shadowMap.enabled = true
      renderer.shadowMap.type = T.PCFSoftShadowMap
      renderer.shadowMap.autoUpdate = false
      renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
    }
  } catch { renderer = null }
  const software = document.createElement('canvas')
  software.className = 'ao-world'
  software.setAttribute('aria-hidden', 'true')
  let usingGPU = !!renderer
  node.append(canvas, software)
  scene.add(room.root)

  let stations: ReturnType<typeof buildStations> | undefined
  let props: OfficeProps | undefined
  let base = '', width = 0, height = 0, unit = 1, hover = '', active = false
  let request = 0, last = 0, dirty = true, destroyed = false
  let picks: Pick[] = []

  function next() {
    if (!destroyed && !request && document.visibilityState !== 'hidden') request = requestAnimationFrame(paint)
  }

  function paint(t: number) {
    request = 0
    if (!props || !stations || !width || !height || destroyed) return
    const animate = usingGPU && active && !noMotion.matches
    if (!dirty && !animate) return
    if (!dirty && t - last < 66) { next(); return }
    last = t
    dirty = false
    const { members, selectedId } = props
    stations.seats.forEach((s, i) => {
      const m = members[i]
      if (!s.worker || !m) return
      s.ring.visible = m.id === hover || m.id === selectedId
      const run = animate && m.status === 'running'
      const f = t * .001 + i
      s.worker.torso.rotation.x = run ? .044 + .02 * Math.sin(f * 4) : 0
      s.worker.arms.forEach((arm, j) => {
        arm.rotation.x = run ? -.063 + .067 * Math.sin(f * 14 + j * Math.PI) : 0
      })
    })
    if (usingGPU) renderer!.render(scene, camera)
    else renderSoftware(software, scene, camera)
    if (animate) next()
  }

  function fit() {
    if (!stations || !props) return
    const w = node.clientWidth, h = node.clientHeight
    if (!w || !h) { width = 0; height = 0; return }
    if (w !== width || h !== height) {
      width = w
      height = h
      canvas.hidden = !usingGPU
      software.hidden = usingGPU
      if (usingGPU) renderer!.setSize(w, h, false)
      else {
        const ratio = Math.min(1.55, 1400 / w, 1050 / h)
        software.width = Math.round(w * ratio)
        software.height = Math.round(h * ratio)
      }
    }
    const yaw = .612 + (props.angle || 0) * Math.PI / 180
    const back = Math.cos(yaw) > -.04, left = Math.sin(yaw) > -.04
    if (renderer && (back !== room.back.visible || left !== room.left.visible)) renderer.shadowMap.needsUpdate = true
    room.back.visible = back
    room.left.visible = left
    unit = frame(corners, camera, w, h, props.zoom || 1, yaw)
    const pt = (v: T.Vector3) => {
      const a = v.clone().project(camera)
      return { x: w * (a.x + 1) / 2, y: h * (1 - a.y) / 2 }
    }
    const labels: Marker[] = []
    picks = []
    for (const [i, m] of props.members.entries()) {
      const seat = stations.seats[i]
      const pos = pt(seat.anchor)
      const person = pt(seat.body)
      picks.push({ id: m.id, body: person, desk: pt(seat.desk) })
      if (person.x < -.25 * unit || person.x > w + .25 * unit || person.y < 0 || person.y > h + .75 * unit) continue
      const nameWidth = [...m.name].reduce((size, ch) => size + (/[^\x00-\x7f]/.test(ch) ? 12 : 7), 31)
      const suffix = w >= 480 && ['waiting','running','error'].includes(m.status) ? 32 : 0
      const size = Math.min(w < 480 ? 65 : 95 + suffix / 2, Math.max(42, nameWidth + suffix))
      labels.push({ id: m.id, x: pos.x, y: pos.y - 2, size })
    }
    mark(placeNames(labels, picks, w, h, unit))
    dirty = true
    next()
  }

  function update(data: OfficeProps) {
    const key = JSON.stringify(data.members.map(m => [m.id, m.color, m.name]))
    const reflow = base !== key || props?.angle !== data.angle || props?.zoom !== data.zoom ||
      data.members.some((m, i) => props?.members[i]?.status !== m.status)
    if (base !== key || !stations) {
      const oldCount = stations?.seats.length
      if (stations) k.release(stations.root)
      stations = buildStations(k, data.members)
      if (oldCount !== stations.seats.length) room.floor(stations.seats.map(s => s.footprint))
      scene.add(stations.root)
      if (renderer) renderer.shadowMap.needsUpdate = true
      base = key
    }
    if (data.selectedId !== props?.selectedId) dirty = true
    props = data
    active = data.members.some(m => m.status === 'running')
    stations.seats.forEach((s, index) => {
      const m = data.members[index]
      const display = m && screenState(m)
      const stamp = m ? JSON.stringify([m.role, display]) : 'empty'
      if (stamp === s.stamp) return
      s.stamp = stamp
      drawMonitor(s.monitor.ctx, m, index, display)
      s.monitor.light.material.color.set(!m || display?.key === 'idle' ? '#657578' : display.color)
      s.monitor.panel.material.map!.needsUpdate = true
      dirty = true
    })
    if (reflow) fit()
    else if (dirty) next()
  }
  function highlight(id: string) {
    if (hover === id) return
    hover = id
    node.style.cursor = id ? 'pointer' : ''
    dirty = true
    next()
  }
  function hit(e: MouseEvent) {
    const bounds = node.getBoundingClientRect()
    let best = 1, id = '', desk = false
    for (const s of picks) {
      for (const point of [s.body, s.desk]) {
        const dx = (e.clientX - bounds.left - point.x) / (Math.max(20, unit * (point === s.body ? .58 : 1.06)))
        const dy = (e.clientY - bounds.top - point.y) / Math.max(21, unit * .834)
        const d = dx * dx + dy * dy
        if (d <= best) { id = s.id; best = d; desk = point === s.desk }
      }
    }
    return { id, desk }
  }
  const stopNavigation = navigation(node, () => props, hit, highlight)
  const show = () => { dirty = true; next() }
  const fallback = (e: Event) => { e.preventDefault(); usingGPU = false; width = 0; fit() }
  const restore = () => {
    usingGPU = !!renderer
    if (renderer) renderer.shadowMap.needsUpdate = true
    width = 0
    fit()
  }
  const observer = new ResizeObserver(fit)
  observer.observe(node)
  canvas.addEventListener('webglcontextlost', fallback)
  canvas.addEventListener('webglcontextrestored', restore)
  document.addEventListener('visibilitychange', show)
  noMotion.addEventListener('change', show)
  return {
    update, highlight,
    dispose() {
      destroyed = true
      observer.disconnect()
      cancelAnimationFrame(request)
      document.removeEventListener('visibilitychange', show)
      noMotion.removeEventListener('change', show)
      canvas.removeEventListener('webglcontextlost', fallback)
      canvas.removeEventListener('webglcontextrestored', restore)
      stopNavigation()
      node.style.cursor = ''
      k.release(scene)
      k.dispose()
      sun.shadow.dispose()
      renderer?.dispose()
      renderer?.forceContextLoss()
      canvas.remove()
      software.remove()
    }
  }
}
