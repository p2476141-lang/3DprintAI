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

function boxColumn(cx: number, cy: number, z0: number, z1: number, size: number): number[] {
  const half = size / 2
  return [
    cx - half, cy - half, z0, cx + half, cy - half, z0, cx + half, cy + half, z0,
    cx - half, cy - half, z0, cx + half, cy + half, z0, cx - half, cy + half, z0,
    cx - half, cy - half, z1, cx + half, cy + half, z1, cx + half, cy - half, z1,
    cx - half, cy - half, z1, cx - half, cy + half, z1, cx + half, cy + half, z1,
    cx - half, cy - half, z0, cx + half, cy - half, z0, cx + half, cy - half, z1,
    cx - half, cy - half, z0, cx + half, cy - half, z1, cx - half, cy - half, z1,
    cx + half, cy - half, z0, cx + half, cy + half, z0, cx + half, cy + half, z1,
    cx + half, cy - half, z0, cx + half, cy + half, z1, cx + half, cy - half, z1,
    cx + half, cy + half, z0, cx - half, cy + half, z0, cx - half, cy + half, z1,
    cx + half, cy + half, z0, cx - half, cy + half, z1, cx + half, cy + half, z1,
    cx - half, cy + half, z0, cx - half, cy - half, z0, cx - half, cy - half, z1,
    cx - half, cy + half, z0, cx - half, cy - half, z1, cx - half, cy + half, z1
  ]
}

export interface GeneratedSupports {
  positions: Float32Array
  columns: number
  skipped: number
}

