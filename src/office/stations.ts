import * as T from 'three'
import { Kit, group, paper, accent, type Member } from './kit'
import { plant } from './room'

const ink = '#28343c'
const aluminum = '#535e60'
const hairColors = ['#49332b', '#443342', '#2a2d36', '#925135', '#312a25', '#e0ad67']
const tones = ['#f1b587', '#ffcda3', '#f1b17a', '#f4bd91', '#b97e56', '#eac6ac']

function hardware(k: Kit, t: T.Group, i: number, tint: string) {
  // A small tower attached beneath the desk, with a cable tray and a route
  // from the monitor stand. These are visible from the reverse camera angle.
  k.part(t, '#454e50', .821, .47, -.112, .314, .696, .654, 'soft')
  k.part(t, '#222d32', .821, .47, .221, .268, .638, .022)
  k.part(t, tint, .821, .745, .234, .149, .012, .008)
  for (let line = 0; line < 5; ++line) k.part(t, '#4e575a', .821, .248 + .041 * line, .234, .197, .012, .008)
  k.part(t, aluminum, .017, .729, -.469, 1.857, .112, .145)
  k.beam(t, ink, [.304, 1.148, -.4], [.344, .991, -.591], .022)
  k.beam(t, ink, [.344, .991, -.591], [.38, .789, -.571], .022)
  k.beam(t, ink, [.38, .789, -.571], [.717, .655, -.426], .022)
  if (i % 2) {
    const lamp = group(t, -1.032, .949, .291, .15)
    k.part(lamp, '#58635f', 0, .014, 0, .212, .028, .212, 'tube')
    k.beam(lamp, '#465153', [0, .016, 0], [-.06, .446, -.036], .028)
    k.beam(lamp, '#465153', [-.06, .446, -.036], [.224, .627, -.094], .029)
    k.part(lamp, '#ce965c', -.06, .446, -.036, .073, .068, .068, 'disc')
    k.part(lamp, '#e0b27a', .249, .576, -.097, .231, .155, .231, 'taper', 0, 0, .374)
    k.part(lamp, '#fff5c5', .276, .504, -.097, .203, .025, .203, 'tube', 0, 0, .374)
  } else {
    k.part(t, '#3a4349', -.916, .957, .234, .181, .023, .334, 'soft', 0, .133)
    k.part(t, '#556a76', -.916, .971, .234, .159, .006, .297, 'box', 0, .133)
  }
}

