import { unzipSync, zipSync } from 'fflate'
import { XMLParser } from 'fast-xml-parser'
import type { EmbeddedModelSettings, ModelMaterialInfo } from '../../shared/types'

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  allowBooleanAttributes: true,
  parseAttributeValue: false,
  parseTagValue: false,
  trimValues: true
})

type Matrix = number[]

const IDENTITY: Matrix = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]

function asArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) return []
  return Array.isArray(value) ? value : [value]
}

function attr(node: any, name: string): string {
  if (!node || typeof node !== 'object') return ''
  return String(node[`@_${name}`] ?? node[`@_p:${name}`] ?? '')
}

function unitScale(unit: string | undefined): number {
  switch ((unit ?? 'millimeter').toLowerCase()) {
    case 'micron': return 0.001
    case 'inch': return 25.4
    case 'foot': return 304.8
    case 'meter': return 1000
    case 'centimeter': return 10
    default: return 1
  }
}

function parseMatrix(raw: string | undefined): Matrix {
  if (!raw) return IDENTITY
  const v = raw.trim().split(/\s+/).map(Number)
  if (v.length !== 12 || v.some((n) => !Number.isFinite(n))) return IDENTITY
  return v
}

/** 3MF matrices are 4x3 row-vector affine matrices. */
function transformPoint(m: Matrix, x: number, y: number, z: number): [number, number, number] {
  return [
    x * m[0] + y * m[3] + z * m[6] + m[9],
    x * m[1] + y * m[4] + z * m[7] + m[10],
    x * m[2] + y * m[5] + z * m[8] + m[11]
  ]
}

/** Result = child * parent, for row-vector matrices. */
function multiplyMatrix(child: Matrix, parent: Matrix): Matrix {
  const out = new Array<number>(12).fill(0)
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      out[row * 3 + col] =
        child[row * 3] * parent[col] +
        child[row * 3 + 1] * parent[3 + col] +
        child[row * 3 + 2] * parent[6 + col]
    }
  }
  out[9] = child[9] * parent[0] + child[10] * parent[3] + child[11] * parent[6] + parent[9]
  out[10] = child[9] * parent[1] + child[10] * parent[4] + child[11] * parent[7] + parent[10]
  out[11] = child[9] * parent[2] + child[10] * parent[5] + child[11] * parent[8] + parent[11]
  return out
}

interface ParsedModel {
  path: string
  unit: string
  objects: Map<string, any>
}

function resolveModelPath(target: string): string {
  return target.replace(/^\/+/, '').replace(/\\/g, '/')
}

function findMainModel(entries: Record<string, Uint8Array>): string {
  const rels = entries['_rels/.rels']
  if (rels) {
    try {
      const parsed = parser.parse(new TextDecoder().decode(rels))
      const relationships = asArray(parsed?.Relationships?.Relationship)
      for (const rel of relationships) {
        const type = attr(rel, 'Type')
        const target = attr(rel, 'Target')
        if (type && /3dmodel$/i.test(type) && target) return resolveModelPath(target)
      }
    } catch {
      // fall through to the conventional path
    }
  }
  if (entries['3D/3dmodel.model']) return '3D/3dmodel.model'
  const candidate = Object.keys(entries).find((name) => name.toLowerCase().endsWith('.model') && !name.includes('/Objects/'))
  if (candidate) return candidate
  throw new Error('В 3MF-архиве не найден основной файл модели (3dmodel.model).')
}

function parseModel(path: string, data: Uint8Array): ParsedModel {
  const xml = new TextDecoder().decode(data)
  const root = parser.parse(xml)
  const model = root?.model
  if (!model) throw new Error(`Повреждённый 3MF: в ${path} нет элемента <model>.`)
  const objects = new Map<string, any>()
  for (const object of asArray(model.resources?.object)) {
    const id = attr(object, 'id')
    if (id) objects.set(id, object)
  }
  return { path, unit: attr(model, 'unit') || 'millimeter', objects }
}

export interface Parsed3MFObject {
  name: string
  positions: Float32Array
  /** 1-based extruder per triangle (same order as positions / 9). */
  extruders?: Uint8Array
}

interface ExtruderSettings {
  objectExtruder: number | null
  parts: Map<string, number>
}

