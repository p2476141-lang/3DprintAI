import { unzipSync, zipSync } from 'fflate'
import { XMLParser } from 'fast-xml-parser'
import type { EmbeddedModelSettings, ModelMaterialInfo, PrintSettings } from '../../shared/types'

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
  if (data.length > BIG_MODEL_BYTES) return parseBigModel(path, data)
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

const BIG_MODEL_BYTES = 32 * 1024 * 1024

function tagAttrs(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const re = /([\w:.-]+)\s*=\s*"([^"]*)"/g
  let match: RegExpExecArray | null
  while ((match = re.exec(tag))) attrs[match[1]] = match[2]
  return attrs
}

/**
 * Large Bambu/Orca 3MF models keep one <object>.model file with hundreds of
 * megabytes of <vertex>/<triangle> XML. A single JS string for that would hit
 * V8's string limit ("Cannot create a string longer than 0x1fffffe8 characters")
 * and a fast-xml-parser object tree would exhaust memory. This scanner walks
 * the XML in chunks and fills typed arrays directly.
 */
function parseBigModel(path: string, data: Uint8Array): ParsedModel {
  const decoder = new TextDecoder()
  const objects = new Map<string, any>()
  const chunkSize = 8 * 1024 * 1024
  let unit = 'millimeter'
  let unitChecked = false
  let carry = ''
  let current: { id: string; name: string; vertices: number[]; triangles: number[]; paintStates: number[]; components: any[] } | null = null

  const processText = (text: string): void => {
    const re = /<(object|component|vertex|triangle)\b[^>]*>|<\/object>/g
    let match: RegExpExecArray | null
    while ((match = re.exec(text))) {
      const tag = match[0]
      if (tag.startsWith('</')) {
        if (!current) continue
        const object: any = { id: current.id, name: current.name }
        if (current.vertices.length > 0) {
          object.mesh = {
            __big: {
              vertices: new Float32Array(current.vertices),
              triangles: new Uint32Array(current.triangles),
              paintStates: new Uint8Array(current.paintStates)
            }
          }
        }
        if (current.components.length > 0) object.components = { component: current.components }
        if (object.mesh || object.components) objects.set(current.id, object)
        current = null
        continue
      }
      const name = match[1]
      if (name === 'object') {
        const attrs = tagAttrs(tag)
        current = { id: attrs.id ?? '', name: attrs.name ?? '', vertices: [], triangles: [], paintStates: [], components: [] }
      } else if (!current) {
        continue
      } else if (name === 'component') {
        const attrs = tagAttrs(tag)
        current.components.push({ '@_objectid': attrs.objectid, '@_path': attrs.path, '@_transform': attrs.transform })
      } else if (name === 'vertex') {
        const fast = /\bx="([^"]+)"\s+y="([^"]+)"\s+z="([^"]+)"/.exec(tag)
        if (fast) {
          current.vertices.push(Number(fast[1]), Number(fast[2]), Number(fast[3]))
        } else {
          const attrs = tagAttrs(tag)
          current.vertices.push(Number(attrs.x ?? 0), Number(attrs.y ?? 0), Number(attrs.z ?? 0))
        }
      } else if (name === 'triangle') {
        const fast = /\bv1="(\d+)"\s+v2="(\d+)"\s+v3="(\d+)"/.exec(tag)
        if (fast) current.triangles.push(Number(fast[1]), Number(fast[2]), Number(fast[3]))
        else {
          const attrs = tagAttrs(tag)
          current.triangles.push(Number(attrs.v1 ?? 0), Number(attrs.v2 ?? 0), Number(attrs.v3 ?? 0))
        }
        const paint = /\bpaint_color="([^"]*)"/.exec(tag)
        current.paintStates.push(paint ? decodePaintColor(paint[1], 0) : 0)
      }
    }
  }

  for (let offset = 0; offset < data.length; offset += chunkSize) {
    const text = carry + decoder.decode(data.subarray(offset, offset + chunkSize), { stream: true })
    if (!unitChecked) {
      const modelTag = /<model\b[^>]*\bunit="([^"]+)"/.exec(text)
      if (modelTag) unit = modelTag[1]
      unitChecked = true
    }
    const cut = text.lastIndexOf('<')
    if (cut < 0) {
      carry = text
      continue
    }
    carry = text.slice(cut)
    processText(text.slice(0, cut))
  }
  carry += decoder.decode()
  if (carry) processText(carry)

  return { path, unit, objects }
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
      const rawExtruder = part.match(/<metadata\s+key="extruder"\s+value="(\d+)"/)?.[1]
      // A part without its own extruder inherits the object's extruder (Bambu Studio).
      if (partId && rawExtruder) parts.set(partId, Math.max(1, Number(rawExtruder)))
    }
    result.set(id, {
      objectExtruder: Number.isInteger(objectExtruder) && objectExtruder > 0 ? objectExtruder : null,
      parts
    })
  }
  return result
}

