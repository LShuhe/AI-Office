import * as T from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'

export type Member = {
  id: string
  name: string
  role: string
  color: string
  status: string
  activity: string
  step?: { kind: string; task: string }
  job?: { status: string; steps: { status: string }[] }
}
export type OfficeProps = {
  members: Member[]
  selectedId?: string
  onSelect: (id: string) => void
  onComputer?: (id: string) => void
  onViewChange?: (angle: number, zoom: number) => void
  zoom?: number
  angle?: number
}

export const W = 13.6
export const D = 10
export const palette = ['#d48a36', '#9776d4', '#538dd9', '#51996d', '#d96b6b', '#367b86', '#826539', '#775eab']
export const accent = (m: Member | undefined, i: number) =>
  m?.color && /^#([\da-f]{3}|[\da-f]{6})$/i.test(m.color) ? m.color : palette[i % palette.length]
export const statusColor: Record<string, string> = {
  running: '#24a86b', idle: '#a2aaa6', done: '#428bcc', waiting: '#e79730', error: '#db5044',
  queued: '#d7a741', paused: '#ce9150', pending: '#dc8c35', cancelled: '#9f9694'
}

export function group(parent: T.Object3D, x = 0, y = 0, z = 0, yaw = 0) {
  const g = new T.Group()
  g.position.set(x, y, z)
  g.rotation.y = yaw
  parent.add(g)
  return g
}

export function rng(seed: number) {
  let s = seed
  return () => ((s = Math.imul(s, 1664525) + 1013904223 >>> 0) / 4294967296)
}

export function paper(width: number, height: number) {
  const c = document.createElement('canvas')
  c.width = width
  c.height = height
  return c.getContext('2d', { willReadFrequently: true })!
}

// Static props share a handful of instanced shapes. Monitors, lamps and hands
// remain separate, so new activity does not rebuild furniture or the room.
export class Kit {
  readonly shapes = {
    box: new T.BoxGeometry(1, 1, 1),
    soft: new RoundedBoxGeometry(1, 1, 1, 1, .11),
    leaf: new T.DodecahedronGeometry(.525),
    tube: new T.CylinderGeometry(.5, .5, 1, 12),
    pot: new T.CylinderGeometry(.5, .372, 1, 12),
    taper: new T.CylinderGeometry(.24, .5, 1, 12),
    disc: new T.SphereGeometry(.5, 9, 7),
    plane: new T.PlaneGeometry(1, 1),
    ring: new T.RingGeometry(.465, .5, 42)
  }
  readonly flat = new T.MeshLambertMaterial({ flatShading: true })
  readonly smooth = new T.MeshLambertMaterial()
  private colors = new Map<string, T.Color>()
  private bins = new Map<T.BufferGeometry, [T.Matrix4, T.Color][]>()

  color(hex: string) {
    let c = this.colors.get(hex)
    if (!c) this.colors.set(hex, c = new T.Color(hex))
    return c
  }

  part(p: T.Object3D, c: string, x: number, y: number, z: number,
       w: number, h: number, d: number, shape: keyof Kit['shapes'] = 'box',
       rx = 0, ry = 0, rz = 0) {
    const a = new T.Object3D()
    a.position.set(x, y, z)
    a.rotation.set(rx, ry, rz, 'YXZ')
    a.scale.set(w, h, d)
    a.userData.shape = this.shapes[shape]
    a.userData.tint = this.color(c)
    p.add(a)
  }

  beam(p: T.Object3D, c: string, a: number[], b: number[], diameter: number) {
    const start = new T.Vector3(...a)
    const end = new T.Vector3(...b)
    const delta = end.clone().sub(start)
    this.part(p, c, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2, diameter, delta.length(), diameter, 'tube')
    p.children[p.children.length - 1].quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), delta.normalize())
  }

  canvas(p: T.Object3D, ctx: CanvasRenderingContext2D, x: number, y: number, z: number,
         w: number, h: number, floor = false) {
    const map = new T.CanvasTexture(ctx.canvas)
    map.colorSpace = T.SRGBColorSpace
    map.anisotropy = 4
    const material = floor ? new T.MeshLambertMaterial({ map }) : new T.MeshBasicMaterial({ map })
    const m = new T.Mesh(this.shapes.plane, material)
    m.position.set(x, y, z)
    m.scale.set(w, h, 1)
    if (floor) m.rotation.x = -Math.PI / 2
    m.receiveShadow = floor
    p.add(m)
    return m
  }

  batch(root: T.Group) {
    root.updateWorldMatrix(true, true)
    const inv = root.matrixWorld.clone().invert()
    const live: T.Object3D[] = []
    root.traverse(o => {
      if (o === root) return
      if (o instanceof T.Mesh) {
        live.push(o)
        return
      }
      const shape: T.BufferGeometry = o.userData.shape
      if (!shape) return
      let bin = this.bins.get(shape)
      if (!bin) this.bins.set(shape, bin = [])
      bin.push([inv.clone().multiply(o.matrixWorld), o.userData.tint])
    })
    for (const m of live) root.attach(m)
    for (const child of [...root.children]) {
      if (!(child instanceof T.Mesh)) root.remove(child)
    }
    for (const [shape, transforms] of this.bins) {
      const smooth = shape === this.shapes.soft || shape === this.shapes.disc
      const batch = new T.InstancedMesh(shape, smooth ? this.smooth : this.flat, transforms.length)
      transforms.forEach(([mat, color], i) => {
        batch.setMatrixAt(i, mat)
        batch.setColorAt(i, color)
      })
      batch.castShadow = batch.receiveShadow = true
      root.add(batch)
    }
    this.bins.clear()
  }

  release(root: T.Object3D) {
    const released = new Set<T.Material>()
    root.traverse(o => {
      if (o instanceof T.InstancedMesh) o.dispose()
      if (o instanceof T.Mesh && o.material !== this.flat && o.material !== this.smooth && !released.has(o.material)) {
        o.material.map?.dispose()
        o.material.dispose()
        released.add(o.material)
      }
    })
    root.removeFromParent()
  }

  dispose() {
    for (const shape of Object.values(this.shapes)) shape.dispose()
    this.flat.dispose()
    this.smooth.dispose()
    this.colors.clear()
  }
}
