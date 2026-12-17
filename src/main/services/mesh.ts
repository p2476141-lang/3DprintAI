import { createHash } from 'node:crypto'
import type { MeshAnalysis, MeshIssue, Vec3 } from '../../shared/types'

const EPS = 1e-7
const WELD_SCALE = 10000
const TWO32 = 4294967296

export interface IndexedMesh {
  positions: Float32Array
  indices: Uint32Array
  triangleCount: number
  vertexCount: number
}

export interface TransformOptions {
  scale?: Vec3
  rotateX?: number
  rotateY?: number
  rotateZ?: number
  translate?: Vec3
  aroundCenter?: boolean
  dropToBed?: boolean
  centerXY?: boolean
  centerXYTarget?: { x: number; y: number }
}

export interface RepairOptions {
  fillHoles?: boolean
  maxHoleEdges?: number
}

export interface RepairResult {
  positions: Float32Array
  report: {
    weldedVertices: number
    removedDegenerate: number
    removedDuplicateTriangles: number
    flippedWinding: boolean
    filledHoles: number
    filledEdges: number
    skippedHoles: number
  }
}

export function sha256Buffer(data: Uint8Array | Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

export function triangleCountFromPositions(positions: Float32Array): number {
  return Math.floor(positions.length / 9)
}

export function parseSTL(buffer: Buffer): Float32Array {
  if (buffer.length >= 84) {
    const declared = buffer.readUInt32LE(80)
    const expected = 84 + declared * 50
    if (declared > 0 && Math.abs(buffer.length - expected) <= 16) {
      const out = new Float32Array(declared * 9)
      let offset = 84
      for (let i = 0; i < declared; i++) {
        offset += 12 // normal
        for (let v = 0; v < 9; v++) {
          out[i * 9 + v] = buffer.readFloatLE(offset)
          offset += 4
        }
        offset += 2 // attribute byte count
      }
      if (out.length > 0) return out
    }
  }

  const text = buffer.toString('utf8')
  if (!/facet\s+normal/i.test(text)) {
    throw new Error('Файл не является корректным STL (ни бинарным, ни ASCII).')
  }
  const values: number[] = []
  const vertexRe = /vertex\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)/g
  let match: RegExpExecArray | null
  while ((match = vertexRe.exec(text))) {
    values.push(Number(match[1]), Number(match[2]), Number(match[3]))
  }
  if (values.length === 0 || values.length % 9 !== 0) {
    throw new Error('В ASCII STL не найдено корректных треугольников.')
  }
  return new Float32Array(values)
}

export function buildIndexedMesh(positions: Float32Array): IndexedMesh {
  const triangleCount = triangleCountFromPositions(positions)
  if (triangleCount === 0) {
    return { positions, indices: new Uint32Array(), triangleCount: 0, vertexCount: 0 }
  }
  const map = new Map<string, number>()
  const vertices: number[] = []
  const indices = new Uint32Array(triangleCount * 3)
  let unique = 0
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]
    const y = positions[i + 1]
    const z = positions[i + 2]
    const key = `${Math.round(x * WELD_SCALE)},${Math.round(y * WELD_SCALE)},${Math.round(z * WELD_SCALE)}`
    let index = map.get(key)
    if (index === undefined) {
      index = unique++
      map.set(key, index)
      vertices.push(x, y, z)
    }
    indices[i / 3] = index
  }
  return {
    positions: new Float32Array(vertices),
    indices,
    triangleCount,
    vertexCount: unique
  }
}

export function boundsOfPositions(positions: Float32Array): { min: Vec3; max: Vec3; size: Vec3 } {
  if (positions.length < 3) {
    return { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 }, size: { x: 0, y: 0, z: 0 } }
  }
  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2]
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
  }
  return {
    min: { x: minX, y: minY, z: minZ },
    max: { x: maxX, y: maxY, z: maxZ },
    size: { x: maxX - minX, y: maxY - minY, z: maxZ - minZ }
  }
}

