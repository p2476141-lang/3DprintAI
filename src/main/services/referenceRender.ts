import { PNG } from 'pngjs'

export interface ReferenceView {
  name: 'front' | 'side' | 'top'
  mimeType: 'image/png'
  data: Buffer
}

interface Vec3 { x: number; y: number; z: number }

type Projection = (p: Vec3) => { u: number; v: number; depth: number }

const VIEWS: Array<{
  name: ReferenceView['name']
  project: Projection
  light: Vec3
  caption: string
}> = [
  {
    name: 'front',
    project: (p) => ({ u: p.x, v: p.z, depth: p.y }),
    light: normalize({ x: 0.25, y: -0.85, z: 0.45 }),
    caption: 'front'
  },
  {
    name: 'side',
    project: (p) => ({ u: p.y, v: p.z, depth: p.x }),
    light: normalize({ x: -0.8, y: 0.15, z: 0.55 }),
    caption: 'side'
  },
  {
    name: 'top',
    project: (p) => ({ u: p.x, v: p.y, depth: p.z }),
    light: normalize({ x: 0.15, y: 0.25, z: 0.95 }),
    caption: 'top'
  }
]

/** Render clean orthographic reference views for visual comparison with a photo. */
export function renderReferenceViews(positions: Float32Array, size = 420): ReferenceView[] {
  const count = Math.floor(positions.length / 9)
  if (count === 0) return []
  return VIEWS.map((view) => renderView(positions, count, size, view.name, view.project, view.light))
}

function renderView(positions: Float32Array, count: number, size: number, name: ReferenceView['name'], project: Projection, light: Vec3): ReferenceView {
  const projected: Array<Array<{ u: number; v: number; depth: number }>> = []
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity
  for (let t = 0; t < count; t++) {
    const i = t * 9
    const triangle = [
      project({ x: positions[i], y: positions[i + 1], z: positions[i + 2] }),
      project({ x: positions[i + 3], y: positions[i + 4], z: positions[i + 5] }),
      project({ x: positions[i + 6], y: positions[i + 7], z: positions[i + 8] })
    ]
    for (const p of triangle) {
      minU = Math.min(minU, p.u); maxU = Math.max(maxU, p.u)
      minV = Math.min(minV, p.v); maxV = Math.max(maxV, p.v)
    }
    projected.push(triangle)
  }
  const spanU = Math.max(1, maxU - minU)
  const spanV = Math.max(1, maxV - minV)
  const padding = 0.09
  const scale = (size * (1 - padding * 2)) / Math.max(spanU, spanV)
  const offsetU = (size - spanU * scale) / 2
  const offsetV = (size - spanV * scale) / 2
  const png = new PNG({ width: size, height: size })
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4
      png.data[idx] = 246
      png.data[idx + 1] = 250
      png.data[idx + 2] = 255
      png.data[idx + 3] = 255
    }
  }
  const zbuf = new Float32Array(size * size).fill(-Infinity)
  const lightX = light.x, lightY = light.y, lightZ = light.z
  for (let t = 0; t < projected.length; t++) {
    const i = t * 9
    const ax = positions[i], ay = positions[i + 1], az = positions[i + 2]
    const bx = positions[i + 3], by = positions[i + 4], bz = positions[i + 5]
    const cx = positions[i + 6], cy = positions[i + 7], cz = positions[i + 8]
    const ux = bx - ax, uy = by - ay, uz = bz - az
    const vx = cx - ax, vy = cy - ay, vz = cz - az
    let nx = uy * vz - uz * vy
    let ny = uz * vx - ux * vz
    let nz = ux * vy - uy * vx
    const len = Math.hypot(nx, ny, nz)
    if (len < 1e-8) continue
    nx /= len; ny /= len; nz /= len
    const lambert = Math.max(0, nx * lightX + ny * lightY + nz * lightZ)
    const shade = 0.42 + 0.58 * lambert
    const r = Math.round(46 + (120 - 46) * shade)
    const g = Math.round(118 + (185 - 118) * shade)
    const b = Math.round(226 + (255 - 226) * shade)
    const tri = projected[t]
    const x0 = (tri[0].u - minU) * scale + offsetU
    const y0 = (tri[0].v - minV) * scale + offsetV
    const x1 = (tri[1].u - minU) * scale + offsetU
    const y1 = (tri[1].v - minV) * scale + offsetV
    const x2 = (tri[2].u - minU) * scale + offsetU
    const y2 = (tri[2].v - minV) * scale + offsetV
    const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)))
    const maxX = Math.min(size - 1, Math.ceil(Math.max(x0, x1, x2)))
    const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)))
    const maxY = Math.min(size - 1, Math.ceil(Math.max(y0, y1, y2)))
    const area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0)
    if (Math.abs(area) < 0.0001) continue
    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const w0 = ((x1 - px) * (y2 - py) - (y1 - py) * (x2 - px)) / area
        const w1 = ((x2 - px) * (y0 - py) - (y2 - py) * (x0 - px)) / area
        const w2 = 1 - w0 - w1
        if (w0 < -0.0001 || w1 < -0.0001 || w2 < -0.0001) continue
        const depth = w0 * tri[0].depth + w1 * tri[1].depth + w2 * tri[2].depth
        const index = py * size + px
        if (depth <= zbuf[index]) continue
        zbuf[index] = depth
        const out = index * 4
        png.data[out] = r
        png.data[out + 1] = g
        png.data[out + 2] = b
        png.data[out + 3] = 255
      }
    }
  }
  return { name, mimeType: 'image/png', data: PNG.sync.write(png) }
}

function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z) || 1
  return { x: v.x / len, y: v.y / len, z: v.z / len }
}
