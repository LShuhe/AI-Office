import * as T from 'three'
import { D, W, Kit, group, paper, rng } from './kit'

const timber = '#b67b4a'
const oak = '#e5b67e'
const cream = '#fbf2df'
const ink = '#3e4342'
const leaves = ['#426a49', '#759653', '#51784a', '#84ac63', '#527c45', '#91b368']
const covers = ['#517772', '#d7875a', '#f5d893', '#fcf0d4', '#66879b', '#8a9679', '#d5b48a']

type Footprint = { x: number, z: number, chairX: number, chairZ: number }

function parquet(ctx: CanvasRenderingContext2D, seats: Footprint[]) {
  const rand = rng(9)
  ctx.fillStyle = '#bd8e5d'
  ctx.fillRect(0, 0, 1360, 1000)
  for (let row = 0; row < 25; row++) {
    let x = -Math.floor(rand() * 310)
    const y = row * 40
    while (x < 1360) {
      const width = Math.round(rand() * 150 + 250)
      const d = Math.floor(rand() * 14)
      ctx.fillStyle = 'rgb(' + (241 - d) + ',' + (202 - d) + ',' + (148 - d) + ')'
      ctx.fillRect(x, y, width - 1, 39)
      ctx.fillStyle = 'rgba(255,244,205,.32)'
      ctx.fillRect(x, y + 1, width - 2, 1)
      for (let i = 0; i < 10; i++) {
        ctx.fillStyle = rand() > .5 ? 'rgba(127,74,29,.07)' : 'rgba(255,252,216,.11)'
        ctx.fillRect(x + rand() * width * .48, y + rand() * 37, width * rand() * .5, rand() * 2)
      }
      x += width
    }
  }
  // Soft contact lighting under walls and along the two coves.
  const vertical = ctx.createLinearGradient(0, 0, 0, 190)
  const horizontal = ctx.createLinearGradient(0, 0, 180, 0)
  for (const g of [vertical, horizontal]) {
    g.addColorStop(0, 'rgba(111,61,25,.32)')
    g.addColorStop(.28, 'rgba(130,69,19,.12)')
    g.addColorStop(1, 'rgba(148,78,15,0)')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, 1360, 1000)
  }
  ctx.save()
  ctx.transform(1, 0, -.54, 1, 285, 0)
  const glow = ctx.createLinearGradient(0, 0, 0, 870)
  glow.addColorStop(0, 'rgba(255,250,186,.24)')
  glow.addColorStop(1, 'rgba(255,250,186,.03)')
  ctx.fillStyle = glow
  for (let j = 0; j < 5; j++) ctx.fillRect(j * 210, 0, 188, 835)
  ctx.restore()
  // Paint low, soft shadows with the wood grain. This also grounds the props
  // on machines without a WebGL shadow map.
  const shade = (x: number, z: number, rx: number, rz: number, opacity: number) => {
    ctx.save()
    ctx.transform(rx * 100, 0, 0, rz * 100, (x + W / 2) * 100, (z + D / 2) * 100)
    const fade = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
    fade.addColorStop(0, `rgba(90,53,19,${opacity})`)
    fade.addColorStop(.49, `rgba(100,59,21,${opacity * .66})`)
    fade.addColorStop(1, 'rgba(124,68,21,0)')
    ctx.fillStyle = fade
    ctx.fillRect(-1, -1, 2, 2)
    ctx.restore()
  }
  for (const s of seats) {
    shade(s.x + .12, s.z - .095, 1.66, .968, .265)
    shade(s.chairX, s.chairZ, .77, .62, .36)
    for (const x of [-1.03, 1.03]) for (const z of [-.38, .38]) shade(s.x + x, s.z + z, .28, .24, .24)
  }
  shade(-4.66, -4.4, 2.21, .86, .40)
  shade(3.94, -4.3, 2.61, .87, .33)
  shade(-5.815, -.775, .771, .671, .33)
  shade(6.032, -3.581, .848, .913, .4)
  shade(6.05, 3.86, .869, .836, .36)
}

