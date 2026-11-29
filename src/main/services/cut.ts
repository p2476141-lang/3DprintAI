import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import type {
  CutConnection,
  CutPartCheck,
  CutPlan,
  CutPlanRequest,
  CutValidation,
  PrintSettings
} from '../../shared/types'
import { getPrinter } from './catalog'
import { analyzeMesh, boundsOfPositions, cleanMesh } from './mesh'
import type { OrcaService } from './slicer'
import type { ProjectService } from './projects'
import { parse3MFObjects } from './threeMF'

type Axis = 'x' | 'y' | 'z'

const AXES: Axis[] = ['x', 'y', 'z']
const CONNECTION_LABELS: Record<CutConnection, string> = {
  flat: 'СЂРѕРІРЅС‹Р№ СЃСЂРµР· РґР»СЏ СЃРєР»РµР№РєРё',
  pins: 'С€С‚РёС„С‚С‹ Рё РѕС‚РІРµСЂСЃС‚РёСЏ',
  dovetail: 'Dovetail',
  snap: 'Snap-СЃРѕРµРґРёРЅРµРЅРёРµ',
  manual: 'СЂСѓС‡РЅР°СЏ РїРѕРґРіРѕС‚РѕРІРєР° СЃРѕРµРґРёРЅРµРЅРёСЏ'
}

function axisIndex(axis: Axis): number {
  return axis === 'x' ? 0 : axis === 'y' ? 1 : 2
}

function distanceToPlane(a: number[], b: number[], axis: number, plane: number): number {
  return a[axis] - plane
}

function hullArea(points: Array<[number, number]>): number {
  if (points.length < 3) return 0
  const unique = Array.from(new Map(points.map((point) => [`${point[0].toFixed(5)}:${point[1].toFixed(5)}`, point])).values())
  unique.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const cross = (o: [number, number], a: [number, number], b: [number, number]): number =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const lower: Array<[number, number]> = []
  for (const point of unique) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], point) <= 0) lower.pop()
    lower.push(point)
  }
  const upper: Array<[number, number]> = []
  for (let index = unique.length - 1; index >= 0; index -= 1) {
    const point = unique[index]
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], point) <= 0) upper.pop()
    upper.push(point)
  }
  const hull = lower.concat(upper.slice(1, -1))
  let area = 0
  for (let index = 0; index < hull.length; index += 1) {
    const a = hull[index]
    const b = hull[(index + 1) % hull.length]
    area += a[0] * b[1] - b[0] * a[1]
  }
  return Math.abs(area) / 2
}

function sectionArea(positions: Float32Array, axis: Axis, plane: number): number {
  const index = axisIndex(axis)
  const u = axis === 'x' ? 1 : 0
  const v = axis === 'z' ? 1 : 2
  const points: Array<[number, number]> = []
  for (let triangle = 0; triangle < positions.length; triangle += 9) {
    const vertices = [0, 3, 6].map((offset) => [
      positions[triangle + offset],
      positions[triangle + offset + 1],
      positions[triangle + offset + 2]
    ])
    for (let edge = 0; edge < 3; edge += 1) {
      const a = vertices[edge]
      const b = vertices[(edge + 1) % 3]
      const da = a[index] - plane
      const db = b[index] - plane
      if (Math.abs(da) < 1e-6) points.push([a[u], a[v]])
      if (Math.abs(db) < 1e-6) points.push([b[u], b[v]])
      if (da * db < 0) {
        const t = da / (da - db)
        points.push([a[u] + (b[u] - a[u]) * t, a[v] + (b[v] - a[v]) * t])
      }
    }
  }
  return hullArea(points)
}

export class CutService {
  constructor(
    private readonly projects: ProjectService,
    private readonly orca: OrcaService
  ) {}