function desk(k: Kit, t: T.Group, i: number, tint: string) {
  const oak = ['#d0995b', '#ce9f68', '#deab73', '#cd9052'][i % 4]
  for (const x of [-1.03, 1.03]) {
    for (const z of [-.38, .38]) {
      k.part(t, aluminum, x, .455, z, .069, .84, .076)
      k.part(t, ink, x, .062, z, .091, .072, .095)
    }
    k.part(t, aluminum, x, .809, 0, .077, .077, .918)
  }
  k.part(t, aluminum, 0, .674, -.378, 2.049, .211, .059)
  k.part(t, '#a77849', 0, .845, 0, 2.349, .066, 1.121)
  k.part(t, oak, 0, .9, 0, 2.388, .091, 1.155)
  hardware(k, t, i, tint)
  k.part(t, '#465155', .042, .956, .209, 1.452, .021, .541)
  k.part(t, '#ece5d7', -.006, .987, .217, .662, .052, .23, 'box', 0, -.26)
  const keyboard = group(t, -.006, 1.018, .217, -.26)
  for (let row = -1; row <= 1; row++) {
    k.part(keyboard, '#8e8e82', 0, 0, row * .062, .607, .012, .041)
    for (let col = -3; col <= 3; col++) {
      if (row === 1 && Math.abs(col) === 1) continue
      const key = col === 3 && row === 0 || col === -3 && row === -1 ? tint : '#fff7e9'
      k.part(keyboard, key, .075 * col, .008, row * .062, row === 1 && col === 0 ? .213 : .06, .006, .042)
    }
  }
  k.part(t, '#faf6ef', .539, .99, .293, .116, .089, .188, 'disc')
  const mount = group(t, .305, .943, -.287, -.108)
  k.part(mount, aluminum, 0, .025, .015, .476, .047, .295, 'soft')
  k.part(mount, ink, 0, .219, -.069, .084, .425, .077)
  const screen = group(mount, 0, .587, 0)
  screen.rotation.x = -.076
  k.part(screen, '#202b2f', 0, -.038, 0, 1.24, .793, .077, 'soft')
  k.part(screen, aluminum, 0, -.368, .042, 1.194, .072, .013)
  k.part(screen, tint, .525, -.372, .055, .041, .023, .018)
  k.part(screen, '#3d484f', 0, -.062, -.055, .442, .344, .051, 'soft')
  k.part(screen, ink, 0, .371, 0, .166, .067, .067, 'soft')
  k.part(screen, '#8da2ac', 0, .371, .035, .031, .031, .008, 'disc')
  // A desk light remains visible even when the screen faces away.
  const light = new T.Mesh(k.shapes.box, new T.MeshBasicMaterial({color: '#677477'}))
  light.scale.set(.413, .05, .083)
  light.position.set(.345, .352, 0)
  screen.add(light)
  const ctx = paper(424, 240)
  const panel = k.canvas(screen, ctx, 0, 0, .044, 1.17, .66)
  if (i % 2 === 0) plant(k, t, -.896, .948, -.245, .631, i + 2)
  else {
    k.part(t, tint, -.906, .99, -.245, .328, .096, .46, 'box', 0, -.14)
    k.part(t, '#fef2d5', -.906, 1.055, -.245, .341, .033, .471, 'box', 0, -.14)
    k.part(t, '#8d6e5a', -.875, 1.092, -.257, .034, .023, .398, 'box', 0, -.4)
  }
  k.part(t, tint, .908, 1.046, .357, .162, .201, .162, 'tube')
  k.part(t, '#755239', .908, 1.148, .357, .134, .012, .134, 'tube')
  k.part(t, tint, 1.005, 1.054, .357, .104, .096, .049, 'tube', Math.PI / 2)
  return { ctx, panel, light }
}

function chair(k: Kit, t: T.Group) {
  for (let i = 0; i < 5; i++) {
    const spoke = group(t, 0, 0, 0, i * Math.PI * .4)
    k.part(spoke, aluminum, 0, .165, .196, .043, .05, .431, 'box', .128)
    k.part(spoke, ink, 0, .093, .411, .111, .072, .111, 'tube', 0, 0, Math.PI / 2)
  }
  k.part(t, '#818786', 0, .308, 0, .092, .342, .092, 'tube')
  k.part(t, ink, 0, .502, 0, .65, .129, .582, 'soft')
  k.part(t, ink, 0, .885, -.326, .64, .801, .122, 'soft', -.077)
  k.part(t, '#47515a', 0, .912, -.388, .524, .619, .032, 'soft', -.077)
  k.part(t, '#242e37', 0, .872, -.414, .06, .686, .049, 'soft', -.077)
}