export function analyzeMesh(positions: Float32Array, overhangAngle = 45): MeshAnalysis {
  const indexed = buildIndexedMesh(positions)
  const { indices, positions: verts, triangleCount, vertexCount } = indexed
  if (triangleCount === 0) {
    return {
      analyzedAt: new Date().toISOString(),
      triangleCount: 0,
      vertexCount: 0,
      dimensions: { x: 0, y: 0, z: 0 },
      volumeMm3: 0,
      surfaceAreaMm2: 0,
      watertight: false,
      boundaryEdges: 0,
      nonManifoldEdges: 0,
      degenerateTriangles: 0,
      shells: 0,
      overhangPercent: 0,
      overhangAreaMm2: 0,
      footprintMm2: 0,
      printabilityScore: 0,
      issues: [{ code: 'empty_mesh', severity: 'error', title: 'Пустая модель', description: 'В файле нет треугольников.', repairable: false }],
      limitations: []
    }
  }

  const edgeCounts = new Map<number, { count: number; direction: number; a: number; b: number }>()
  const edgeFirstTriangle = new Map<number, number>()
  const parent = new Int32Array(triangleCount)
  for (let i = 0; i < triangleCount; i++) parent[i] = i

  const find = (x: number): number => {
    let r = x
    while (parent[r] !== r) r = parent[r]
    while (parent[x] !== x) {
      const p = parent[x]
      parent[x] = r
      x = p
    }
    return r
  }
  const union = (a: number, b: number): void => {
    const ra = find(a), rb = find(b)
    if (ra !== rb) parent[rb] = ra
  }

  let invalidTriangles = 0
  let degenerateTriangles = 0
  let surfaceArea = 0
  let footprintArea = 0
  let overhangArea = 0
  let volume6 = 0
  const bbox = boundsOfPositions(positions)
  const cosLimit = Math.cos((overhangAngle * Math.PI) / 180)
  const bottomZ = bbox.min.z + 0.25
  const active = new Uint8Array(triangleCount)

  for (let t = 0; t < triangleCount; t++) {
    const ia = indices[t * 3], ib = indices[t * 3 + 1], ic = indices[t * 3 + 2]
    if (ia === ib || ib === ic || ia === ic) {
      degenerateTriangles++
      continue
    }
    const ax = verts[ia * 3], ay = verts[ia * 3 + 1], az = verts[ia * 3 + 2]
    const bx = verts[ib * 3], by = verts[ib * 3 + 1], bz = verts[ib * 3 + 2]
    const cx = verts[ic * 3], cy = verts[ic * 3 + 1], cz = verts[ic * 3 + 2]
    const ux = bx - ax, uy = by - ay, uz = bz - az
    const vx = cx - ax, vy = cy - ay, vz = cz - az
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    const twiceArea = Math.sqrt(nx * nx + ny * ny + nz * nz)
    if (twiceArea < EPS) {
      degenerateTriangles++
      continue
    }
    const area = twiceArea / 2
    active[t] = 1
    surfaceArea += area
    const normalZ = nz / twiceArea
    const maxZ = Math.max(az, bz, cz)
    if (normalZ < -cosLimit && maxZ > bottomZ) overhangArea += area
    footprintArea += area * Math.abs(normalZ)
    volume6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)

    const triEdges: Array<[number, number]> = [[ia, ib], [ib, ic], [ic, ia]]
    for (const [a, b] of triEdges) {
      const lo = Math.min(a, b), hi = Math.max(a, b)
      const key = lo * TWO32 + hi
      const record = edgeCounts.get(key)
      if (record) {
        record.count++
        record.direction += a < b ? 1 : -1
      } else {
        edgeCounts.set(key, { count: 1, direction: a < b ? 1 : -1, a: lo, b: hi })
      }
      const first = edgeFirstTriangle.get(key)
      if (first === undefined) edgeFirstTriangle.set(key, t)
      else union(first, t)
    }
  }

  let boundaryEdges = 0
  let nonManifoldEdges = 0
  let inconsistentEdges = 0
  for (const edge of edgeCounts.values()) {
    if (edge.count === 1) boundaryEdges++
    else if (edge.count > 2) nonManifoldEdges++
    else if (edge.count === 2 && edge.direction !== 0) inconsistentEdges++
  }

  const roots = new Set<number>()
  for (let i = 0; i < triangleCount; i++) if (active[i]) roots.add(find(i))
  const shells = roots.size
  const volume = Math.abs(volume6 / 6)
  const inverted = volume6 < 0
  const watertight = boundaryEdges === 0 && nonManifoldEdges === 0 && inconsistentEdges === 0 && degenerateTriangles === 0

  const overhangPercent = surfaceArea > 0 ? (overhangArea / surfaceArea) * 100 : 0
  const dimensions = bbox.size
  const issues: MeshIssue[] = []
  if (nonManifoldEdges > 0) {
    issues.push({
      code: 'non_manifold_edges', severity: 'error', title: 'Неманифолдные рёбра',
      description: `Найдено ${nonManifoldEdges} рёбер, к которым примыкает больше двух треугольников.`,
      repairable: true
    })
  }
  if (boundaryEdges > 0) {
    issues.push({
      code: 'open_boundary', severity: 'error', title: 'Незакрытая поверхность',
      description: `Найдено ${boundaryEdges} граничных рёбер. Модель не герметична.`,
      repairable: true
    })
  }
  if (inconsistentEdges > 0) {
    issues.push({
      code: 'negative_volume', severity: 'error', title: 'Нарушена ориентация граней',
      description: `У ${inconsistentEdges} рёбер треугольники ориентированы в разные стороны.`,
      repairable: true
    })
  }
  if (degenerateTriangles > 0) {
    issues.push({
      code: 'degenerate_triangles', severity: 'warning', title: 'Вырожденные треугольники',
      description: `${degenerateTriangles} треугольников имеют нулевую площадь и могут мешать слайсингу.`,
      repairable: true
    })
  }
  if (shells > 1) {
    issues.push({
      code: 'multiple_shells', severity: 'info', title: 'Несколько оболочек',
      description: `Модель состоит из ${shells} несвязанных оболочек. Проверьте, так ли задумано.`,
      repairable: false
    })
  }
  if (overhangPercent > 12) {
    issues.push({
      code: 'overhang', severity: overhangPercent > 25 ? 'warning' : 'info', title: 'Нависания',
      description: `Площадь нависаний — ${overhangPercent.toFixed(1)}% поверхности. Возможно, понадобятся поддержки.`,
      repairable: false
    })
  }

  let score = 100
  if (nonManifoldEdges > 0) score -= 35
  if (boundaryEdges > 0) {
    // A few open edges in a large mesh are far less critical than a mostly open
    // surface, so scale the penalty by the share of boundary edges.
    const ratio = boundaryEdges / Math.max(1, triangleCount)
    score -= Math.min(25, 5 + Math.round(20 * Math.min(1, ratio * 1000)))
  }
  if (inconsistentEdges > 0 || inverted) score -= 15
  if (degenerateTriangles > 0) score -= 5
  if (shells > 1) score -= 3
  if (overhangPercent > 12) score -= 8
  if (overhangPercent > 25) score -= 10
  score = Math.max(0, Math.min(100, Math.round(score)))

  return {
    analyzedAt: new Date().toISOString(),
    triangleCount,
    vertexCount,
    dimensions: { x: round3(dimensions.x), y: round3(dimensions.y), z: round3(dimensions.z) },
    volumeMm3: round3(volume),
    surfaceAreaMm2: round3(surfaceArea),
    watertight,
    boundaryEdges,
    nonManifoldEdges,
    degenerateTriangles,
    shells,
    overhangPercent: round3(overhangPercent),
    overhangAreaMm2: round3(overhangArea),
    footprintMm2: round3(footprintArea),
    printabilityScore: score,
    issues,
    limitations: [
      'Толщина стенок и прочность не измеряются по треугольной сетке.',
      'Анализ геометрии не заменяет проверку G-code и пробную печать.'
    ]
  }
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000
}