/**
 * Bambu/Orca "paint_color" is a hex nibble bitstream describing the
 * TriangleSelector split tree of one triangle. Leaf states are 1-based
 * extruder numbers (1 = Extruder1 ...); 0 means "not painted" → object extruder.
 * The app keeps one extruder per triangle, so take the dominant leaf state.
 */
function decodePaintColor(raw: string, fallback: number): number {
  if (!raw) return fallback
  if (raw.length === 1) {
    const code = parseInt(raw, 16)
    if ((code & 3) === 0 && (code >> 2) > 0 && (code >> 2) < 3) return code >> 2
  }
  let index = 0
  let pending = 1
  const counts = new Map<number, number>()
  const next = (): number => (index < raw.length ? parseInt(raw[raw.length - 1 - index++], 16) : NaN)
  while (pending > 0) {
    const code = next()
    if (!Number.isFinite(code)) break
    pending -= 1
    const sides = code & 3
    if (sides !== 0) { pending += sides + 1; continue }
    let state = code >> 2
    if (state === 3) {
      const nibble = next()
      if (!Number.isFinite(nibble)) break
      state = nibble + 3
      if (nibble === 15) {
        const extra = next()
        if (!Number.isFinite(extra)) break
        state = extra + 18
      }
    }
    counts.set(state, (counts.get(state) ?? 0) + 1)
  }
  let best = 0
  let bestCount = 0
  for (const [state, count] of counts) {
    if (state > 0 && count > bestCount) { best = state; bestCount = count }
  }
  return best > 0 ? best : fallback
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
    if (mesh?.__big) {
      const verts = mesh.__big.vertices as Float32Array
      const tris = mesh.__big.triangles as Uint32Array
      const paintStates = mesh.__big.paintStates as Uint8Array | undefined
      const vertexCount = verts.length / 3
      const m = parentTransform
      for (let t = 0; t < tris.length; t += 3) {
        const a = tris[t], b = tris[t + 1], c = tris[t + 2]
        if (a >= vertexCount || b >= vertexCount || c >= vertexCount) continue
        for (let k = 0; k < 3; k++) {
          const vi = tris[t + k] * 3
          const x = verts[vi], y = verts[vi + 1], z = verts[vi + 2]
          target.push(
            (x * m[0] + y * m[3] + z * m[6] + m[9]) * scale,
            (x * m[1] + y * m[4] + z * m[7] + m[10]) * scale,
            (x * m[2] + y * m[5] + z * m[8] + m[11]) * scale
          )
        }
        const paintState = paintStates ? paintStates[t / 3] : 0
        extruders.push(paintState > 0 ? paintState : extruder)
        triangleCount++
      }
    } else if (mesh) {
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
        const paint = attr(tri, 'paint_color')
        extruders.push(paint ? decodePaintColor(paint, extruder) : extruder)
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
  if (triangleCount > 10_000_000) {
    throw new Error('3MF содержит более 10 млн треугольников и не может быть открыт в этой версии.')
  }
  return parts
}

function configNumber(value: unknown): number | undefined {
  const raw = Array.isArray(value) ? value[0] : value
  if (raw === undefined || raw === null || raw === '') return undefined
  const parsed = Number(String(raw).replace('%', '').trim())
  return Number.isFinite(parsed) ? parsed : undefined
}

function configText(value: unknown): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value
  return raw === undefined || raw === null || raw === '' ? undefined : String(raw)
}