function person(k: Kit, t: T.Group, index: number, tint: string) {
  const variant = index % 4
  const skin = tones[index % tones.length]
  const hair = hairColors[index % hairColors.length]
  const torso = group(t, 0, .559, 0)
  for (const s of [-1, 1]) {
    k.part(torso, '#36424d', .121 * s, .094, .243, .188, .169, .515, 'soft')
    k.part(torso, '#36424d', .121 * s, -.094, .431, .188, .411, .173, 'soft')
    k.part(torso, '#f7f0e4', .121 * s, -.314, .471, .194, .114, .267, 'soft')
  }
  k.part(torso, tint, 0, .366, .034, .519, .579, .403, 'soft')
  k.part(torso, skin, 0, .661, .051, .245, .144, .229, 'tube')
  k.part(torso, '#f2ead8', 0, .608, .24, .162, .068, .021)
  const head = group(torso, .029, .99, .029, -.559)
  k.part(head, skin, 0, 0, .048, .622, .605, .569, 'soft')
  k.part(head, hair, 0, .273, .034, .694, .184, .633, 'soft')
  k.part(head, hair, 0, .131, -.217, .683, .387, .196, 'soft')
  k.part(head, hair, -.113, .192, .331, .45, .139, .081, 'soft', 0, 0, .09)
  for (const s of [-1, 1]) {
    k.part(head, hair, .301 * s, .087, .065, .088, .298, .33, 'soft')
    k.part(head, skin, .327 * s, -.034, .099, .101, .132, .145, 'soft')
    k.part(head, '#302825', .131 * s, -.001, .338, .052, .074, .02, 'soft')
    k.part(head, '#df8d73', .19 * s, -.086, .334, .071, .029, .02)
    if (variant === 0) {
      for (const side of [-1, 1]) {
        k.part(head, '#3a3733', .135 * s, .079 * side, .342, .235, .024, .031)
        k.part(head, '#3a3733', .135 * s + .108 * side, 0, .342, .022, .166, .031)
      }
      k.part(head, '#3a3733', .284 * s, .066, .25, .018, .028, .194)
    }
    if (variant === 2) {
      k.part(head, '#273345', .352 * s, .001, .052, .228, .109, .224, 'tube', 0, 0, Math.PI / 2)
      k.part(head, tint, .408 * s, .001, .052, .138, .023, .142, 'tube', 0, 0, Math.PI / 2)
      k.part(head, '#273345', .36 * s, .215, .04, .042, .323, .085)
    }
  }
  k.part(head, '#a85443', 0, -.141, .335, .085, .018, .014)
  if (variant === 0) {
    k.part(head, hair, -.161, .364, .137, .39, .092, .372, 'soft', 0, -.13, .116)
    k.part(head, '#3a3733', 0, .018, .352, .063, .022, .022)
  } else if (variant === 1) {
    k.part(head, hair, .028, .409, -.132, .349, .27, .285, 'soft')
    k.part(head, tint, 0, .349, -.136, .254, .042, .264, 'tube')
    k.part(head, hair, 0, -.039, -.221, .699, .461, .202, 'soft')
  } else if (variant === 2) {
    k.part(head, '#273345', 0, .368, .04, .732, .045, .088, 'soft')
  } else {
    k.part(head, tint, 0, .321, .012, .716, .237, .643, 'soft')
    k.part(head, tint, 0, .226, .339, .638, .05, .32, 'soft')
  }
  const arms: T.Group[] = []
  for (const s of [-1, 1]) {
    const arm = group(torso, .267 * s, .47, .127, s > 0 ? -.115 : .348)
    k.part(arm, tint, 0, -.007, .121, .166, .173, .338, 'soft', .083)
    k.part(arm, skin, 0, .003, .377, .129, .122, .263, 'soft', -.093)
    k.part(arm, skin, 0, .032, .541, .16, .115, .152, 'soft')
    k.batch(arm)
    arm.removeFromParent()
    arms.push(arm)
  }
  k.batch(torso)
  torso.add(...arms)
  return { torso, arms }
}

export function buildStations(k: Kit, members: Member[]) {
  const root = new T.Group()
  const count = Math.max(4, members.length)
  const columns = count > 4 ? 3 : 2
  const rows = Math.ceil(count / columns)
  const dx = columns === 2 ? 4.027 : 3.067
  const dz = rows === 2 ? 3.889 : 2.636
  const seats = Array.from({ length: count }, (_, i) => {
    const x = 1.64 + (i % columns - (columns - 1) / 2) * dx
    const z = -.476 + (Math.floor(i / columns) - (rows - 1) / 2) * dz
    const tint = accent(members[i], i)
    const station = group(root, x, 0, z)
    const table = group(station)
    const monitor = desk(k, table, i, tint)
    const cx = -.398, cz = .861, yaw = 2.44
    chair(k, group(table, cx, 0, cz, yaw))
    k.batch(table)
    const worker = members[i] ? person(k, group(station, cx, 0, cz, yaw), i, tint) : null
    const ring = new T.Mesh(k.shapes.ring, new T.MeshBasicMaterial({ color: tint }))
    ring.rotation.x = -Math.PI / 2
    ring.position.set(cx, .036, cz)
    ring.scale.set(1.369, 1.369, 1)
    ring.visible = false
    station.add(ring)
    return { monitor, worker, ring, footprint: { x, z, chairX: x + cx, chairZ: z + cz },
      anchor: new T.Vector3(x + cx, 2.31, z + cz),
      body: new T.Vector3(x + cx, 1.213, z + cz),
      desk: monitor.panel.getWorldPosition(new T.Vector3()),
      stamp: '' }
  })
  return { root, seats }
}