export function cleanMesh(positions: Float32Array): { positions: Float32Array; weldedVertices: number; removedDegenerate: number; removedDuplicates: number } {
  const indexed = buildIndexedMesh(positions)
  const { indices, positions: verts } = indexed
  const triangles: number[] = []
  const seen = new Set<string>()
  let removedDegenerate = 0
  let removedDuplicates = 0
  for (let t = 0; t < indexed.triangleCount; t++) {
    const ia = indices[t * 3], ib = indices[t * 3 + 1], ic = indices[t * 3 + 2]
    if (ia === ib || ib === ic || ia === ic) {
      removedDegenerate++
      continue
    }
    const ax = verts[ia * 3], ay = verts[ia * 3 + 1], az = verts[ia * 3 + 2]
    const bx = verts[ib * 3], by = verts[ib * 3 + 1], bz = verts[ib * 3 + 2]
    const cx = verts[ic * 3], cy = verts[ic * 3 + 1], cz = verts[ic * 3 + 2]
    const ux = bx - ax, uy = by - ay, uz = bz - az
    const vx = cx - ax, vy = cy - ay, vz = cz - az
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    if (Math.hypot(nx, ny, nz) < 1e-9) {
      removedDegenerate++
      continue
    }
    const sorted = [ia, ib, ic].sort((a, b) => a - b).join(',')
    if (seen.has(sorted)) {
      removedDuplicates++
      continue
    }
    seen.add(sorted)
    triangles.push(ia, ib, ic)
  }
  const out = new Float32Array(triangles.length * 3)
  for (let i = 0; i < triangles.length; i++) {
    const v = triangles[i]
    out[i * 3] = verts[v * 3]
    out[i * 3 + 1] = verts[v * 3 + 1]
    out[i * 3 + 2] = verts[v * 3 + 2]
  }
  return {
    positions: out,
    weldedVertices: Math.max(0, triangleCountFromPositions(positions) * 3 - indexed.vertexCount),
    removedDegenerate,
    removedDuplicates
  }
}