/** Read per-object / per-part extruder assignments from Bambu Studio's model_settings.config. */
function parseExtruderSettings(entries: Record<string, Uint8Array>): Map<string, ExtruderSettings> {
  const result = new Map<string, ExtruderSettings>()
  const raw = entries['Metadata/model_settings.config']
  if (!raw) return result
  const xml = new TextDecoder().decode(raw)
  for (const block of xml.match(/<object\b[\s\S]*?<\/object>/g) ?? []) {
    const id = block.match(/<object\b[^>]*\bid="([^"]*)"/)?.[1]
    if (!id) continue
    const objectExtruder = Number(block.match(/<metadata\s+key="extruder"\s+value="(\d+)"/)?.[1] ?? '')
    const parts = new Map<string, number>()
    for (const part of block.match(/<part\b[\s\S]*?<\/part>/g) ?? []) {
      const partId = part.match(/<part\b[^>]*\bid="([^"]*)"/)?.[1]
      const extruder = Number(part.match(/<metadata\s+key="extruder"\s+value="(\d+)"/)?.[1] ?? '')
      if (partId) parts.set(partId, Number.isInteger(extruder) && extruder > 0 ? extruder : 1)
    }
    result.set(id, {
      objectExtruder: Number.isInteger(objectExtruder) && objectExtruder > 0 ? objectExtruder : null,
      parts
    })
  }
  return result
}

export function parse3MFObjects(buffer: Buffer): Parsed3MFObject[] {
  let entries: Record<string, Uint8Array>
  try {
    entries = unzipSync(new Uint8Array(buffer))
  } catch (error) {
    throw new Error(`Не удалось открыть 3MF-архив: ${error instanceof Error ? error.message : String(error)}`)
  }
  const canonical = new Map<string, Uint8Array>()
  for (const [key, value] of Object.entries(entries)) canonical.set(key.replace(/\\/g, '/'), value)

  const mainPath = findMainModel(entries)
  if (!canonical.has(mainPath)) throw new Error(`В 3MF не найден основной файл ${mainPath}.`)
  const models = new Map<string, ParsedModel>()
  const loadModel = (path: string): ParsedModel => {
    const normalized = resolveModelPath(path)
    const existing = models.get(normalized)
    if (existing) return existing
    const data = canonical.get(normalized)
    if (!data) throw new Error(`В 3MF отсутствует зависимость ${normalized}.`)
    const parsed = parseModel(normalized, data)
    models.set(normalized, parsed)
    return parsed
  }

  const main = loadModel(mainPath)
  const scale = unitScale(main.unit)
  const parts: Parsed3MFObject[] = []
  let triangleCount = 0
  const extruderSettings = parseExtruderSettings(entries)

  const addObject = (objectId: string, modelPath: string, parentTransform: Matrix, depth: number, seen: Set<string>, target: number[], extruders: number[], inheritedExtruder: number): void => {
    if (depth > 24) throw new Error('Слишком глубокая вложенность компонентов 3MF.')
    const model = loadModel(modelPath)
    const object = model.objects.get(objectId)
    if (!object) throw new Error(`В 3MF не найден объект ${objectId} (${modelPath}).`)
    const key = `${modelPath}:${objectId}:${parentTransform.join(',')}`
    if (seen.has(key)) return
    seen.add(key)
    const settings = extruderSettings.get(objectId)
    const extruder = depth === 0 ? (settings?.objectExtruder ?? inheritedExtruder) : inheritedExtruder
    const mesh = object.mesh
    if (mesh) {
      const vertices = asArray(mesh.vertices?.vertex).map((v: any) => [
        Number(attr(v, 'x') || 0),
        Number(attr(v, 'y') || 0),
        Number(attr(v, 'z') || 0)
      ])
      for (const tri of asArray(mesh.triangles?.triangle)) {
        const a = Number(attr(tri, 'v1'))
        const b = Number(attr(tri, 'v2'))
        const c = Number(attr(tri, 'v3'))
        if (![a, b, c].every((n) => Number.isInteger(n) && n >= 0 && n < vertices.length)) continue
        for (const index of [a, b, c]) {
          const v = vertices[index]
          const [x, y, z] = transformPoint(parentTransform, v[0], v[1], v[2])
          target.push(x * scale, y * scale, z * scale)
        }
        extruders.push(extruder)
        triangleCount++
      }
    }
    for (const component of asArray(object.components?.component)) {
      const childId = attr(component, 'objectid')
      if (!childId) continue
      const childPath = attr(component, 'path') || modelPath
      const local = parseMatrix(attr(component, 'transform'))
      // Bambu Studio stores a part's extruder in model_settings.config by part id,
      // which equals the component objectid inside the build item's object.
      const childExtruder = settings?.parts.get(childId) ?? extruder
      addObject(childId, resolveModelPath(childPath), multiplyMatrix(local, parentTransform), depth + 1, seen, target, extruders, childExtruder)
    }
  }

  const rawRoot = parser.parse(new TextDecoder().decode(canonical.get(mainPath)!)).model
  const items = asArray(rawRoot?.build?.item)
  if (items.length > 0) {
    for (const item of items) {
      const objectId = attr(item, 'objectid')
      if (!objectId) continue
      const itemPath = resolveModelPath(attr(item, 'path') || mainPath)
      const target: number[] = []
      const extruders: number[] = []
      addObject(objectId, itemPath, parseMatrix(attr(item, 'transform')), 0, new Set(), target, extruders, 1)
      if (target.length === 0) continue
      const rootObject = loadModel(itemPath).objects.get(objectId)
      const name = attr(rootObject, 'name').trim() || `Часть ${parts.length + 1}`
      parts.push({ name, positions: new Float32Array(target), extruders: Uint8Array.from(extruders) })
    }
  } else {
    for (const objectId of main.objects.keys()) {
      const target: number[] = []
      const extruders: number[] = []
      addObject(objectId, mainPath, IDENTITY, 0, new Set(), target, extruders, 1)
      if (target.length === 0) continue
      const name = attr(main.objects.get(objectId), 'name').trim() || `Часть ${parts.length + 1}`
      parts.push({ name, positions: new Float32Array(target), extruders: Uint8Array.from(extruders) })
    }
  }

  if (parts.length === 0 || triangleCount === 0) {
    throw new Error('В 3MF не найдено ни одного объекта с треугольниками. Проверьте, что файл содержит сетку, а не только настройки.')
  }
  if (triangleCount > 5_000_000) {
    throw new Error('3MF содержит более 5 млн треугольников и не может быть открыт в этой версии.')
  }
  return parts
}

