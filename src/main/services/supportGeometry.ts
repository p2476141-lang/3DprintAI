/**
 * Experimental breakaway supports: vertical columns under large overhang
 * faces, merged into the model mesh. They are printed as part of the model
 * (slicer supports must be off), so there is no fused support interface.
 */

interface Triangle {
  ax: number; ay: number; az: number
  bx: number; by: number; bz: number
  cx: number; cy: number; cz: number
  nx: number; ny: number; nz: number
}

function trianglesOf(positions: Float32Array): Triangle[] {
  const triangles: Triangle[] = []
  for (let i = 0; i + 8 < positions.length; i += 9) {
    const ax = positions[i], ay = positions[i + 1], az = positions[i + 2]
    const bx = positions[i + 3], by = positions[i + 4], bz = positions[i + 5]
    const cx = positions[i + 6], cy = positions[i + 7], cz = positions[i + 8]
    const ux = bx - ax, uy = by - ay, uz = bz - az
    const vx = cx - ax, vy = cy - ay, vz = cz - az
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    const length = Math.hypot(nx, ny, nz) || 1
    triangles.push({ ax, ay, az, bx, by, bz, cx, cy, cz, nx: nx / length, ny: ny / length, nz: nz / length })
  }
  return triangles
}

function cylinder(cx: number, cy: number, z0: number, z1: number, radius: number, segments = 12, topRadius = radius): number[] {
  const out: number[] = []
  const ring = (z: number, r: number): Array<[number, number]> => Array.from({ length: segments }, (_value, index) => {
    const angle = (Math.PI * 2 * index) / segments
    return [cx + Math.cos(angle) * r, cy + Math.sin(angle) * r] as [number, number]
  })
  const bottom = ring(z0, radius)
  const top = ring(z1, topRadius)
  for (let i = 0; i < segments; i += 1) {
    const next = (i + 1) % segments
    out.push(
      bottom[i][0], bottom[i][1], z0, top[i][0], top[i][1], z1, top[next][0], top[next][1], z1,
      bottom[i][0], bottom[i][1], z0, top[next][0], top[next][1], z1, bottom[next][0], bottom[next][1], z0,
      cx, cy, z1, top[i][0], top[i][1], z1, top[next][0], top[next][1], z1,
      cx, cy, z0, bottom[next][0], bottom[next][1], z0, bottom[i][0], bottom[i][1], z0
    )
  }
  return out
}

export interface GeneratedSupports {
  positions: Float32Array
  columns: number
  skipped: number
}

export function generateBreakawaySupports(model: Float32Array, options: { angleDeg?: number; gapMm?: number; gridMm?: number } = {}): GeneratedSupports {
  const angle = options.angleDeg ?? 50
  const gap = options.gapMm ?? 0.3
  const grid = options.gridMm ?? 6
  const triangles = trianglesOf(model)
  const threshold = -Math.cos((angle * Math.PI) / 180)
  const candidates = new Map<string, { x: number; y: number; z: number }>()
  for (const triangle of triangles) {
    if (triangle.nz > threshold) continue
    const x = (triangle.ax + triangle.bx + triangle.cx) / 3
    const y = (triangle.ay + triangle.by + triangle.cy) / 3
    const z = (triangle.az + triangle.bz + triangle.cz) / 3
    if (z < 3) continue
    const key = `${Math.round(x / grid)}:${Math.round(y / grid)}`
    const current = candidates.get(key)
    if (!current || z < current.z) candidates.set(key, { x, y, z })
  }

  const supports: number[] = []
  let columns = 0
  let skipped = 0
  for (const point of candidates.values()) {
    const radius = 1.5
    const top = point.z - gap
    if (top < 2) { skipped += 1; continue }
    // Do not run a column through the model: any triangle crossing the
    // cylinder volume (except the overhang face itself) rejects this point.
    const collision = triangles.some((triangle) => {
      const minX = Math.min(triangle.ax, triangle.bx, triangle.cx)
      const maxX = Math.max(triangle.ax, triangle.bx, triangle.cx)
      const minY = Math.min(triangle.ay, triangle.by, triangle.cy)
      const maxY = Math.max(triangle.ay, triangle.by, triangle.cy)
      const minZ = Math.min(triangle.az, triangle.bz, triangle.cz)
      const maxZ = Math.max(triangle.az, triangle.bz, triangle.cz)
      if (maxX < point.x - radius || minX > point.x + radius || maxY < point.y - radius || minY > point.y + radius) return false
      if (maxZ < 0.2 || minZ > top - 0.5) return false
      return true
    })
    if (collision) { skipped += 1; continue }
    supports.push(...cylinder(point.x, point.y, 0, top, radius, 12, 0.55))
    columns += 1
  }
  return { positions: new Float32Array(supports), columns, skipped }
}
