import { readFile, writeFile } from 'node:fs/promises'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'

export interface NativeFlowObject {
  id: string
  name: string
  modifierPercent: number
}

export interface NativeFlowOptions {
  sourcePath: string
  outputPath: string
  nozzleDiameter: number
  layerHeight: number
  initialLayerHeight: number
  filamentMaxVolumetricSpeed: number
  internalSolidInfillSpeed: number
  topSurfaceSpeed: number
  projectSettings: Record<string, unknown>
}

export interface NativeFlowProject {
  path: string
  objects: NativeFlowObject[]
  layerHeight: number
  initialLayerHeight: number
  zScale: number
  lineWidth: number
}

function modifierFromName(name: string): number | null {
  const match = /flowrate_(m?)(\d+)/i.exec(name)
  if (!match) return null
  return (match[1] ? -1 : 1) * Number(match[2])
}

/** Slic3r Flow::mm3_per_mm for a rectangular extrusion with rounded corners. */
function flowMm3PerMm(width: number, height: number): number {
  return width * height - height * height * (1 - Math.PI / 4)
}

function metadata(objectId: string, values: Record<string, string>): string {
  const rows = Object.entries(values).map(([key, value]) =>
    `    <metadata key="${key}" value="${value}"/>`).join('\n')
  return `  <object id="${objectId}">\n${rows}\n  </object>`
}

interface Box {
  x0: number
  x1: number
  y0: number
  y1: number
  z0: number
  z1: number
}

const DIGIT_SEGMENTS: Record<string, string> = {
  '0': 'ABCDEF', '1': 'BC', '2': 'ABGED', '3': 'ABGCD', '4': 'FGBC',
  '5': 'AFGCD', '6': 'AFGECD', '7': 'ABC', '8': 'ABCDEFG', '9': 'ABCDFG'
}

function textBoxes(text: string, centerX: number, centerY: number, z0: number): Box[] {
  const width = 3.2
  const height = 5
  const gap = 1.5
  const thickness = 0.8
  const depth = 0.8
  const total = text.length * (width + gap) - gap
  const startX = centerX - total / 2
  const bottom = centerY - height / 2
  const boxes: Box[] = []
  const horizontal = (x: number, y: number): void => {
    boxes.push({ x0: x, x1: x + width, y0: y - thickness / 2, y1: y + thickness / 2, z0, z1: z0 + depth })
  }
  const vertical = (x: number, y: number): void => {
    boxes.push({ x0: x - thickness / 2, x1: x + thickness / 2, y0: y, y1: y + height / 2, z0, z1: z0 + depth })
  }
  for (let index = 0; index < text.length; index += 1) {
    const x = startX + index * (width + gap)
    const character = text[index]
    if (character === '+') {
      horizontal(x, bottom + height / 2)
      boxes.push({ x0: x + width / 2 - thickness / 2, x1: x + width / 2 + thickness / 2, y0: bottom, y1: bottom + height, z0, z1: z0 + depth })
    } else if (character === '-') {
      horizontal(x, bottom + height / 2)
    } else {
      const segments = DIGIT_SEGMENTS[character] ?? ''
      if (segments.includes('A')) horizontal(x, bottom + height)
      if (segments.includes('B')) vertical(x + width, bottom + height / 2)
      if (segments.includes('C')) vertical(x + width, bottom)
      if (segments.includes('D')) horizontal(x, bottom)
      if (segments.includes('E')) vertical(x, bottom)
      if (segments.includes('F')) vertical(x, bottom + height / 2)
      if (segments.includes('G')) horizontal(x, bottom + height / 2)
    }
  }
  return boxes
}