export function parseEmbeddedSettings(buffer: Buffer): EmbeddedModelSettings | undefined {
  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(new Uint8Array(buffer))
  } catch {
    return undefined
  }
  const projectSettings = files['Metadata/project_settings.config']
  if (!projectSettings) return undefined
  let payload: Record<string, unknown>
  try {
    payload = JSON.parse(new TextDecoder().decode(projectSettings)) as Record<string, unknown>
  } catch {
    return undefined
  }
  const area = Array.isArray(payload.printable_area)
    ? payload.printable_area
    : Array.isArray(payload.bed_shape) ? payload.bed_shape : []
  const points = area.map((value) => String(value).split('x').map(Number)).filter((pair) => pair.length === 2 && pair.every(Number.isFinite))
  const height = Number(payload.printable_height)
  const nozzle = Array.isArray(payload.nozzle_diameter) ? Number(payload.nozzle_diameter[0]) : Number(payload.nozzle_diameter)
  if (points.length === 0 || !Number.isFinite(height) || height <= 0 || !Number.isFinite(nozzle) || nozzle <= 0) return undefined
  const maxX = Math.max(...points.map((pair) => pair[0]))
  const maxY = Math.max(...points.map((pair) => pair[1]))
  if (maxX <= 0 || maxY <= 0) return undefined
  return {
    printerModel: String(payload.printer_model ?? '3MF project profile'),
    buildVolume: { x: maxX, y: maxY, z: height },
    nozzleDiameter: nozzle
  }
}