export function plant(k: Kit, p: T.Object3D, x: number, y: number, z: number, h: number, seed: number) {
  const r = rng(seed + 171)
  const q = group(p, x, y, z)
  const potColor = [cream, '#c87951', '#e2aa6f', '#e0d9bd', '#e3e5d3'][seed % 5]
  k.part(q, potColor, 0, .17 * h, 0, .37 * h, .34 * h, .37 * h, 'pot')
  k.part(q, potColor, 0, .32 * h, 0, .394 * h, .055 * h, .394 * h, 'tube')
  k.part(q, '#60442d', 0, .35 * h, 0, .32 * h, .02 * h, .32 * h, 'tube')
  const count = h > 1 ? 11 : 7
  for (let i = 0; i < count; i++) {
    const angle = i * 2.4
    const size = .38 + r() * .25
    const incline = i === 0 ? 0 : .22 + r() * 1.04
    const dx = .38 * size * Math.sin(incline)
    k.part(q, leaves[(i + seed) % leaves.length],
      Math.sin(angle) * dx * h, (.36 + Math.cos(incline) * size * .51) * h, Math.cos(angle) * dx * h,
      h * (.10 + r() * .09), h * size, h * .126, 'leaf', incline, angle)
  }
}

function vine(k: Kit, p: T.Group, x: number, top: number, z: number, seed: number) {
  const r = rng(seed * 187 + 71)
  for (let j = 0; j < 4; j++) {
    const root = x + (j - 1.5) * .22
    const n = 3 + Math.floor(r() * 5)
    for (let i = 0; i < n; i++) {
      const a = (i % 2 ? -1 : 1) * .69
      k.part(p, leaves[(i + j) % leaves.length], root + Math.sin(i * .84) * .1,
        top - i * .14, z + Math.sin(1.42 * i + j * 5) * .07, .18, .25, .093, 'leaf', .3, 0, a)
    }
  }
}

function pendant(k: Kit, p: T.Group, x: number, y: number, z: number) {
  k.part(p, ink, x, (y + 3.53) * .5, z, .028, 3.53 - y, .028, 'tube')
  k.part(p, '#72573d', x, y + .08, z, .135, .2, .135, 'tube')
  k.part(p, '#efb461', x, y - .062, z, .59, .25, .59, 'taper')
  k.part(p, '#fff3b7', x, y - .198, z, .56, .057, .56, 'tube')
  k.part(p, '#fff8cd', x, y - .22, z, .20, .18, .2, 'disc')
}

function cornerTree(k: Kit, p: T.Group, x: number, z: number, h: number, seed: number) {
  const r = rng(seed)
  k.part(p, '#815c40', x, h * .39, z, .21, h * .75, .21, 'taper')
  for (let i = 0; i < 5; i++) {
    const dx = Math.sin(i * 2.4) * .47
    const dz = Math.cos(i * 2.4) * .41
    const y = h * (.68 + r() * .2)
    k.beam(p, '#76533a', [x, h * .44, z], [x + dx, y, z + dz], .078)
    k.part(p, leaves[(seed + i) % leaves.length], x + dx, y, z + dz, 1.15, 1.14, 1.21, 'leaf', r(), r(), r())
    k.part(p, leaves[(seed + i + 1) % leaves.length], x + dx * .75, y + .33, z + dz * .72,
      .96, .87, 1.05, 'leaf', .3, r(), .4)
  }
}

function windows(k: Kit, p: T.Group, length: number, count: number) {
  const gap = (length - .14) / count
  const origin = (.14 - length) / 2
  k.part(p, '#f0e4c7', 0, .326, 0, length - .08, .65, .143)
  k.part(p, timber, 0, .095, .03, length, .136, .166)
  k.part(p, oak, 0, .681, .037, length, .097, .285)
  k.part(p, '#b27a4b', 0, 3.44, 0, length, .187, .234)
  k.part(p, '#d4a56e', 0, 3.557, 0, length + .088, .055, .28)
  const glass = new T.MeshBasicMaterial({ color: '#cfe9e5', transparent: true, opacity: .23, depthWrite: false, side: T.DoubleSide })
  for (let i = 0; i < count; i++) {
    const x = origin + (i + .5) * gap
    const m = new T.Mesh(k.shapes.plane, glass)
    m.position.set(x, 2.024, -.006)
    m.scale.set(gap, 2.64, 1)
    p.add(m)
    k.part(p, '#817661', x, 2.908, 0, gap, .043, .056)
    k.part(p, '#918573', x, 1.84, 0, .043, 2.21, .065)
    k.part(p, timber, x, 3.455, .204, .112, .105, .612)
    k.part(p, '#e3bd8c', x, 3.52, .204, .112, .04, .612)
  }
  for (let i = 0; i <= count; i++) {
    k.part(p, timber, origin + i * gap, 1.7, 0, .148, 3.4, .167)
    k.part(p, '#d49b63', origin + i * gap + .029, 1.7, .087, .049, 3.4, .024)
  }
}