/** Map the author's project_settings.config onto our PrintSettings (geometry-related only). */
function embeddedPrintProfile(payload: Record<string, unknown>): Partial<PrintSettings> {
  const profile: Partial<PrintSettings> = {}
  const number = (key: keyof PrintSettings, raw: unknown): void => {
    const value = configNumber(raw)
    if (value !== undefined) (profile as Record<string, unknown>)[key] = value
  }
  const text = (key: keyof PrintSettings, raw: unknown): void => {
    const value = configText(raw)
    if (value !== undefined) (profile as Record<string, unknown>)[key] = value
  }
  number('layerHeight', payload.layer_height)
  number('initialLayerHeight', payload.initial_layer_print_height)
  number('walls', payload.wall_loops)
  number('topLayers', payload.top_shell_layers)
  number('bottomLayers', payload.bottom_shell_layers)
  number('infillPercent', payload.sparse_infill_density)
  text('infillPattern', payload.sparse_infill_pattern)
  number('lineWidth', payload.line_width)
  const enableSupport = configText(payload.enable_support)
  if (enableSupport !== undefined) {
    profile.supports = enableSupport === '1'
      ? (String(configText(payload.support_type) ?? '').includes('tree') ? 'tree' : 'normal')
      : 'off'
  }
  const buildPlateOnly = configText(payload.support_on_build_plate_only)
  if (buildPlateOnly !== undefined) profile.supportPlacement = buildPlateOnly === '0' ? 'everywhere' : 'buildplate'
  number('supportAngle', payload.support_threshold_angle)
  number('supportTopZDistance', payload.support_top_z_distance)
  number('supportBottomZDistance', payload.support_bottom_z_distance)
  number('supportInterfaceLayers', payload.support_interface_top_layers)
  number('supportInterfaceSpacing', payload.support_interface_spacing)
  text('supportInterfacePattern', payload.support_interface_pattern)
  number('supportObjectXyDistance', payload.support_object_xy_distance)
  number('supportBasePatternSpacing', payload.support_base_pattern_spacing)
  const supportIroning = configText(payload.support_ironing)
  if (supportIroning !== undefined) profile.supportIroning = supportIroning === '1'
  const brimType = configText(payload.brim_type)
  if (brimType === 'no_brim') profile.brimWidth = 0
  else number('brimWidth', payload.brim_width)
  number('brimGap', payload.brim_object_gap)
  number('bridgeFlow', payload.bridge_flow)
  number('bridgeSpeed', payload.bridge_speed)
  number('outerWallSpeed', payload.outer_wall_speed)
  number('innerWallSpeed', payload.inner_wall_speed)
  number('infillSpeed', payload.sparse_infill_speed)
  number('supportSpeed', payload.support_speed)
  number('supportInterfaceSpeed', payload.support_interface_speed)
  number('travelSpeed', payload.travel_speed)
  number('initialLayerSpeed', payload.initial_layer_speed)
  number('acceleration', payload.default_acceleration)
  number('jerk', payload.default_jerk)
  number('skirtLoops', payload.skirt_loops)
  number('raftLayers', payload.raft_layers)
  return profile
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
    nozzleDiameter: nozzle,
    profile: embeddedPrintProfile(payload),
    filamentType: configText(payload.filament_type)
  }
}