export function parse3MFMaterialInfo(buffer: Buffer): ModelMaterialInfo | undefined {
  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(new Uint8Array(buffer))
  } catch {
    return undefined
  }
  const modelSettings = files['Metadata/model_settings.config']
  if (!modelSettings) return undefined
  const xml = new TextDecoder().decode(modelSettings)
  const extruderValues = [...xml.matchAll(/<metadata\s+key="extruder"\s+value="(\d+)"/g)]
    .map((match) => Number(match[1]))
    .filter((value) => Number.isInteger(value) && value > 0)
  if (extruderValues.length === 0) return undefined
  const maxExtruder = Math.max(...extruderValues)
  if (maxExtruder < 2) return undefined

  const objects: ModelMaterialInfo['objects'] = []
  for (const block of xml.match(/<object\b[\s\S]*?<\/object>/g) ?? []) {
    const name = block.match(/<metadata\s+key="name"\s+value="([^"]*)"/)?.[1]?.trim() || 'Объект'
    const objectExtruder = block.match(/<metadata\s+key="extruder"\s+value="(\d+)"/)?.[1]
    const partExtruder = block.match(/<part\b[\s\S]*?<metadata\s+key="extruder"\s+value="(\d+)"/)?.[1]
    const extruder = Number(objectExtruder || partExtruder || 1)
    objects.push({ name, extruder })
  }

  let colors: string[] = []
  const projectSettings = files['Metadata/project_settings.config']
  if (projectSettings) {
    try {
      const payload = JSON.parse(new TextDecoder().decode(projectSettings)) as Record<string, unknown>
      const raw = payload.filament_colour
      if (Array.isArray(raw)) colors = raw.map(String)
      else if (typeof raw === 'string') colors = raw.split(';')
    } catch {
      // The 3MF can contain empty or non-JSON project settings; object extruders are still valid.
    }
  }
  const palette = ['#FFFFFF', '#E53935', '#1E88E5', '#FDD835', '#43A047', '#8E24AA', '#FB8C00', '#00ACC1']
  colors = colors.map((color) => color.trim()).filter((color) => /^#[0-9a-f]{6}$/i.test(color))
  while (colors.length < maxExtruder) colors.push(palette[colors.length % palette.length])

  return { maxExtruder, colors: colors.slice(0, maxExtruder), objects }
}

export function parse3MF(buffer: Buffer): Float32Array {
  const parts = parse3MFObjects(buffer)
  const total = parts.reduce((sum, part) => sum + part.positions.length, 0)
  const out = new Float32Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part.positions, offset)
    offset += part.positions.length
  }
  return out
}

/**
 * Positions plus the 1-based extruder of every triangle (aligned with the
 * positions). Returns extruders = null when the 3MF has no multi-extruder data.
 */
export function parse3MFWithExtruders(buffer: Buffer): { positions: Float32Array; extruders: Uint8Array | null } {
  const parts = parse3MFObjects(buffer)
  const total = parts.reduce((sum, part) => sum + part.positions.length, 0)
  const positions = new Float32Array(total)
  const extruders = new Uint8Array(total / 9)
  let offset = 0
  let triangleOffset = 0
  for (const part of parts) {
    positions.set(part.positions, offset)
    const count = part.positions.length / 9
    if (part.extruders) extruders.set(part.extruders.subarray(0, count), triangleOffset)
    else extruders.fill(1, triangleOffset, triangleOffset + count)
    offset += part.positions.length
    triangleOffset += count
  }
  return { positions, extruders: extruders.some((value) => value > 1) ? extruders : null }
}

export function is3MF(buffer: Buffer): boolean {
  return buffer.length > 4 && buffer[0] === 0x50 && buffer[1] === 0x4b
}

/**
 * Compose a world-space affine transform into every <build><item> of a 3MF.
 * A multicolour model keeps its per-part extruders only in the original 3MF,
 * so rotate/scale/move is applied through the build matrix instead of
 * re-slicing from an STL (which would lose the extruder assignments).
 */
export function applyAffineTo3MF(buffer: Buffer, affine: Matrix): Buffer {
  const entries = unzipSync(new Uint8Array(buffer))
  const mainPath = findMainModel(entries)
  const text = new TextDecoder().decode(entries[mainPath])
  const build = /<build\b[^>]*>[\s\S]*?<\/build>/i.exec(text)?.[0]
  if (!build) throw new Error('В 3MF не найден раздел <build>.')
  let count = 0
  const nextBuild = build.replace(/<item\b[^>]*>/g, (tag) => {
    const match = /\btransform="([^"]*)"/.exec(tag)
    const composed = multiplyMatrix(parseMatrix(match?.[1]), affine)
    const value = composed.map((n) => Number(n.toFixed(6))).join(' ')
    count += 1
    return match
      ? tag.replace(/\btransform="[^"]*"/, `transform="${value}"`)
      : tag.replace(/\/?>$/, (end) => ` transform="${value}"${end}`)
  })
  if (count === 0) throw new Error('В 3MF нет элементов <item> для применения трансформации.')
  entries[mainPath] = new TextEncoder().encode(text.replace(build, () => nextBuild))
  return Buffer.from(zipSync(entries, { level: 6 }))
}
