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

export async function buildNativeFlowProject(options: NativeFlowOptions): Promise<NativeFlowProject> {
  const archive = unzipSync(new Uint8Array(await readFile(options.sourcePath)))
  const modelEntry = archive['3D/3dmodel.model']
  if (!modelEntry) throw new Error('Р’ С‚РµСЃС‚Рµ Flow Ratio РЅРµС‚ 3D/3dmodel.model.')
  let model = strFromU8(modelEntry)

  const objects: NativeFlowObject[] = []
  const objectPattern = /<object\b[^>]*\bid="([^"]+)"[^>]*\bname="([^"]+)"[^>]*>/g
  for (const match of model.matchAll(objectPattern)) {
    const modifier = modifierFromName(match[2])
    if (modifier !== null) objects.push({ id: match[1], name: match[2], modifierPercent: modifier })
  }
  if (objects.length === 0) throw new Error('Р’ С‚РµСЃС‚Рµ Flow Ratio РЅРµ РЅР°Р№РґРµРЅС‹ Р±Р»РѕРєРё flowrate_*.')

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