export function parse3MFMaterialInfo(buffer: Buffer, paintMaxExtruder = 0): ModelMaterialInfo | undefined {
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
  if (extruderValues.length === 0 && paintMaxExtruder < 2) return undefined
  // paint_color can reference extruders beyond the object's own "extruder" metadata
  // (e.g. an object painted with 4 filaments while the object says extruder 1).
  const maxExtruder = Math.max(paintMaxExtruder, ...extruderValues)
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

/**
 * Per-object overrides removed before slicing:
 *   - layer_height: a different value for one object makes Orca reject the prime tower
 *     ("all objects must have the same layer height");
 *   - brim_width: the user prints without a brim.
 * Everything else the author set per object (supports, wall loops, infill, seam…) is kept.
 */
const MODEL_METADATA_DROP = new Set(['layer_height', 'brim_width'])

/**
 * OrcaSlicer rejects a few values that Bambu Studio writes into a 3MF's
 * Metadata/project_settings.config:
 *   - ensure_vertical_shell_thickness: "enabled" (Bambu-only value; Orca expects "ensure_all")
 *   - raft_first_layer_expansion: -1 (valid range starts at 0)
 * It also honours the author's per-object overrides from Metadata/model_settings.config
 * (layer_height 0.16 while our global is 0.24 → "prime tower requires that all objects have
 * the same layer height", plus author brim/supports we do not want). Strip those setting
 * overrides so our global settings apply to every object.
 */
export function sanitize3MFProjectSettings(buffer: Buffer): { data: Buffer; fixes: string[] } {
  const entries = unzipSync(new Uint8Array(buffer))
  const fixes: string[] = []
  let changed = false
  const path = Object.keys(entries).find((name) => /^Metadata\/project_settings\.config$/i.test(name))
  if (path) {
    let config: Record<string, unknown> | null = null
    try {
      const parsed = JSON.parse(new TextDecoder().decode(entries[path])) as Record<string, unknown>
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) config = parsed
    } catch { /* not JSON — leave as is */ }
    if (config) {
      if (config.ensure_vertical_shell_thickness === 'enabled') {
        config.ensure_vertical_shell_thickness = 'ensure_all'
        fixes.push('3MF: ensure_vertical_shell_thickness «enabled» → «ensure_all» (значение Bambu Studio, Orca его не принимает).')
      }
      const raft = Number(config.raft_first_layer_expansion)
      if (Number.isFinite(raft) && raft < 0) {
        config.raft_first_layer_expansion = '0'
        fixes.push('3MF: raft_first_layer_expansion −1 → 0 (отрицательное значение вне диапазона Orca).')
      }
      // The author's per-plate filament sequences (['0']) pin the whole first layer
      // to filament 0 — a painted bottom (e.g. the purple lettering) then prints
      // black. Reset them to auto so the painted extruder is used on layer 0.
      let sequenceReset = false
      for (const key of ['first_layer_print_sequence', 'other_layers_print_sequence', 'other_layers_print_sequence_nums']) {
        const seq = config[key]
        if (Array.isArray(seq) && seq.length > 0) {
          config[key] = []
          sequenceReset = true
        }
      }
      if (sequenceReset) {
        fixes.push('3MF: сброшена авторская последовательность филаментов первого слоя — иначе покрашенная надпись печаталась чёрным.')
      }
      if (fixes.length > 0) {
        entries[path] = new TextEncoder().encode(JSON.stringify(config))
        changed = true
      }
    }
  }
  const modelPath = Object.keys(entries).find((name) => /^Metadata\/model_settings\.config$/i.test(name))
  if (modelPath) {
    const text = new TextDecoder().decode(entries[modelPath])
    const removed = new Set<string>()
    let next = text.replace(/\s*<metadata\s+key="([^"]+)"[^>]*\/>/g, (match, key: string) => {
      if (!MODEL_METADATA_DROP.has(key)) return match
      removed.add(key)
      return ''
    })
    // A cut can leave an empty second plate. Orca CLI then exits with
    // "plate 2: Nothing to be sliced..." and produces no G-code at all.
    const plates = next.match(/<plate\b[^>]*>[\s\S]*?<\/plate>/g) ?? []
    const emptyPlates = plates.filter((block) => !block.includes('<model_instance'))
    if (emptyPlates.length > 0 && emptyPlates.length < plates.length) {
      next = next.replace(/<plate\b[^>]*>[\s\S]*?<\/plate>/g, (block) => block.includes('<model_instance') ? block : '')
      fixes.push(`3MF: удалено пустых плат: ${emptyPlates.length} (Orca падала с «Nothing to be sliced»).`)
    }
    if (removed.size > 0 || next !== text) {
      entries[modelPath] = new TextEncoder().encode(next)
      changed = true
      if (removed.size > 0) fixes.push(`3MF: убраны конфликтующие переопределения объектов (${[...removed].join(', ')}); остальные авторские настройки объектов сохранены.`)
    }
  }
  const layerProfilePath = Object.keys(entries).find((name) => /^Metadata\/layer_heights_profile\.txt$/i.test(name))
  if (layerProfilePath) {
    // Variable layer height is stored per object; Orca rejects the prime tower when
    // only some objects have a profile ("all objects must have the same variable
    // layer height"). Drop the profile and print with the uniform layer height.
    delete entries[layerProfilePath]
    changed = true
    fixes.push('3MF: удалён профиль переменной высоты слоя (layer_heights_profile.txt) — с prime tower Orca требует одинаковую высоту у всех объектов; печатаем ровным слоем.')
  }
  if (!changed) return { data: buffer, fixes: [] }
  return { data: Buffer.from(zipSync(entries, { level: 6 })), fixes }
}