export function repairMesh(positions: Float32Array, options: RepairOptions = {}): RepairResult {
  const clean = cleanMesh(positions)
  let work: Float32Array = new Float32Array(clean.positions)
  let flippedWinding = false
  const analysis = analyzeMesh(work)
  if (analysis.volumeMm3 > 0) {
    // Signed volume is not returned; test the raw soup for negative winding.
    const signed = signedVolume(work)
    if (signed < 0) {
      flipWinding(work)
      flippedWinding = true
    }
  }
  let filledHoles = 0
  let filledEdges = 0
  let skippedHoles = 0
  if (options.fillHoles !== false) {
    const result = fillBoundaryHoles(work, options.maxHoleEdges ?? 120)
    if (result.positions.length > work.length) {
      work = result.positions
      filledHoles = result.filledHoles
      filledEdges = result.filledEdges
      skippedHoles = result.skippedHoles
    } else {
      skippedHoles = result.skippedHoles
    }
  }
  return {
    positions: work,
    report: {
      weldedVertices: clean.weldedVertices,
      removedDegenerate: clean.removedDegenerate,
      removedDuplicateTriangles: clean.removedDuplicates,
      flippedWinding,
      filledHoles,
      filledEdges,
      skippedHoles
    }
  }
}

function signedVolume(positions: Float32Array): number {
  let sum = 0
  for (let i = 0; i < positions.length; i += 9) {
    const ax = positions[i], ay = positions[i + 1], az = positions[i + 2]
    const bx = positions[i + 3], by = positions[i + 4], bz = positions[i + 5]
    const cx = positions[i + 6], cy = positions[i + 7], cz = positions[i + 8]
    sum += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)
  }
  return sum / 6
}

function flipWinding(positions: Float32Array): void {
  for (let i = 0; i < positions.length; i += 9) {
    for (let k = 0; k < 3; k++) {
      const tmp = positions[i + 3 + k]
      positions[i + 3 + k] = positions[i + 6 + k]
      positions[i + 6 + k] = tmp
    }
  }
}

interface BoundaryResult {
  positions: Float32Array
  filledHoles: number
  filledEdges: number
  skippedHoles: number
}