export function generateBreakawaySupports(model: Float32Array, options: { angleDeg?: number; gapMm?: number; gridMm?: number } = {}): GeneratedSupports {
  const angle = options.angleDeg ?? 50
  // Breakaway columns need a real air gap: PETG droops ~0.2-0.3 mm and fuses
  // to a 0.3 mm tip. 0.5 mm keeps the roof printable and still removable.
  const gap = Math.max(0.6, options.gapMm ?? 0.3)
  const grid = options.gridMm ?? 10
  const triangles = trianglesOf(model)
  const threshold = -Math.cos((angle * Math.PI) / 180)
  const candidates = new Map<string, { x: number; y: number; z: number }>()
  const inside = (px: number, py: number, triangle: Triangle): boolean => {
    const d1 = (px - triangle.bx) * (triangle.ay - triangle.by) - (triangle.ax - triangle.bx) * (py - triangle.by)
    const d2 = (px - triangle.cx) * (triangle.by - triangle.cy) - (triangle.bx - triangle.cx) * (py - triangle.cy)
    const d3 = (px - triangle.ax) * (triangle.cy - triangle.ay) - (triangle.cx - triangle.ax) * (py - triangle.ay)
    const hasNegative = d1 < 0 || d2 < 0 || d3 < 0
    const hasPositive = d1 > 0 || d2 > 0 || d3 > 0
    return !(hasNegative && hasPositive)
  }
  for (const triangle of triangles) {
    if (triangle.nz > threshold) continue
    const minX = Math.min(triangle.ax, triangle.bx, triangle.cx)
    const maxX = Math.max(triangle.ax, triangle.bx, triangle.cx)
    const minY = Math.min(triangle.ay, triangle.by, triangle.cy)
    const maxY = Math.max(triangle.ay, triangle.by, triangle.cy)
    for (let x = minX; x <= maxX; x += 2) {
      for (let y = minY; y <= maxY; y += 2) {
        if (!inside(x, y, triangle)) continue
        const z = Math.max(triangle.az, triangle.bz, triangle.cz)
        if (z < 3) continue
        const key = `${Math.round(x / grid)}:${Math.round(y / grid)}`
        const current = candidates.get(key)
        if (!current || z < current.z) candidates.set(key, { x, y, z })
      }
    }
  }

  const supports: number[] = []
  let columns = 0
  let skipped = 0
  const clear = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, radius: number, topZ: number): boolean => {
    const steps = Math.max(6, Math.ceil(Math.hypot(bx - ax, by - ay, bz - az) / 1.5))
    for (let step = 1; step <= steps; step += 1) {
      const t = step / steps
      const x = ax + (bx - ax) * t
      const y = ay + (by - ay) * t
      const z = az + (bz - az) * t
      const hit = triangles.some((triangle) => {
        const minX = Math.min(triangle.ax, triangle.bx, triangle.cx)
        const maxX = Math.max(triangle.ax, triangle.bx, triangle.cx)
        const minY = Math.min(triangle.ay, triangle.by, triangle.cy)
        const maxY = Math.max(triangle.ay, triangle.by, triangle.cy)
        const minZ = Math.min(triangle.az, triangle.bz, triangle.cz)
        const maxZ = Math.max(triangle.az, triangle.bz, triangle.cz)
        if (maxX < x - radius || minX > x + radius || maxY < y - radius || minY > y + radius) return false
        if (maxZ < 0.2 || minZ > z + 0.4) return false
        if (maxZ <= az + 0.05) return false
        if (minZ > topZ - 0.6) return false
        return true
      })
      if (hit) return false
    }
    return true
  }

  const surfaceZ = (x: number, y: number, topZ: number): number => {
    let highest = 0
    for (const triangle of triangles) {
      const minX = Math.min(triangle.ax, triangle.bx, triangle.cx)
      const maxX = Math.max(triangle.ax, triangle.bx, triangle.cx)
      const minY = Math.min(triangle.ay, triangle.by, triangle.cy)
      const maxY = Math.max(triangle.ay, triangle.by, triangle.cy)
      if (x < minX || x > maxX || y < minY || y > maxY) continue
      const maxZ = Math.max(triangle.az, triangle.bz, triangle.cz)
      if (maxZ < topZ - 0.6 && maxZ > highest) highest = maxZ
    }
    return highest
  }

  for (const point of candidates.values()) {
    const top = point.z - gap
    if (top < 2) { skipped += 1; continue }
    const maxOffset = Math.max(4, Math.min(22, top * 0.7))
    const roots: Array<{ x: number; y: number }> = [{ x: point.x, y: point.y }]
    for (const radius of [6, 10, 14, 18]) {
      if (radius > maxOffset) continue
      for (let index = 0; index < 8; index += 1) {
        const angle = (Math.PI * 2 * index) / 8
        roots.push({ x: point.x + Math.cos(angle) * radius, y: point.y + Math.sin(angle) * radius })
      }
    }
    let root: { x: number; y: number; z: number } | null = null
    for (const candidate of roots) {
      const z = surfaceZ(candidate.x, candidate.y, top)
      if (z > top - 2) continue
      if (!clear(candidate.x, candidate.y, z, point.x, point.y, top, 2.2, top)) continue
      root = { ...candidate, z }
      break
    }
    if (!root) { skipped += 1; continue }
    const flangeTop = Math.min(root.z + 0.8, top - 3.2)
    const baseNeckTop = Math.min(flangeTop + 0.6, top - 2.6)
    const capBottom = top - 1.0
    const neckBottom = capBottom - 0.8
    if (baseNeckTop >= neckBottom - 0.2) { skipped += 1; continue }
    // A column alone only touches the roof at a point, so the overhang sags
    // between columns. The wide cap forms a continuous breakaway interface;
    // the neck below it is the intentional snap point.
    supports.push(...boxColumn(root.x, root.y, root.z, flangeTop, 4))
    supports.push(...boxColumn(root.x, root.y, flangeTop, baseNeckTop, 2.2))
    supports.push(...boxColumn(root.x, root.y, baseNeckTop, neckBottom, 2.8))
    supports.push(...boxColumn(root.x, root.y, neckBottom, capBottom, 0.9))
    supports.push(...boxColumn(root.x, root.y, capBottom, top, 10))
    columns += 1
  }
  return { positions: new Float32Array(supports), columns, skipped }
}