function library(k: Kit, p: T.Group) {
  const rand = rng(88)
  const q = group(p, -4.77, 0, -4.48)
  k.part(q, '#8e603d', 0, 1.2, -.245, 2.86, 2.33, .096)
  for (const x of [-1.38, 0, 1.38]) k.part(q, '#c38f5b', x, 1.22, 0, .092, 2.38, .569)
  for (let i = 0; i < 5; i++) {
    const y = .185 + i * .548
    k.part(q, oak, 0, y, 0, 2.841, .093, .581)
    if (i === 4) break
    for (let j = 0; j < 2; j++) {
      if (i === 2 && j === 0) {
        plant(k, q, -.65, y + .046, .063, .49, 3)
        continue
      }
      let x = -1.34 + j * 1.38
      while (x < (-.36 + j * 1.38)) {
        const h = .23 + rand() * .224
        const w = .088 + rand() * .10
        const tone = covers[Math.floor(rand() * covers.length)]
        k.part(q, tone, x + .06 + w / 2, y + h / 2 + .048, .076, w, h, .309)
        if (rand() < .39) k.part(q, cream, x + .06 + w / 2, y + .132, .233, w * .7, .019, .009)
        x += w + .021
      }
    }
  }
  plant(k, q, -1.03, 2.42, 0, .87, 2)
  k.part(q, ink, .67, 2.623, -.029, .549, .432, .082)
  k.part(q, '#feeed0', .67, 2.623, .02, .48, .36, .023)
  k.part(q, '#e29442', .669, 2.62, .03, .19, .19, .032, 'disc')
}

function coffee(k: Kit, p: T.Group) {
  const q = group(p, 4.36, 0, -4.35)
  k.part(q, '#a7784c', 0, .46, 0, 2.7, .84, .71)
  k.part(q, '#f1d7ad', 0, .931, 0, 2.79, .086, .815)
  for (let j = -1; j < 2; j++) {
    k.part(q, '#d5ac78', j * .881, .48, .364, .862, .767, .052)
    k.part(q, '#67482f', j * .881 + .272, .707, .41, .154, .036, .051)
  }
  k.part(q, ink, .61, 1.27, 0, .717, .60, .53, 'soft')
  k.part(q, '#171f25', .61, 1.201, .274, .52, .39, .035)
  k.part(q, '#c3bdb1', .61, 1.438, .305, .63, .14, .108)
  k.part(q, '#b5a99b', .61, 1.021, .31, .61, .049, .229)
  k.part(q, cream, .61, 1.131, .345, .169, .155, .169, 'tube')
  for (let j = 0; j < 3; j++) {
    k.part(q, j === 0 ? '#cf7851' : cream, .143 - .255 * j, 1.06, .075, .172, .178, .172, 'pot')
    k.part(q, '#895337', .143 - .255 * j, 1.153, .075, .13, .012, .13, 'tube')
  }
  plant(k, q, -1.016, .975, -.035, .712, 7)
  k.part(q, '#e6e9dc', -1.963, .64, .081, .64, 1.24, .64, 'soft')
  k.part(q, '#799392', -1.963, .795, .412, .467, .438, .046)
  k.part(q, '#8dbae1', -1.963, 1.52, .066, .489, .592, .489, 'tube')
  k.part(q, '#abd3ed', -1.963, 1.809, .066, .418, .13, .418, 'disc')
}