function fillBoundaryHoles(positions: Float32Array, maxHoleEdges: number): BoundaryResult {
  const indexed = buildIndexedMesh(positions)
  const { indices, positions: verts, triangleCount } = indexed
  const edges = new Map<number, { count: number; from: number; to: number }>()
  for (let t = 0; t < triangleCount; t++) {
    const tri = [indices[t * 3], indices[t * 3 + 1], indices[t * 3 + 2]]
    for (let k = 0; k < 3; k++) {
      const a = tri[k], b = tri[(k + 1) % 3]
      if (a === b) continue
      const key = Math.min(a, b) * TWO32 + Math.max(a, b)
      const existing = edges.get(key)
      if (existing) existing.count++
      else edges.set(key, { count: 1, from: a, to: b })
    }
  }
  const boundary = [...edges.values()].filter((e) => e.count === 1)
  if (boundary.length === 0 || boundary.length > maxHoleEdges * 4) {
    return { positions, filledHoles: 0, filledEdges: 0, skippedHoles: boundary.length ? 1 : 0 }
  }

  const outgoing = new Map<number, Array<{ from: number; to: number }>>()
  const undirected = new Map<number, number[]>()
  for (const e of boundary) {
    if (!outgoing.has(e.from)) outgoing.set(e.from, [])
    outgoing.get(e.from)!.push(e)
    if (!undirected.has(e.from)) undirected.set(e.from, [])
    if (!undirected.has(e.to)) undirected.set(e.to, [])
    undirected.get(e.from)!.push(e.to)
    undirected.get(e.to)!.push(e.from)
  }

  const used = new Set<number>()
  const edgeKey = (a: number, b: number): number => Math.min(a, b) * TWO32 + Math.max(a, b)
  const loops: number[][] = []
  let skipped = 0
  for (const e of boundary) {
    if (used.has(edgeKey(e.from, e.to))) continue
    const loop: number[] = [e.from]
    let current = e.from
    let prev = -1
    let guard = 0
    while (guard++ < maxHoleEdges + 2) {
      const candidates = undirected.get(current)?.filter((n) => n !== prev && !used.has(edgeKey(current, n))) ?? []
      if (candidates.length === 0) break
      if (candidates.length > 1) {
        // A vertex shared by multiple holes cannot be resolved unambiguously here.
        break
      }
      const next = candidates[0]
      used.add(edgeKey(current, next))
      loop.push(next)
      prev = current
      current = next
      if (current === loop[0]) break
    }
    if (loop.length >= 4 && loop[0] === loop[loop.length - 1]) {
      loop.pop()
      if (loop.length >= 3) loops.push(loop)
      else skipped++
    } else {
      skipped++
    }
  }

  const added: number[] = []
  let filledEdges = 0
  for (const loop of loops) {
    const patch = triangulateLoop2D(loop, verts)
    if (!patch || patch.length === 0) {
      skipped++
      continue
    }
    // The hole boundary is traversed along open edges; the patch must use the
    // opposite direction. Use the surrounding face normal to validate winding.
    const adjacentNormal = adjacentNormalForLoop(loop, indices, verts)
    let patchNormal = { x: 0, y: 0, z: 0 }
    for (let i = 0; i < patch.length; i += 3) {
      const a = patch[i], b = patch[i + 1], c = patch[i + 2]
      const ax = verts[a * 3], ay = verts[a * 3 + 1], az = verts[a * 3 + 2]
      const bx = verts[b * 3], by = verts[b * 3 + 1], bz = verts[b * 3 + 2]
      const cx = verts[c * 3], cy = verts[c * 3 + 1], cz = verts[c * 3 + 2]
      patchNormal.x += (by - ay) * (cz - az) - (bz - az) * (cy - ay)
      patchNormal.y += (bz - az) * (cx - ax) - (bx - ax) * (cz - az)
      patchNormal.z += (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
    }
    const dot = patchNormal.x * adjacentNormal.x + patchNormal.y * adjacentNormal.y + patchNormal.z * adjacentNormal.z
    for (let i = 0; i < patch.length; i += 3) {
      if (dot < 0) {
        const tmp = patch[i + 1]
        patch[i + 1] = patch[i + 2]
        patch[i + 2] = tmp
      }
      added.push(patch[i], patch[i + 1], patch[i + 2])
    }
    filledEdges += loop.length
  }
  if (added.length === 0) return { positions, filledHoles: 0, filledEdges: 0, skippedHoles: skipped }
  const out = new Float32Array(positions.length + added.length * 3)
  out.set(positions, 0)
  for (let i = 0; i < added.length; i++) {
    const v = added[i]
    out[positions.length + i * 3] = verts[v * 3]
    out[positions.length + i * 3 + 1] = verts[v * 3 + 1]
    out[positions.length + i * 3 + 2] = verts[v * 3 + 2]
  }
  const holes = Math.round(filledEdges > 0 ? loops.filter((_, i) => i < loops.length).length : 0)
  return { positions: out, filledHoles: Math.max(1, Math.min(loops.length, holes)), filledEdges, skippedHoles: skipped }
}

function adjacentNormalForLoop(loop: number[], indices: Uint32Array, verts: Float32Array): Vec3 {
  const loopSet = new Set(loop)
  let nx = 0, ny = 0, nz = 0, count = 0
  for (let t = 0; t < indices.length / 3; t++) {
    const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2]
    if (!(loopSet.has(a) || loopSet.has(b) || loopSet.has(c))) continue
    const ax = verts[a * 3], ay = verts[a * 3 + 1], az = verts[a * 3 + 2]
    const bx = verts[b * 3], by = verts[b * 3 + 1], bz = verts[b * 3 + 2]
    const cx = verts[c * 3], cy = verts[c * 3 + 1], cz = verts[c * 3 + 2]
    const ux = bx - ax, uy = by - ay, uz = bz - az
    const vx = cx - ax, vy = cy - ay, vz = cz - az
    nx += uy * vz - uz * vy
    ny += uz * vx - ux * vz
    nz += ux * vy - uy * vx
    count++
  }
  if (count === 0) return { x: 0, y: 0, z: 1 }
  const len = Math.hypot(nx, ny, nz) || 1
  return { x: nx / len, y: ny / len, z: nz / len }
}