/** Read the author's flush-volume matrix from a 3MF (n×n for n filaments). */
export function readThreeMFFlushMatrix(buffer: Buffer): number[] | null {
  const entries = unzipSync(new Uint8Array(buffer))
  const path = Object.keys(entries).find((name) => /^Metadata\/project_settings\.config$/i.test(name))
  if (!path) return null
  try {
    const config = JSON.parse(new TextDecoder().decode(entries[path])) as Record<string, unknown>
    const raw = config.flush_volumes_matrix
    if (!Array.isArray(raw)) return null
    const numbers = raw.map((value) => Number(value))
    if (numbers.length === 0 || numbers.some((value) => !Number.isFinite(value) || value < 0)) return null
    return numbers
  } catch {
    return null
  }
}

/**
 * Renumber extruders inside a 3MF (object/part "extruder" metadata and simple
 * paint_color codes) so that the filament index equals the AMS slot index.
 * The A1 firmware ignores ams_mapping when the G-code filament list is sparse
 * (e.g. `; filament: 1,3`), so the chosen slots are baked into the model instead.
 */
export function renumberThreeMFExtruders(buffer: Buffer, remap: Map<number, number>): { data: Buffer; fixes: string[] } {
  const entries = unzipSync(new Uint8Array(buffer))
  const fixes: string[] = []
  let changed = false

  const settingsPath = Object.keys(entries).find((name) => /^Metadata\/model_settings\.config$/i.test(name))
  if (settingsPath) {
    let text = new TextDecoder().decode(entries[settingsPath])
    let count = 0
    text = text.replace(/(<metadata\s+key="extruder"\s+value=")(\d+)(")/g, (match, pre: string, num: string, post: string) => {
      const next = remap.get(Number(num))
      if (!next) return match
      count += 1
      return `${pre}${next}${post}`
    })
    if (count > 0) {
      entries[settingsPath] = new TextEncoder().encode(text)
      changed = true
      fixes.push(`3MF: перенумерованы экструдеры объектов (${count}) под слоты AMS.`)
    }
  }

  const modelPath = Object.keys(entries).find((name) => /^3D\/3dmodel\.model$/i.test(name))
  if (modelPath) {
    let text = new TextDecoder().decode(entries[modelPath])
    let count = 0
    text = text.replace(/paint_color="([0-9A-Fa-f]+)"/g, (match, code: string) => {
      const value = parseInt(code, 16)
      if (!Number.isFinite(value) || value % 4 !== 0) return match
      const next = remap.get(value / 4)
      if (!next) return match
      count += 1
      return `paint_color="${(next * 4).toString(16).toUpperCase().padStart(code.length, '0')}"`
    })
    if (count > 0) {
      entries[modelPath] = new TextEncoder().encode(text)
      changed = true
      fixes.push(`3MF: перенумерована покраска (${count} треугольников) под слоты AMS.`)
    }
  }

  if (!changed) return { data: buffer, fixes: [] }
  return { data: Buffer.from(zipSync(entries, { level: 6 })), fixes }
}

/** Set the per-plate first-layer filament order (0-based filament indices). */
export function setFirstLayerPrintSequence(buffer: Buffer, sequence: number[]): Buffer {
  const entries = unzipSync(new Uint8Array(buffer))
  const path = Object.keys(entries).find((name) => /^Metadata\/project_settings\.config$/i.test(name))
  if (!path) return buffer
  try {
    const config = JSON.parse(new TextDecoder().decode(entries[path])) as Record<string, unknown>
    config.first_layer_print_sequence = sequence.map((value) => String(value))
    entries[path] = new TextEncoder().encode(JSON.stringify(config))
    return Buffer.from(zipSync(entries, { level: 6 }))
  } catch {
    return buffer
  }
}
