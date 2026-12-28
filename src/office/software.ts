import * as T from 'three'

const cachedTextures = new WeakMap<T.Texture, { version: number, image: ImageData }>()
const cachedFrames = new WeakMap<HTMLCanvasElement, { image: ImageData, depth: Float32Array }>()

function textureImage(texture: T.Texture | null) {
  if (!texture) return
  const cached = cachedTextures.get(texture)
  if (cached?.version === texture.version) return cached.image
  const tex = texture.image as HTMLCanvasElement
  const image = tex.getContext('2d')?.getImageData(0, 0, tex.width, tex.height)
  if (image) cachedTextures.set(texture, { version: texture.version, image })
  return image
}

// Some Windows and remote desktop sessions have no WebGL2 adapter. In that
// case use the same meshes and camera, rasterized only when state changes.
export function renderSoftware(canvas: HTMLCanvasElement, root: T.Scene, camera: T.OrthographicCamera) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  root.updateMatrixWorld(true)
  const w = canvas.width, h = canvas.height
  let frame = cachedFrames.get(canvas)
  if (!frame || frame.image.width !== w || frame.image.height !== h) {
    frame = { image: ctx.createImageData(w, h), depth: new Float32Array(w * h) }
    cachedFrames.set(canvas, frame)
  }
  const { image, depth } = frame
  const data = image.data
  data.fill(0)
  depth.fill(Infinity)
  const vp = new T.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
  const world = new T.Matrix4(), clip = new T.Matrix4(), rot = new T.Matrix3()
  const a = new T.Vector3(), b = new T.Vector3(), n = new T.Vector3()
  const color = new T.Color()
  const sun = new T.Vector3(-.41, .81, .42).normalize()
  const batches: T.Mesh[] = []
  root.traverseVisible((m) => { if (m instanceof T.Mesh) batches.push(m) })

  for (const m of batches) {
    const material = m.material as T.MeshLambertMaterial
    // Glass panes are intentionally clear in software mode.
    if (material.transparent) continue
    const tex = textureImage(material.map)
    const tw = tex?.width || 1, th = tex?.height || 1
    const pixels = tex?.data
    const { position: pos, uv } = m.geometry.attributes
    const index = m.geometry.index?.array
    const count = index?.length ?? pos.count
    const x = new Float32Array(pos.count), y = new Float32Array(pos.count), z = new Float32Array(pos.count)
    const instances = m instanceof T.InstancedMesh ? m.count : 1
    for (let j = 0; j < instances; j++) {
      if (m instanceof T.InstancedMesh) {
        m.getMatrixAt(j, world)
        world.premultiply(m.matrixWorld)
        m.getColorAt(j, color)
      } else {
        world.copy(m.matrixWorld)
        color.copy(material.color)
      }
      color.convertLinearToSRGB()
      rot.getNormalMatrix(world)
      clip.multiplyMatrices(vp, world)
      for (let v = 0; v < pos.count; v++) {
        a.fromBufferAttribute(pos, v).applyMatrix4(clip)
        x[v] = (1 + a.x) * w * .5
        y[v] = (1 - a.y) * h * .5
        z[v] = a.z
      }
      for (let i = 0; i < count; i += 3) {
        const ia = index?.[i] ?? i, ib = index?.[i + 1] ?? i + 1, ic = index?.[i + 2] ?? i + 2
        const ax = x[ia], ay = y[ia], bx = x[ib], by = y[ib], cx = x[ic], cy = y[ic]
        const dx = bx - ax, dy = by - ay, ex = cx - ax, ey = cy - ay
        const area = dx * ey - dy * ex
        if (area >= -.001) continue
        const minX = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - .5)), maxX = Math.min(w - 1, Math.floor(Math.max(ax, bx, cx) - .5))
        const minY = Math.max(0, Math.ceil(Math.min(ay, by, cy) - .5)), maxY = Math.min(h - 1, Math.floor(Math.max(ay, by, cy) - .5))
        if (maxX < minX || maxY < minY) continue
        n.fromBufferAttribute(pos, ia)
        a.fromBufferAttribute(pos, ib).sub(n)
        b.fromBufferAttribute(pos, ic).sub(n)
        n.crossVectors(a, b).applyNormalMatrix(rot)
        const light = .811 + n.y * .092 + Math.max(0, n.dot(sun)) * .193 + n.z * .047
        const tint = material instanceof T.MeshBasicMaterial ? 1 : light
        const red = color.r * tint * 255, green = color.g * tint * 255, blue = color.b * tint * 255
        for (let row = minY; row <= maxY; row++) {
          const sy = row + .5 - ay
          for (let col = minX; col <= maxX; col++) {
            const sx = col + .5 - ax
            const u = (sx * ey - sy * ex) / area, v = (dx * sy - dy * sx) / area, t = 1 - u - v
            if (u < -1e-6 || v < -1e-6 || t < -1e-6) continue
            const at = row * w + col, d = t * z[ia] + u * z[ib] + v * z[ic]
            if (depth[at] <= d) continue
            depth[at] = d
            const slot = at * 4
            if (pixels) {
              const tx = tw * (t * uv.getX(ia) + u * uv.getX(ib) + v * uv.getX(ic))
              const ty = th * (1 - (t * uv.getY(ia) + u * uv.getY(ib) + v * uv.getY(ic)))
              const off = 4 * (Math.min(th - 1, ty | 0) * tw + Math.min(tw - 1, tx | 0))
              data[slot] = pixels[off]
              data[slot + 1] = pixels[off + 1]
              data[slot + 2] = pixels[off + 2]
            } else {
              data[slot] = red
              data[slot + 1] = green
              data[slot + 2] = blue
            }
            data[slot + 3] = 255
          }
        }
      }
    }
  }
  ctx.putImageData(image, 0, 0)
}