function triangulateLoop2D(loop: number[], verts: Float32Array): number[] | null {
  if (loop.length > 200) return null
  let nx = 0, ny = 0, nz = 0
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i], b = loop[(i + 1) % loop.length]
    const ax = verts[a * 3], ay = verts[a * 3 + 1], az = verts[a * 3 + 2]
    const bx = verts[b * 3], by = verts[b * 3 + 1], bz = verts[b * 3 + 2]
    nx += (ay - by) * (az + bz)
    ny += (az - bz) * (ax + bx)
    nz += (ax - bx) * (ay + by)
  }
  const axis = Math.abs(nx) > Math.abs(ny) ? (Math.abs(nx) > Math.abs(nz) ? 0 : 2) : (Math.abs(ny) > Math.abs(nz) ? 1 : 2)
  const project = (v: number): [number, number] => {
    if (axis === 0) return [verts[v * 3 + 1], verts[v * 3 + 2]]
    if (axis === 1) return [verts[v * 3], verts[v * 3 + 2]]
    return [verts[v * 3], verts[v * 3 + 1]]
  }
  const points = loop.map(project)
  let area = 0
  for (let i = 0; i < points.length; i++) {
    const [x1, y1] = points[i]
    const [x2, y2] = points[(i + 1) % points.length]
    area += x1 * y2 - x2 * y1
  }
  const ccw = area > 0
  const remaining = loop.map((_, i) => i)
  const triangles: number[] = []
  let guard = 0
  while (remaining.length > 3 && guard++ < 10000) {
    let earFound = false
    for (let i = 0; i < remaining.length; i++) {
      const prev = remaining[(i - 1 + remaining.length) % remaining.length]
      const cur = remaining[i]
      const next = remaining[(i + 1) % remaining.length]
      const [ax, ay] = points[prev], [bx, by] = points[cur], [cx, cy] = points[next]
      const cross = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
      if ((ccw && cross <= 0) || (!ccw && cross >= 0)) continue
      let contains = false
      for (const j of remaining) {
        if (j === prev || j === cur || j === next) continue
        const [px, py] = points[j]
        if (pointInTriangle(px, py, ax, ay, bx, by, cx, cy)) { contains = true; break }
      }
      if (contains) continue
      triangles.push(loop[prev], loop[cur], loop[next])
      remaining.splice(i, 1)
      earFound = true
      break
    }
    if (!earFound) return null
  }
  if (remaining.length === 3) triangles.push(loop[remaining[0]], loop[remaining[1]], loop[remaining[2]])
  return triangles
}

function pointInTriangle(px: number, py: number, ax: number, ay: number, bx: number, by: number, cx: number, cy: number): boolean {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by)
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy)
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay)
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0
  return !(hasNeg && hasPos)
}