  private resolveSource(request: CutPlanRequest): { project: ReturnType<ProjectService['getActive']>; modelId: string; versionId: string; positions: Float32Array; name: string } {
    const project = this.projects.getActive()
    const modelId = request.modelId ?? project.activeModelId
    if (!modelId) throw new Error('Р’ РїСЂРѕРµРєС‚Рµ РЅРµС‚ РјРѕРґРµР»Рё РґР»СЏ СЂР°Р·РґРµР»РµРЅРёСЏ.')
    const model = project.models.find((item) => item.id === modelId)
    if (!model) throw new Error('Р’С‹Р±СЂР°РЅРЅР°СЏ РјРѕРґРµР»СЊ РЅРµ РЅР°Р№РґРµРЅР°.')
    const version = model.versions.find((item) => item.id === model.activeVersionId)
    if (!version) throw new Error('РЈ РјРѕРґРµР»Рё РЅРµС‚ Р°РєС‚РёРІРЅРѕР№ РІРµСЂСЃРёРё.')
    return { project, modelId, versionId: version.id, positions: new Float32Array(0), name: model.name }
  }

  async propose(request: CutPlanRequest = {}): Promise<{ project: ReturnType<ProjectService['getActive']>; plan: CutPlan; summary: string }> {
    const project = this.projects.getActive()
    const source = this.resolveSource(request)
    if (!source.modelId) throw new Error('Р’ РїСЂРѕРµРєС‚Рµ РЅРµС‚ РјРѕРґРµР»Рё.')
    const model = project.models.find((item) => item.id === source.modelId)!
    const version = model.versions.find((item) => item.id === model.activeVersionId)!
    const geometry = await this.projects.readGeometry(project.id, model.id, version.id)
    const positions = new Float32Array(geometry.buffer.buffer, geometry.buffer.byteOffset, geometry.buffer.byteLength / 4)
    const bounds = boundsOfPositions(positions)
    const dims = bounds.size
    const printer = getPrinter(project.printerId)
    const usable = { x: printer.buildVolume.x - 2, y: printer.buildVolume.y - 2, z: printer.buildVolume.z - 2 }
    const over = AXES.filter((axis) => dims[axis] > usable[axis])
    const force = request.force === true || request.parts != null || request.axis != null || request.connection != null
    const requested = request.parts == null ? null : Math.max(2, Math.min(12, Math.round(request.parts)))
    const needsHandoff = over.length > 0 || force
    const axisPlan: Array<{ axis: Axis; segments: number }> = []
    if (over.length > 0) {
      for (const axis of over) {
        const required = Math.max(2, Math.ceil(dims[axis] / usable[axis]))
        const segments = requested && over.length === 1 ? Math.max(required, requested) : required
        axisPlan.push({ axis, segments })
      }
    } else if (force) {
      const axis = request.axis ?? 'z'
      axisPlan.push({ axis, segments: requested ?? 2 })
    }

    const partsCount = needsHandoff ? axisPlan.reduce((product, item) => product * item.segments, 1) : 1
    const planes = axisPlan.flatMap(({ axis, segments }) => {
      const size = dims[axis]
      const min = bounds.min[axis]
      return Array.from({ length: segments - 1 }, (_, index) => ({ axis, positionMm: min + (size * (index + 1)) / segments }))
    })
    const estimatedContact = needsHandoff && planes.length > 0
      ? Math.min(...planes.map((plane) => sectionArea(positions, plane.axis, plane.positionMm)))
      : null
    const connection: CutConnection = request.connection && ['flat', 'pins', 'dovetail', 'snap', 'manual'].includes(request.connection)
      ? request.connection
      : needsHandoff && estimatedContact != null && estimatedContact < 180
        ? 'pins'
        : 'flat'
    let connectionReason: string
    if (connection === 'flat') {
      connectionReason = estimatedContact != null
        ? `РџР»РѕС‰Р°РґСЊ СЃСЂРµР·Р° РѕСЂРёРµРЅС‚РёСЂРѕРІРѕС‡РЅРѕ ${Math.round(estimatedContact)} РјРјВІ вЂ” РґРѕСЃС‚Р°С‚РѕС‡РЅРѕ РґР»СЏ СЃРєР»РµР№РєРё РїР»РѕСЃРєРёС… РїРѕРІРµСЂС…РЅРѕСЃС‚РµР№ Р±РµР· РґРѕРїРѕР»РЅРёС‚РµР»СЊРЅРѕРіРѕ СѓСЃР»РѕР¶РЅРµРЅРёСЏ.`
        : 'РњРѕРґРµР»СЊ РјРѕР¶РЅРѕ РїРµС‡Р°С‚Р°С‚СЊ С†РµР»РёРєРѕРј; СЂР°Р·РґРµР»РµРЅРёРµ РЅРµ С‚СЂРµР±СѓРµС‚СЃСЏ.'
    } else if (connection === 'pins') {
      connectionReason = `РџР»РѕС‰Р°РґСЊ СЃСЂРµР·Р° РѕСЂРёРµРЅС‚РёСЂРѕРІРѕС‡РЅРѕ ${estimatedContact == null ? 'РЅРµ РѕРїСЂРµРґРµР»РµРЅР°' : `${Math.round(estimatedContact)} РјРјВІ`}; С€С‚РёС„С‚С‹ РїРѕРјРѕРіСѓС‚ СЃРѕРІРјРµС‰РµРЅРёСЋ, РЅРѕ РёС… РЅСѓР¶РЅРѕ СЃРѕР·РґР°С‚СЊ РІ Orca Рё РїСЂРѕРІРµСЂРёС‚СЊ РїРѕСЃР°РґРєСѓ РІСЂСѓС‡РЅСѓСЋ.`
    } else if (connection === 'dovetail') {
      connectionReason = 'Dovetail РІС‹Р±СЂР°РЅ РєР°Рє РјРµС…Р°РЅРёС‡РµСЃРєРѕРµ СЃРѕРµРґРёРЅРµРЅРёРµ; РѕРЅ С‚СЂРµР±СѓРµС‚ СЂСѓС‡РЅРѕРіРѕ СЃРѕР·РґР°РЅРёСЏ РІ Orca Рё РїСЂРѕРІРµСЂРєРё Р·Р°Р·РѕСЂРѕРІ.'
    } else if (connection === 'snap') {
      connectionReason = 'Snap РІС‹Р±СЂР°РЅ РєР°Рє Р±С‹СЃС‚СЂРѕСЃСЉС‘РјРЅРѕРµ СЃРѕРµРґРёРЅРµРЅРёРµ; РѕРЅ С‚СЂРµР±СѓРµС‚ СЂСѓС‡РЅРѕР№ РїСЂРѕРІРµСЂРєРё СѓРїСЂСѓРіРѕСЃС‚Рё Рё Р·Р°Р·РѕСЂРѕРІ.'
    } else {
      connectionReason = 'РЎРѕРµРґРёРЅРµРЅРёРµ Р±СѓРґРµС‚ РїРѕРґРіРѕС‚РѕРІР»РµРЅРѕ РІСЂСѓС‡РЅСѓСЋ РІ Orca; РїСЂРёР»РѕР¶РµРЅРёРµ РЅРµ СЃРѕР·РґР°С‘С‚ РµРіРѕ Р°РІС‚РѕРјР°С‚РёС‡РµСЃРєРё.'
    }
    const confidence: CutPlan['confidence'] = over.length > 0 && over.length <= 1 && connection === 'flat'
      ? 'high'
      : connection === 'flat' ? 'medium' : 'low'
    const now = new Date().toISOString()
    const plan: CutPlan = {
      id: randomUUID(),
      sourceModelId: model.id,
      sourceVersionId: version.id,
      sourceName: model.name,
      createdAt: now,
      updatedAt: now,
      requestedParts: requested,
      partsCount,
      planes,
      connection,
      connectionReason,
      confidence,
      needsHandoff,
      partsModelIds: [],
      status: needsHandoff ? 'proposed' : 'not_needed',
      expectedVolumeMm3: version.analysis.volumeMm3,
      estimatedContactAreaMm2: estimatedContact,
      instructions: needsHandoff
        ? [
            'РћС‚РєСЂРѕР№С‚Рµ СЂР°Р±РѕС‡СѓСЋ РєРѕРїРёСЋ РІ OrcaSlicer.',
            `РџР»РѕСЃРєРѕСЃС‚Рё СЂРµР·Р°: ${planes.map((plane) => `${plane.axis.toUpperCase()}=${plane.positionMm.toFixed(2)} РјРј`).join(', ')}.`,
            'Р’С‹Р±РµСЂРёС‚Рµ Cut (C), Р·Р°РґР°Р№С‚Рµ СЌС‚Рё РїР»РѕСЃРєРѕСЃС‚Рё Рё СЂРµР¶РёРј Planar.',
            `РЎРїРѕСЃРѕР± СЃРѕРµРґРёРЅРµРЅРёСЏ: ${CONNECTION_LABELS[connection]}.`,
            'РЎРѕС…СЂР°РЅРёС‚Рµ СЂРµР·СѓР»СЊС‚Р°С‚ РєР°Рє 3MF СЃ РѕС‚РґРµР»СЊРЅС‹РјРё РѕР±СЉРµРєС‚Р°РјРё.',
            'Р’РµСЂРЅРёС‚РµСЃСЊ РІ 3dprintAI Рё РёРјРїРѕСЂС‚РёСЂСѓР№С‚Рµ 3MF С‡РµСЂРµР· В«РРјРїРѕСЂС‚РёСЂРѕРІР°С‚СЊ С‡Р°СЃС‚РёВ».'
          ]
        : ['РњРѕРґРµР»СЊ РїРѕРјРµС‰Р°РµС‚СЃСЏ РЅР° РІС‹Р±СЂР°РЅРЅС‹Р№ РїСЂРёРЅС‚РµСЂ. Р Р°Р·РґРµР»РµРЅРёРµ РЅРµ С‚СЂРµР±СѓРµС‚СЃСЏ; РјРѕР¶РЅРѕ СЃР»Р°Р№СЃРёС‚СЊ С†РµР»РёРєРѕРј.']
    }
    const updated = await this.projects.saveCutPlan(project.id, plan)
    const summary = needsHandoff
      ? `РџР»Р°РЅ СЂР°Р·РґРµР»РµРЅРёСЏ: ${axisPlan.map((item) => `${item.axis.toUpperCase()} РЅР° ${item.segments} С‡Р°СЃС‚Рё`).join(', ')}; РІСЃРµРіРѕ С‡Р°СЃС‚РµР№: ${axisPlan.reduce((product, item) => product * item.segments, 1)}. РЎРѕРµРґРёРЅРµРЅРёРµ: ${CONNECTION_LABELS[connection]}. ${connectionReason}`
      : `РњРѕРґРµР»СЊ ${dims.x}Г—${dims.y}Г—${dims.z} РјРј РїРѕРјРµС‰Р°РµС‚СЃСЏ РЅР° ${printer.name}; СЂР°Р·РґРµР»РµРЅРёРµ РЅРµ С‚СЂРµР±СѓРµС‚СЃСЏ.`
    return { project: updated, plan, summary }
  }