function appendNumberGeometry(objectXml: string, modifier: number): string {
  const vertexMatches = [...objectXml.matchAll(/<vertex\b[^>]*\bx="([^"]+)"[^>]*\by="([^"]+)"[^>]*\bz="([^"]+)"/g)]
  if (vertexMatches.length === 0) return objectXml
  const xs = vertexMatches.map((match) => Number(match[1]))
  const ys = vertexMatches.map((match) => Number(match[2]))
  const zs = vertexMatches.map((match) => Number(match[3]))
  const minX = Math.min(...xs), maxX = Math.max(...xs)
  const minY = Math.min(...ys), maxY = Math.max(...ys)
  const topZ = Math.max(...zs)
  const boxes = textBoxes(`${modifier > 0 ? '+' : ''}${modifier}`, (minX + maxX) / 2, (minY + maxY) / 2, topZ)
  const base = vertexMatches.length
  const vertices: string[] = []
  const triangles: string[] = []
  boxes.forEach((box, boxIndex) => {
    const index = base + boxIndex * 8
    const points: Array<[number, number, number]> = [
      [box.x0, box.y0, box.z0], [box.x1, box.y0, box.z0], [box.x1, box.y1, box.z0], [box.x0, box.y1, box.z0],
      [box.x0, box.y0, box.z1], [box.x1, box.y0, box.z1], [box.x1, box.y1, box.z1], [box.x0, box.y1, box.z1]
    ]
    for (const [x, y, z] of points) vertices.push(`<vertex x="${x.toFixed(4)}" y="${y.toFixed(4)}" z="${z.toFixed(4)}"/>`)
    const faces = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]]
    for (const [a, b, c] of faces) triangles.push(`<triangle v1="${index + a}" v2="${index + b}" v3="${index + c}"/>`)
  })
  let result = objectXml.replace('</vertices>', `${vertices.join('')}</vertices>`)
  result = result.replace('</triangles>', `${triangles.join('')}</triangles>`)
  return result
}

export async function buildNativeFlowProject(options: NativeFlowOptions): Promise<NativeFlowProject> {
  const archive = unzipSync(new Uint8Array(await readFile(options.sourcePath)))
  const modelEntry = archive['3D/3dmodel.model']
  if (!modelEntry) throw new Error('В тесте Flow Ratio нет 3D/3dmodel.model.')
  let model = strFromU8(modelEntry)

  const objects: NativeFlowObject[] = []
  const objectPattern = /<object\b[^>]*\bid="([^"]+)"[^>]*\bname="([^"]+)"[^>]*>/g
  for (const match of model.matchAll(objectPattern)) {
    const modifier = modifierFromName(match[2])
    if (modifier !== null) objects.push({ id: match[1], name: match[2], modifierPercent: modifier })
  }
  if (objects.length === 0) throw new Error('В тесте Flow Ratio не найдены блоки flowrate_*.')

  const nozzle = options.nozzleDiameter
  const layerHeight = nozzle / 2
  const firstLayerHeight = Math.max(options.initialLayerHeight, layerHeight)
  const sourceHeight = 2
  const zScale = (firstLayerHeight + 6 * layerHeight) / sourceHeight
  const lineWidth = nozzle * 1.2
  const mm3PerMm = flowMm3PerMm(lineWidth, layerHeight)
  const maxInfillSpeed = options.filamentMaxVolumetricSpeed / (mm3PerMm * 1.2)
  const internalSolidSpeed = Math.floor(Math.min(options.internalSolidInfillSpeed, maxInfillSpeed))
  const topSurfaceSpeed = Math.floor(Math.min(options.topSurfaceSpeed, maxInfillSpeed))

  model = model.replace(/(<vertex\b[^>]*\bz=")([^"]+)(")/g, (_all, prefix: string, value: string, suffix: string) => {
    const scaled = Number(value) * zScale
    return `${prefix}${scaled.toFixed(6)}${suffix}`
  })

  for (const object of objects) {
    const pattern = new RegExp(`<object\\b[^>]*\\bid="${object.id}"[\\s\\S]*?</object>`)
    model = model.replace(pattern, (xml) => appendNumberGeometry(xml, object.modifierPercent))
  }

  const config = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<config>',
    ...objects.map((object) => metadata(object.id, {
      name: object.name,
      print_flow_ratio: (1 + object.modifierPercent / 100).toFixed(6)
    })),
    '</config>'
  ].join('\n')

  archive['3D/3dmodel.model'] = strToU8(model)
  archive['Metadata/model_settings.config'] = strToU8(config)
  archive['Metadata/project_settings.config'] = strToU8(JSON.stringify(options.projectSettings, null, 1))
  await writeFile(options.outputPath, zipSync(archive, { level: 6 }))

  return {
    path: options.outputPath,
    objects,
    layerHeight,
    initialLayerHeight: firstLayerHeight,
    zScale,
    lineWidth
  }
}