export function transformMesh(positions: Float32Array, options: TransformOptions): Float32Array {
  let work = new Float32Array(positions)
  const bbox = boundsOfPositions(work)
  const center = options.aroundCenter === false
    ? { x: 0, y: 0, z: 0 }
    : { x: (bbox.min.x + bbox.max.x) / 2, y: (bbox.min.y + bbox.max.y) / 2, z: (bbox.min.z + bbox.max.z) / 2 }
  const rx = ((options.rotateX ?? 0) * Math.PI) / 180
  const ry = ((options.rotateY ?? 0) * Math.PI) / 180
  const rz = ((options.rotateZ ?? 0) * Math.PI) / 180
  if (rx || ry || rz) {
    const cosX = Math.cos(rx), sinX = Math.sin(rx)
    const cosY = Math.cos(ry), sinY = Math.sin(ry)
    const cosZ = Math.cos(rz), sinZ = Math.sin(rz)
    for (let i = 0; i < work.length; i += 3) {
      let x = work[i] - center.x
      let y = work[i + 1] - center.y
      let z = work[i + 2] - center.z
      // X
      let y1 = y * cosX - z * sinX
      let z1 = y * sinX + z * cosX
      // Y
      let x2 = x * cosY + z1 * sinY
      let z2 = -x * sinY + z1 * cosY
      // Z
      let x3 = x2 * cosZ - y1 * sinZ
      let y3 = x2 * sinZ + y1 * cosZ
      work[i] = x3 + center.x
      work[i + 1] = y3 + center.y
      work[i + 2] = z2 + center.z
    }
  }
  const sx = options.scale?.x ?? 1
  const sy = options.scale?.y ?? 1
  const sz = options.scale?.z ?? 1
  if (sx !== 1 || sy !== 1 || sz !== 1) {
    for (let i = 0; i < work.length; i += 3) {
      work[i] = center.x + (work[i] - center.x) * sx
      work[i + 1] = center.y + (work[i + 1] - center.y) * sy
      work[i + 2] = center.z + (work[i + 2] - center.z) * sz
    }
  }
  const tx = options.translate?.x ?? 0
  const ty = options.translate?.y ?? 0
  const tz = options.translate?.z ?? 0
  if (tx || ty || tz) {
    for (let i = 0; i < work.length; i += 3) {
      work[i] += tx
      work[i + 1] += ty
      work[i + 2] += tz
    }
  }
  if (options.dropToBed) {
    const b = boundsOfPositions(work)
    const dz = -b.min.z
    if (Math.abs(dz) > 1e-6) for (let i = 2; i < work.length; i += 3) work[i] += dz
  }
  if (options.centerXY) {
    const b = boundsOfPositions(work)
    const target = options.centerXYTarget ?? { x: 0, y: 0 }
    const dx = target.x - (b.min.x + b.max.x) / 2
    const dy = target.y - (b.min.y + b.max.y) / 2
    for (let i = 0; i < work.length; i += 3) {
      work[i] += dx
      work[i + 1] += dy
    }
  }
  return work
}

const ORIENT_CANDIDATES: Array<[number, number, number]> = []
for (const x of [0, 90, 180, 270]) {
  for (const y of [0, 90, 180, 270]) {
    // Rotation around Z cannot reduce support area; keeping it at zero avoids
    // pointless orientation changes that are indistinguishable in the score.
    ORIENT_CANDIDATES.push([x, y, 0])
  }
}

export interface AutoOrientResult {
  positions: Float32Array
  rotation: { x: number; y: number; z: number }
  before: { overhangPercent: number; height: number; bottomArea: number }
  after: { overhangPercent: number; height: number; bottomArea: number }
}

export function autoOrient(positions: Float32Array, overhangAngle = 45, plateCenter: { x: number; y: number } = { x: 0, y: 0 }): AutoOrientResult {
  const beforeAnalysis = analyzeMesh(positions, overhangAngle)
  const normalized = transformMesh(positions, { dropToBed: true, centerXY: true, centerXYTarget: plateCenter })
  const cosLimit = Math.cos((overhangAngle * Math.PI) / 180)
  const baseMetrics = quickSupportMetrics(normalized, cosLimit)
  const before = { overhangPercent: beforeAnalysis.overhangPercent, height: beforeAnalysis.dimensions.z, bottomArea: Math.round(baseMetrics.contactArea) }
  let bestRotation = { x: 0, y: 0, z: 0 }
  let bestPositions = normalized
  let bestScore = orientationScore(baseMetrics, 0)
  for (const [rx, ry, rz] of ORIENT_CANDIDATES) {
    if (rx === 0 && ry === 0 && rz === 0) continue
    // Skip combinations that are equivalent to a pure in-plane Z rotation:
    // they cannot reduce support area and only make the model look different.
    const xRad = (rx * Math.PI) / 180
    const yRad = (ry * Math.PI) / 180
    const mappedZ = Math.cos(xRad) * Math.cos(yRad)
    if (Math.abs(mappedZ - 1) < 0.001) continue
    const rotated = transformMesh(positions, { rotateX: rx, rotateY: ry, rotateZ: rz, dropToBed: true, centerXY: true, centerXYTarget: plateCenter })
    const metrics = quickSupportMetrics(rotated, cosLimit)
    // Support area dominates; a compact, lower model is preferred when close.
    // A small rotation penalty prevents ties from changing a good orientation.
    const score = orientationScore(metrics, 0.5)
    if (score < bestScore - 0.001) {
      bestScore = score
      bestRotation = { x: rx, y: ry, z: rz }
      bestPositions = rotated
    }
  }
  const afterAnalysis = analyzeMesh(bestPositions, overhangAngle)
  const afterMetrics = quickSupportMetrics(bestPositions, cosLimit)
  return {
    positions: bestPositions,
    rotation: bestRotation,
    before,
    after: { overhangPercent: afterAnalysis.overhangPercent, height: afterAnalysis.dimensions.z, bottomArea: Math.round(afterMetrics.contactArea) }
  }
}