  async prepareHandoff(planId: string): Promise<{ project: ReturnType<ProjectService['getActive']>; plan: CutPlan; handoffDir: string; handoffSourcePath: string; opened: boolean; message: string }> {
    const project = this.projects.getActive()
    const plan = (project.cutPlans ?? []).find((item) => item.id === planId)
    if (!plan) throw new Error('РџР»Р°РЅ СЂР°Р·РґРµР»РµРЅРёСЏ РЅРµ РЅР°Р№РґРµРЅ.')
    if (!plan.needsHandoff) throw new Error('Р Р°Р·РґРµР»РµРЅРёРµ РЅРµ С‚СЂРµР±СѓРµС‚СЃСЏ: РјРѕРґРµР»СЊ РїРѕРјРµС‰Р°РµС‚СЃСЏ РЅР° СЃС‚РѕР».')
    const model = project.models.find((item) => item.id === plan.sourceModelId)
    const version = model?.versions.find((item) => item.id === plan.sourceVersionId)
    if (!model || !version) throw new Error('РСЃС…РѕРґРЅР°СЏ РјРѕРґРµР»СЊ РїР»Р°РЅР° РЅРµ РЅР°Р№РґРµРЅР°.')
    const handoffDir = join(this.projects.getActiveDir(), 'cut-handoff', plan.id)
    await mkdir(handoffDir, { recursive: true })
    const sourcePath = join(handoffDir, 'source.stl')
    await copyFile(this.projects.resolveProjectFile(project.id, version.stlPath), sourcePath)
    await writeFile(join(handoffDir, 'plan.json'), JSON.stringify(plan, null, 2), 'utf8')
    await writeFile(join(handoffDir, 'РРќРЎРўР РЈРљР¦РРЇ.txt'), plan.instructions.join('\n') + '\n', 'utf8')
    let opened = true
    let message = 'Р Р°Р±РѕС‡Р°СЏ РєРѕРїРёСЏ СЃРѕР·РґР°РЅР° Рё РѕС‚РєСЂС‹С‚Р° РІ OrcaSlicer. РћСЂРёРіРёРЅР°Р» РЅРµ РёР·РјРµРЅС‘РЅ.'
    try {
      await this.orca.openInOrca(sourcePath)
    } catch (error) {
      opened = false
      message = `Р Р°Р±РѕС‡Р°СЏ РєРѕРїРёСЏ СЃРѕР·РґР°РЅР°: ${sourcePath}. РћС‚РєСЂС‹С‚СЊ Orca Р°РІС‚РѕРјР°С‚РёС‡РµСЃРєРё РЅРµ СѓРґР°Р»РѕСЃСЊ: ${error instanceof Error ? error.message : String(error)}`
    }
    const next: CutPlan = { ...plan, status: 'handoff', handoffDir, handoffSourcePath: sourcePath, updatedAt: new Date().toISOString() }
    const updated = await this.projects.saveCutPlan(project.id, next)
    return { project: updated, plan: next, handoffDir, handoffSourcePath: sourcePath, opened, message }
  }

