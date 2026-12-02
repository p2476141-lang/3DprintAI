import { createZip } from './zip'

export interface PlateItem {
  id: string
  name: string
  width: number
  depth: number
  height: number
}

export interface PlatePlacement {
  id: string
  name: string
  x: number
  y: number
  width: number
  depth: number
  rotation: 0 | 90
}

export interface PlatePlan {
  index: number
  placements: PlatePlacement[]
  usedArea: number
}

export interface PlatePlanResult {
  plates: PlatePlan[]
  skipped: Array<{ id: string; name: string; reason: string }>
}

export interface PackOptions {
  bedWidth: number
  bedDepth: number
  /** Keep-out border around the bed, mm. */
  margin?: number
  /** Gap between parts, mm. */
  gap?: number
}

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

interface WorkingPlate {
  placements: PlatePlacement[]
  free: Rect[]
  usedArea: number
}

function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
}

function contains(outer: Rect, inner: Rect): boolean {
  return inner.x >= outer.x - 0.001 && inner.y >= outer.y - 0.001
    && inner.x + inner.w <= outer.x + outer.w + 0.001
    && inner.y + inner.h <= outer.y + outer.h + 0.001
}

function splitFree(free: Rect[], used: Rect, gap: number): Rect[] {
  const padded: Rect = { x: used.x - gap, y: used.y - gap, w: used.w + gap * 2, h: used.h + gap * 2 }
  const next: Rect[] = []
  for (const rect of free) {
    if (!intersects(rect, padded)) {
      next.push(rect)
      continue
    }
    if (padded.x > rect.x) next.push({ x: rect.x, y: rect.y, w: padded.x - rect.x, h: rect.h })
    if (padded.x + padded.w < rect.x + rect.w) next.push({ x: padded.x + padded.w, y: rect.y, w: rect.x + rect.w - (padded.x + padded.w), h: rect.h })
    if (padded.y > rect.y) next.push({ x: rect.x, y: rect.y, w: rect.w, h: padded.y - rect.y })
    if (padded.y + padded.h < rect.y + rect.h) next.push({ x: rect.x, y: padded.y + padded.h, w: rect.w, h: rect.y + rect.h - (padded.y + padded.h) })
  }
  const pruned: Rect[] = []
  for (const rect of next) {
    if (rect.w <= 0.001 || rect.h <= 0.001) continue
    if (pruned.some((other) => contains(other, rect))) continue
    for (let i = pruned.length - 1; i >= 0; i--) {
      if (contains(rect, pruned[i])) pruned.splice(i, 1)
    }
    pruned.push(rect)
  }
  return pruned
}

function bestSpot(plate: WorkingPlate, width: number, depth: number): { rect: Rect; score: number } | null {
  let best: { rect: Rect; score: number } | null = null
  for (const rect of plate.free) {
    if (rect.w + 0.001 < width || rect.h + 0.001 < depth) continue
    const shortSide = Math.min(rect.w - width, rect.h - depth)
    const longSide = Math.max(rect.w - width, rect.h - depth)
    const score = shortSide * 1000 + longSide
    if (!best || score < best.score || (score === best.score && (rect.y < best.rect.y || (rect.y === best.rect.y && rect.x < best.rect.x)))) {
      best = { rect, score }
    }
  }
  return best
}

function addPlacement(plate: WorkingPlate, item: PlateItem, rect: Rect, width: number, depth: number, rotation: 0 | 90, gap: number): void {
  plate.placements.push({ id: item.id, name: item.name, x: rect.x, y: rect.y, width, depth, rotation })
  plate.usedArea += width * depth
  plate.free = splitFree(plate.free, { x: rect.x, y: rect.y, w: width, h: depth }, gap)
}

function packWithOrder(items: PlateItem[], order: PlateItem[], usableWidth: number, usableDepth: number, margin: number, gap: number): WorkingPlate[] {
  const plates: WorkingPlate[] = []
  for (const item of order) {
    const candidates: Array<{ rotation: 0 | 90; width: number; depth: number }> = [
      { rotation: 0, width: item.width, depth: item.depth },
      { rotation: 90, width: item.depth, depth: item.width }
    ]
    const rotations = candidates
      .filter((candidate, index, list) => list.findIndex((other) => other.width === candidate.width && other.depth === candidate.depth) === index)
      .filter((candidate) => candidate.width <= usableWidth + 0.001 && candidate.depth <= usableDepth + 0.001)

    let best: { plate: WorkingPlate; rect: Rect; score: number; rotation: 0 | 90; width: number; depth: number } | null = null
    for (const rotation of rotations) {
      for (const plate of plates) {
        const spot = bestSpot(plate, rotation.width, rotation.depth)
        if (!spot) continue
        if (!best || spot.score < best.score) best = { plate, rect: spot.rect, score: spot.score, rotation: rotation.rotation, width: rotation.width, depth: rotation.depth }
      }
    }

    if (best) {
      addPlacement(best.plate, item, best.rect, best.width, best.depth, best.rotation, gap)
      continue
    }

    const plate: WorkingPlate = {
      placements: [],
      free: [{ x: margin, y: margin, w: usableWidth, h: usableDepth }],
      usedArea: 0
    }
    const rotation = rotations[0]
    addPlacement(plate, item, { x: margin, y: margin, w: rotation.width, h: rotation.depth }, rotation.width, rotation.depth, rotation.rotation, gap)
    plates.push(plate)
  }
  return plates
}