function orientationScore(metrics: { overhangArea: number; height: number; footprint: number; contactArea: number }, bias: number): number {
  // A part standing on a thin edge (e.g. 80 mm² out of 1080 mm²) is unstable,
  // even when that orientation formally has fewer overhangs. Reject it.
  const stable = metrics.contactArea >= Math.max(50, metrics.footprint * 0.2)
  return metrics.overhangArea * 2.0 + metrics.height * 3.0 + Math.max(0, 300 - metrics.footprint) * 0.02 + (stable ? 0 : 10000) + bias
}

function quickSupportMetrics(positions: Float32Array, cosLimit: number): { overhangArea: number; height: number; footprint: number; contactArea: number } {
  const b = boundsOfPositions(positions)
  let area = 0
  let footprint = 0
  let contactArea = 0
  for (let i = 0; i < positions.length; i += 9) {
    const ax = positions[i], ay = positions[i + 1], az = positions[i + 2]
    const bx = positions[i + 3], by = positions[i + 4], bz = positions[i + 5]
    const cx = positions[i + 6], cy = positions[i + 7], cz = positions[i + 8]
    const ux = bx - ax, uy = by - ay, uz = bz - az
    const vx = cx - ax, vy = cy - ay, vz = cz - az
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    const len = Math.hypot(nx, ny, nz)
    if (len < EPS) continue
    const triArea = len / 2
    if (nz / len < -cosLimit && Math.max(az, bz, cz) > b.min.z + 0.25) area += triArea
    footprint += triArea * Math.abs(nz / len)
    if (nz / len < -0.5 && Math.max(az, bz, cz) <= b.min.z + 0.05) contactArea += triArea
  }
  return { overhangArea: area, height: b.size.z, footprint, contactArea }
}

export function meshToBinarySTL(positions: Float32Array, solidName = '3dprintai'): Buffer {
  const count = triangleCountFromPositions(positions)
  const buffer = Buffer.alloc(84 + count * 50)
  buffer.write(solidName.slice(0, 79), 0, 80, 'ascii')
  buffer.writeUInt32LE(count, 80)
  let offset = 84
  for (let t = 0; t < count; t++) {
    const i = t * 9
    const ax = positions[i], ay = positions[i + 1], az = positions[i + 2]
    const bx = positions[i + 3], by = positions[i + 4], bz = positions[i + 5]
    const cx = positions[i + 6], cy = positions[i + 7], cz = positions[i + 8]
    const ux = bx - ax, uy = by - ay, uz = bz - az
    const vx = cx - ax, vy = cy - ay, vz = cz - az
    let nx = uy * vz - uz * vy
    let ny = uz * vx - ux * vz
    let nz = ux * vy - uy * vx
    const len = Math.hypot(nx, ny, nz) || 1
    nx /= len; ny /= len; nz /= len
    buffer.writeFloatLE(nx, offset); buffer.writeFloatLE(ny, offset + 4); buffer.writeFloatLE(nz, offset + 8)
    offset += 12
    for (const value of [ax, ay, az, bx, by, bz, cx, cy, cz]) {
      buffer.writeFloatLE(value, offset)
      offset += 4
    }
    buffer.writeUInt16LE(0, offset)
    offset += 2
  }
  return buffer
}

export function estimateTriangleArea(positions: Float32Array): number {
  return analyzeMesh(positions).surfaceAreaMm2
}

export function createBoxMesh(width: number, depth: number, height: number, centerX = 0, centerY = 0, bottomZ = 0): Float32Array {
  const x0 = centerX - width / 2, x1 = centerX + width / 2
  const y0 = centerY - depth / 2, y1 = centerY + depth / 2
  const z0 = bottomZ, z1 = bottomZ + height
  const v = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]
  ]
  const faces = [
    [0, 2, 1], [0, 3, 2],
    [4, 5, 6], [4, 6, 7],
    [0, 1, 5], [0, 5, 4],
    [1, 2, 6], [1, 6, 5],
    [2, 3, 7], [2, 7, 6],
    [3, 0, 4], [3, 4, 7]
  ]
  const positions = new Float32Array(faces.length * 9)
  let i = 0
  for (const face of faces) {
    for (const index of face) {
      positions[i++] = v[index][0]
      positions[i++] = v[index][1]
      positions[i++] = v[index][2]
    }
  }
  return positions
}