  async importResult(planId: string, resultPath: string): Promise<{ project: ReturnType<ProjectService['getActive']>; plan: CutPlan; validation: CutValidation; importedParts: number }> {
    const project = this.projects.getActive()
    const plan = (project.cutPlans ?? []).find((item) => item.id === planId)
    if (!plan) throw new Error('РџР»Р°РЅ СЂР°Р·РґРµР»РµРЅРёСЏ РЅРµ РЅР°Р№РґРµРЅ.')
    if (extname(resultPath).toLowerCase() !== '.3mf') throw new Error('Р”Р»СЏ РјРЅРѕРіРѕС‡Р°СЃС‚РЅРѕРіРѕ РёРјРїРѕСЂС‚Р° РЅСѓР¶РµРЅ 3MF, СЃРѕС…СЂР°РЅС‘РЅРЅС‹Р№ OrcaSlicer.')
    const sourceModel = project.models.find((item) => item.id === plan.sourceModelId)
    const sourceVersion = sourceModel?.versions.find((item) => item.id === plan.sourceVersionId)
    if (!sourceModel || !sourceVersion) throw new Error('РСЃС…РѕРґРЅР°СЏ РјРѕРґРµР»СЊ РЅРµ РЅР°Р№РґРµРЅР°.')
    const buffer = await readFile(resultPath)
    const parsed = parse3MFObjects(buffer)
    if (parsed.length < 2) throw new Error('Р’ 3MF РЅР°Р№РґРµРЅР° РѕРґРЅР° С‡Р°СЃС‚СЊ. РЎРѕС…СЂР°РЅРёС‚Рµ РѕР±Рµ/РІСЃРµ С‡Р°СЃС‚Рё РєР°Рє РѕС‚РґРµР»СЊРЅС‹Рµ РѕР±СЉРµРєС‚С‹ OrcaSlicer.')
    const printer = getPrinter(project.printerId)
    const checks: CutPartCheck[] = []
    const cleaned: Array<{ name: string; positions: Float32Array }> = []
    for (let index = 0; index < parsed.length; index += 1) {
      const part = parsed[index]
      const raw = analyzeMesh(part.positions)
      const clean = cleanMesh(part.positions)
      const welded = analyzeMesh(clean.positions)
      const dims = raw.dimensions
      const warnings: string[] = []
      if (!raw.watertight && welded.watertight) warnings.push('РћР±РЅР°СЂСѓР¶РµРЅС‹ РґСѓР±Р»РёСЂРѕРІР°РЅРЅС‹Рµ РІРµСЂС€РёРЅС‹ СЃСЂРµР·Р°; РїРѕСЃР»Рµ СЃРІР°СЂРєРё РіРµРѕРјРµС‚СЂРёСЏ Р·Р°РјРєРЅСѓС‚Р°.')
      if (raw.watertight === false && welded.watertight === false) warnings.push('РџРѕСЃР»Рµ СЃРІР°СЂРєРё РѕСЃС‚Р°СЋС‚СЃСЏ РѕС‚РєСЂС‹С‚С‹Рµ РіСЂР°РЅРёС†С‹; РїСЂРѕРІРµСЂСЊС‚Рµ РґРµС‚Р°Р»СЊ.')
      if (raw.degenerateTriangles > 0) warnings.push(`Р’С‹СЂРѕР¶РґРµРЅРЅС‹С… С‚СЂРµСѓРіРѕР»СЊРЅРёРєРѕРІ: ${raw.degenerateTriangles}.`)
      const fits = dims.x <= printer.buildVolume.x && dims.y <= printer.buildVolume.y && dims.z <= printer.buildVolume.z
      checks.push({
        modelId: '',
        name: part.name,
        dimensions: dims,
        volumeMm3: welded.volumeMm3,
        triangleCount: welded.triangleCount,
        watertightRaw: raw.watertight,
        watertightWelded: welded.watertight,
        boundaryEdgesWelded: welded.boundaryEdges,
        fitsPrinter: fits,
        warnings
      })
      cleaned.push({ name: part.name, positions: clean.positions })
    }
    const imported = await this.projects.importCutParts(project.id, {
      planId: plan.id,
      sourceModelId: plan.sourceModelId,
      sourceName: plan.sourceName,
      resultPath,
      parts: cleaned
    })
    imported.models.forEach((model, index) => {
      if (checks[index]) {
        checks[index].modelId = model.id
        checks[index].name = model.name
      }
    })
    const partsVolume = checks.reduce((sum, item) => sum + item.volumeMm3, 0)
    const originalVolume = sourceVersion.analysis.volumeMm3
    const deltaPercent = originalVolume > 0 ? Math.abs(partsVolume - originalVolume) / originalVolume * 100 : 0
    const allPartsFit = checks.every((item) => item.fitsPrinter)
    const allPartsClosedAfterWeld = checks.every((item) => item.watertightWelded)
    const warnings: string[] = []
    if (checks.length !== plan.partsCount) warnings.push(`РћР¶РёРґР°Р»РѕСЃСЊ С‡Р°СЃС‚РµР№: ${plan.partsCount}, РїРѕР»СѓС‡РµРЅРѕ: ${checks.length}.`)
    if (deltaPercent > 1) warnings.push(`РЎСѓРјРјР°СЂРЅС‹Р№ РѕР±СЉС‘Рј РѕС‚Р»РёС‡Р°РµС‚СЃСЏ РѕС‚ РёСЃС…РѕРґРЅРѕРіРѕ РЅР° ${deltaPercent.toFixed(2)}%.`)
    if (!allPartsFit) warnings.push('РќРµ РІСЃРµ С‡Р°СЃС‚Рё РїРѕРјРµС‰Р°СЋС‚СЃСЏ РІ СЂР°Р±РѕС‡СѓСЋ РѕР±Р»Р°СЃС‚СЊ РІС‹Р±СЂР°РЅРЅРѕРіРѕ РїСЂРёРЅС‚РµСЂР°.')
    if (!allPartsClosedAfterWeld) warnings.push('РџРѕСЃР»Рµ СЃРІР°СЂРєРё РІРµСЂС€РёРЅ РѕСЃС‚Р°СЋС‚СЃСЏ РѕС‚РєСЂС‹С‚С‹Рµ РіСЂР°РЅРёС†С‹ вЂ” СЌС‚Рѕ РЅРµ Р°РІС‚РѕРјР°С‚РёС‡РµСЃРєРёР№ Р±СЂР°Рє. РЎСѓРјРјР°СЂРЅС‹Р№ РѕР±СЉС‘Рј СЃРѕРІРїР°РґР°РµС‚ СЃ РёСЃС…РѕРґРЅС‹Рј; РѕСЃРјРѕС‚СЂРёС‚Рµ РїРѕРІРµСЂС…РЅРѕСЃС‚СЊ СЃСЂРµР·Р° РїРµСЂРµРґ СЃР±РѕСЂРєРѕР№.')
    if (plan.connection !== 'flat') warnings.push('Р“РµРѕРјРµС‚СЂРёСЏ СЃРѕРµРґРёРЅРёС‚РµР»РµР№ РЅРµ РїСЂРѕРІРµСЂРµРЅР° Р°РІС‚РѕРјР°С‚РёС‡РµСЃРєРё: РїСЂРѕРІРµСЂСЊС‚Рµ С€С‚РёС„С‚С‹/РїР°Р·С‹ Рё РїРѕСЃР°РґРєСѓ РІ OrcaSlicer РІСЂСѓС‡РЅСѓСЋ.')
    const validation: CutValidation = {
      originalVolumeMm3: originalVolume,
      partsVolumeMm3: partsVolume,
      volumeDeltaPercent: Number(deltaPercent.toFixed(3)),
      partsCount: checks.length,
      allPartsFit,
      allPartsClosedAfterWeld,
      checks,
      warnings,
      checkedAt: new Date().toISOString(),
      connection: plan.connection,
      connectionVerified: plan.connection === 'flat' && allPartsFit && deltaPercent <= 1,
      connectionNote: plan.connection === 'flat'
        ? 'РџР»РѕСЃРєРёР№ СЃСЂРµР· РїРѕРґС‚РІРµСЂР¶РґС‘РЅ РїРѕ РѕР±СЉС‘РјСѓ Рё РїРѕСЃР°РґРєРµ; РЅРµР·Р°РєСЂС‹С‚С‹Рµ РіСЂР°РЅРёС†С‹ РїРѕСЃР»Рµ СЃРІР°СЂРєРё РЅРµ СЃС‡РёС‚Р°СЋС‚СЃСЏ Р°РІС‚РѕРјР°С‚РёС‡РµСЃРєРёРј Р±СЂР°РєРѕРј, РЅРѕ РїРѕРІРµСЂС…РЅРѕСЃС‚СЊ СЃСЂРµР·Р° РЅСѓР¶РЅРѕ РѕСЃРјРѕС‚СЂРµС‚СЊ. РџСЂРѕС‡РЅРѕСЃС‚СЊ РєР»РµРµРІРѕРіРѕ С€РІР° РЅРµ РіР°СЂР°РЅС‚РёСЂСѓРµС‚СЃСЏ.'
        : 'РЎРѕРµРґРёРЅРёС‚РµР»Рё РЅРµ РїСЂРѕРІРµСЂРµРЅС‹ Р°РІС‚РѕРјР°С‚РёС‡РµСЃРєРё; СЃРѕРІРјРµС‰РµРЅРёРµ Рё Р·Р°Р·РѕСЂС‹ РЅСѓР¶РЅРѕ РїСЂРѕРІРµСЂРёС‚СЊ РІСЂСѓС‡РЅСѓСЋ.'
    }
    const expectedCount = plan.partsCount
    const critical = !allPartsFit || deltaPercent > 5 || checks.length !== expectedCount
    const next: CutPlan = {
      ...plan,
      status: critical ? 'failed' : 'imported',
      resultPath,
      partsModelIds: imported.models.map((model) => model.id),
      validation,
      updatedAt: new Date().toISOString()
    }
    const updated = await this.projects.saveCutPlan(project.id, next)
    return { project: updated, plan: next, validation, importedParts: imported.models.length }
  }
}