/**
 * Greedy MaxRects packing with 0°/90° rotation. It keeps a safety gap between
 * parts so brims, supports and the moving gantry do not collide. Several sort
 * orders are tried and the plan with the fewest plates wins, which avoids
 * splitting a project into more plates than necessary.
 */
export function packPlates(items: PlateItem[], options: PackOptions): PlatePlanResult {
  const margin = options.margin ?? 6
  const gap = options.gap ?? 3
  const usableWidth = options.bedWidth - margin * 2
  const usableDepth = options.bedDepth - margin * 2
  if (usableWidth <= 0 || usableDepth <= 0) throw new Error('Рабочая область принтера слишком мала для упаковки.')

  const skipped: PlatePlanResult['skipped'] = []
  const usable = items.filter((item) => {
    const fits = (item.width <= usableWidth + 0.001 && item.depth <= usableDepth + 0.001)
      || (item.depth <= usableWidth + 0.001 && item.width <= usableDepth + 0.001)
    if (!fits) skipped.push({ id: item.id, name: item.name, reason: `Деталь ${item.width.toFixed(1)}×${item.depth.toFixed(1)} мм не помещается на стол ${options.bedWidth}×${options.bedDepth} мм даже с поворотом.` })
    return fits
  })

  const byArea = (a: PlateItem, b: PlateItem): number => b.width * b.depth - a.width * a.depth
  const byLongSide = (a: PlateItem, b: PlateItem): number => Math.max(b.width, b.depth) - Math.max(a.width, a.depth) || byArea(a, b)
  const byPerimeter = (a: PlateItem, b: PlateItem): number => (b.width + b.depth) - (a.width + a.depth) || byArea(a, b)
  const orders = [byArea, byLongSide, byPerimeter]

  let bestPlates: WorkingPlate[] | null = null
  for (const order of orders) {
    const plates = packWithOrder(usable, [...usable].sort(order), usableWidth, usableDepth, margin, gap)
    if (!bestPlates || plates.length < bestPlates.length) {
      bestPlates = plates
      if (plates.length <= 1) break
    }
  }
  const plates = bestPlates ?? []

  return {
    plates: plates.map((plate, index) => ({ index: index + 1, placements: plate.placements, usedArea: plate.usedArea })),
    skipped
  }
}

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function number(value: number): string {
  return Number.isFinite(value) ? value.toFixed(4) : '0'
}

/** Build a minimal multi-object 3MF that OrcaSlicer can slice as one plate. */
export function buildPlate3MF(objects: Array<{ id: string; name: string; positions: Float32Array }>, plate: PlatePlan): Buffer {
  const objectById = new Map(objects.map((object) => [object.id, object]))
  const objectsXml: string[] = []
  const itemsXml: string[] = []
  let objectIndex = 1
  for (const placement of plate.placements) {
    const object = objectById.get(placement.id)
    if (!object) throw new Error(`Для пластины не найдена геометрия объекта ${placement.name}.`)
    const positions = object.positions
    if (positions.length % 9 !== 0) throw new Error(`Геометрия ${object.name} повреждена: число координат не кратно девяти.`)
    const vertexCount = positions.length / 3
    const vertices: string[] = []
    const triangles: string[] = []
    for (let i = 0; i < positions.length; i += 3) {
      vertices.push(`<vertex x="${number(positions[i])}" y="${number(positions[i + 1])}" z="${number(positions[i + 2])}"/>`)
    }
    for (let i = 0; i < vertexCount; i += 3) {
      triangles.push(`<triangle v1="${i}" v2="${i + 1}" v3="${i + 2}"/>`)
    }
    objectsXml.push(`<object id="${objectIndex}" type="model" name="${escapeXml(object.name)}"><mesh><vertices>${vertices.join('')}</vertices><triangles>${triangles.join('')}</triangles></mesh></object>`)

    let minX = Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i]
      const y = positions[i + 1]
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    const rotatedMinX = placement.rotation === 90 ? -maxY : minX
    const rotatedMinY = placement.rotation === 90 ? minX : minY
    const tx = placement.x - rotatedMinX
    const ty = placement.y - rotatedMinY
    const transform = placement.rotation === 90
      ? `0 1 0 -1 0 0 0 0 1 ${number(tx)} ${number(ty)} 0`
      : `1 0 0 0 1 0 0 0 1 ${number(tx)} ${number(ty)} 0`
    itemsXml.push(`<item objectid="${objectIndex}" transform="${transform}"/>`)
    objectIndex += 1
  }

  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
<resources>${objectsXml.join('')}</resources>
<build>${itemsXml.join('')}</build>
</model>`
  const contentTypes = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
</Types>`
  const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>`
  return createZip([
    { name: '[Content_Types].xml', content: contentTypes },
    { name: '_rels/.rels', content: rels },
    { name: '3D/3dmodel.model', content: model }
  ])
}