function lounge(k: Kit, p: T.Group) {
  const q = group(p, -4.586, 0, 1.78)
  k.part(q, '#e7dbc5', .073, .027, 0, 3.38, .044, 4.21)
  k.part(q, '#b7c5a0', .073, .054, 0, 3.25, .017, 4.065)
  for (const side of [-1, 1]) {
    for (let i = 0; i < 2; i++) {
      k.part(q, '#f5ecd3', .073, .064, side * (1.917 - i * .083), 3.217, .006, .033)
    }
  }
  const sofa = group(q, -1.128, .074, 0, Math.PI / 2)
  for (const x of [-1.286, 1.286]) {
    for (const z of [-.376, .376]) k.part(sofa, '#674a39', x, .111, z, .127, .222, .127, 'tube')
    k.part(sofa, '#7e8b50', x * 1.116, .498, -.011, .245, .704, 1.083, 'soft')
  }
  k.part(sofa, '#748446', 0, .272, 0, 3.012, .304, 1.058, 'soft')
  k.part(sofa, '#869254', 0, .609, -.435, 2.867, .936, .279, 'soft')
  for (let i = -1; i <= 1; i++) {
    k.part(sofa, '#a3af6d', i * .877, .468, .088, .86, .244, .83, 'soft')
    k.part(sofa, '#95a563', i * .877, .798, -.236, .857, .573, .238, 'soft', -.22)
  }
  k.part(sofa, '#edc77a', -1.069, .793, .108, .471, .443, .223, 'soft', -.3, -.266, -.351)
  k.part(sofa, '#fff0d0', .938, .824, .008, .457, .455, .199, 'soft', -.308, .22, .217)
  const table = group(q, .554, .079, .075)
  for (const x of [-.247, .247]) {
    for (const z of [-.525, .525]) k.beam(table, '#956239', [x * 1.25, 0, z * 1.08], [x, .401, z], .077)
  }
  k.part(table, '#eed1a3', 0, .464, 0, .952, .104, 1.624, 'soft')
  k.part(table, '#d0784b', .075, .55, .316, .381, .062, .533, 'box', 0, .184)
  k.part(table, cream, .075, .59, .316, .352, .029, .507, 'box', 0, .184)
  plant(k, table, -.05, .52, -.418, .459, 1)
  k.part(q, ink, -1.327, .081, 1.92, .47, .08, .47, 'tube')
  k.part(q, ink, -1.327, .982, 1.92, .036, 1.876, .036, 'tube')
  k.part(q, '#fbdfaa', -1.327, 1.886, 1.92, .697, .44, .697, 'taper')
}

function pinboard(k: Kit, q: T.Group, width: number, height: number, color: string) {
  k.part(q, oak, 0, 0, 0, width + .129, height + .129, .097)
  k.part(q, color, 0, 0, .053, width, height, .037)
  for (let j = 0; j < 3; j++) {
    const x = (j - 1) * width * .307
    k.part(q, '#9ea9a1', x, .32 * height, .078, width * .209, .061, .015)
    for (let i = 0; i < 2 + j % 2; i++) {
      k.part(q, ['#edbd65', '#8fc3c1', '#ec9775'][j], x, (.127 - .22 * i) * height,
        .089, width * .232, height * .177, .022, 'box', 0, 0, i * .04 - .037)
    }
  }
}

export function buildRoom(k: Kit) {
  const root = new T.Group()
  const base = group(root)
  k.part(base, '#ca9864', 0, -.135, 0, W, .255, D)
  k.part(base, '#9f7149', 0, -.264, 0, W - .142, .075, D - .142)
  k.part(base, '#ecc28d', 0, -.029, 0, W + .022, .065, D + .022)
  const context = paper(1360, 1000)
  const floor = k.canvas(base, context, 0, .007, 0, W, D, true)
  lounge(k, base)
  plant(k, base, 6.032, .013, -3.671, 1.747, 3)
  plant(k, base, 5.868, .013, -3.057, .806, 1)
  plant(k, base, -5.815, .013, -.775, 1.693, 2)
  plant(k, base, 6.131, .013, 3.68, 1.32, 7)
  plant(k, base, 5.712, .013, 4.201, .828, 0)
  k.batch(base)

  const back = group(root, 0, 0, -D / 2 + .09)
  windows(k, back, W, 6)
  for (const [x, seed] of [[-2.3, 8], [4.64, 7], [5.58, 5]]) vine(k, back, x, 3.49, .192, seed)
  pinboard(k, group(back, -.258, 1.84, .105), 2.43, 1.483, '#edeee1')
  pendant(k, back, -3.38, 2.77, .438)
  pendant(k, back, 3.374, 2.767, .438)
  cornerTree(k, back, -5.45, -1.044, 3.866, 4)
  cornerTree(k, back, 2.58, -1.13, 3.581, 9)
  k.batch(back)
  const left = group(root, -W / 2 + .09, 0, 0, Math.PI / 2)
  windows(k, left, D, 4)
  vine(k, left, -1.891, 3.498, .201, 8)
  vine(k, left, .478, 3.502, .204, 9)
  pendant(k, left, -1.22, 2.772, .438)
  cornerTree(k, left, -2.513, -1.201, 3.85, 18)
  cornerTree(k, left, 1.198, -1.164, 3.361, 0)
  k.batch(left)
  const cabinet = group(root)
  library(k, cabinet)
  coffee(k, cabinet)
  k.batch(cabinet)
  return { root, left, back, floor(seats: Footprint[]) {
    parquet(context, seats)
    floor.material.map!.needsUpdate = true
  } }
}
