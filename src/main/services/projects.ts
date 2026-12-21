import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import type {
  ChatAttachment,
  ChatMessage,
  CutPlan,
  ModelRecord,
  ModelVersion,
  PrintJob,
  PrintSettings,
  ProjectPlate,
  ProjectState,
  ProjectSummary,
  SliceRecord
} from '../../shared/types'
import { DEFAULT_PRINT_SETTINGS, getMaterial, getPrinter, MATERIALS, PRINTERS } from './catalog'
import { repairMojibake } from './textRepair'
import { analyzeMesh, boundsOfPositions, cleanMesh, meshToBinarySTL, parseSTL, sha256Buffer, transformMesh, triangleCountFromPositions } from './mesh'
import { parse3MF, parse3MFMaterialInfo, parse3MFWithExtruders, parseEmbeddedSettings } from './threeMF'

interface ProjectFile extends ProjectState {}

export interface ImportedModel {
  project: ProjectState
  model: ModelRecord
}

function now(): string {
  return new Date().toISOString()
}

function safeSegment(value: string): string {
  return value.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim().slice(0, 100) || 'project'
}

export class ProjectService {
  private active: ProjectState | null = null
  private activeId: string | null = null
  private readonly projectsDir: string

  constructor(
    private readonly root: string,
    private readonly resourcesRoot: string,
    private readonly getPreferredProjectId: () => string | null,
    private readonly setPreferredProjectId: (id: string | null) => Promise<void>
  ) {
    this.projectsDir = join(root, 'projects')
  }

  async initialize(): Promise<ProjectState> {
    await mkdir(this.projectsDir, { recursive: true })
    const available = await this.listProjects()
    let preferred = this.getPreferredProjectId()
    if (preferred && !available.some((p) => p.id === preferred)) preferred = null
    if (!preferred) preferred = available[0]?.id ?? null
    if (!preferred) {
      const seedSample = process.env.DSH_3DPRINT_SEED_SAMPLE_PROJECT === '1'
      const created = await this.createProject(seedSample ? 'Мой первый проект' : 'Новый проект')
      if (seedSample) await this.importModel(created.id, this.samplePath())
      await this.setPreferredProjectId(created.id)
      return this.requireActive()
    }
    await this.openProject(preferred)
    return this.requireActive()
  }

  async listProjects(): Promise<ProjectSummary[]> {
    let entries: string[] = []
    try {
      entries = await readdir(this.projectsDir)
    } catch {
      return []
    }
    const summaries: ProjectSummary[] = []
    for (const entry of entries) {
      if (entry.startsWith('.') || entry.startsWith('trash-')) continue
      const file = join(this.projectsDir, entry, 'project.json')
      try {
        const project: ProjectFile = JSON.parse(await readFile(file, 'utf8'))
        const model = project.models.find((m) => m.id === project.activeModelId)
        summaries.push({
          id: project.id,
          name: project.name,
          modelName: model?.name ?? null,
          updatedAt: project.updatedAt,
          sliceCount: project.slices.length
        })
      } catch {
        // Ignore broken project folders; they are never presented as usable.
      }
    }
    summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return summaries
  }

  async createProject(name: string): Promise<ProjectState> {
    const id = randomUUID()
    const defaultMaterial = MATERIALS.find((material) => material.id === 'bambu-pla-basic-blue') ?? MATERIALS[0]
    const project: ProjectFile = {
      id,
      name: name.trim().slice(0, 80) || 'Новый проект',
      createdAt: now(),
      updatedAt: now(),
      models: [],
      activeModelId: null,
      printerId: PRINTERS[0].id,
      deviceId: null,
      materialId: defaultMaterial.id,
      materialColor: defaultMaterial.color,
      settings: { ...DEFAULT_PRINT_SETTINGS },
      slices: [],
      jobs: [],
      attachments: [],
      messages: []
    }
    await mkdir(this.projectDir(id), { recursive: true })
    await this.writeProject(project)
    this.active = project
    this.activeId = id
    await this.setPreferredProjectId(id)
    return structuredClone(project)
  }

  async switchProject(projectId: string): Promise<ProjectState> {
    return this.openProject(projectId)
  }

  async renameProject(projectId: string, name: string): Promise<ProjectState> {
    const project = await this.loadProject(projectId)
    project.name = name.trim().slice(0, 80) || project.name
    project.updatedAt = now()
    await this.writeProject(project)
    if (this.activeId === projectId) this.active = project
    return structuredClone(project)
  }

  async deleteProject(projectId: string): Promise<ProjectState> {
    const summaries = await this.listProjects()
    if (summaries.length <= 1) throw new Error('Нельзя удалить единственный проект.')
    if (this.activeId === projectId) {
      const fallback = summaries.find((p) => p.id !== projectId)
      if (fallback) await this.openProject(fallback.id)
    }
    const dir = this.projectDir(projectId)
    const trash = join(this.projectsDir, `trash-${Date.now()}-${safeSegment(projectId)}`)
    await rename(dir, trash)
    return this.requireActive()
  }

  async openProject(projectId: string): Promise<ProjectState> {
    const project = await this.loadProject(projectId)
    this.active = project
    this.activeId = projectId
    await this.setPreferredProjectId(projectId)
    return structuredClone(project)
  }

  async reloadActive(): Promise<ProjectState> {
    if (!this.activeId) return this.initialize()
    return this.openProject(this.activeId)
  }

  getActive(): ProjectState {
    return this.requireActive()
  }

  getActiveId(): string | null {
    return this.activeId
  }

  getActiveDir(): string {
    return this.projectDir(this.requireActive().id)
  }

  async save(project: ProjectState): Promise<ProjectState> {
    project.updatedAt = now()
    await this.writeProject(project)
    if (this.activeId === project.id) this.active = structuredClone(project)
    return structuredClone(project)
  }

  async importModel(projectId: string, sourcePath: string, name?: string): Promise<ImportedModel> {
    const project = await this.loadProject(projectId)
    const statInfo = await stat(sourcePath)
    if (!statInfo.isFile()) throw new Error('Выбранный путь не является файлом.')
    const maxImportBytes = 500 * 1024 * 1024
    if (statInfo.size > maxImportBytes) {
      const fileMb = Math.round(statInfo.size / 1024 / 1024)
      throw new Error(`Файл ${fileMb} МБ больше допустимых 500 МБ. Уменьшите модель перед импортом — например, упростите сетку в OrcaSlicer или Bambu Studio.`)
    }
    const ext = extname(sourcePath).toLowerCase()
    if (ext !== '.stl' && ext !== '.3mf') throw new Error('3dprintAI поддерживает STL и 3MF.')
    const buffer = await readFile(sourcePath)
    let positions: Float32Array
    let triangleExtruders: Uint8Array | null = null
    try {
      if (ext === '.3mf') {
        const parsed = parse3MFWithExtruders(buffer)
        positions = parsed.positions
        triangleExtruders = parsed.extruders
      } else {
        positions = parseSTL(buffer)
      }
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : 'Не удалось разобрать модель.')
    }
    if (positions.length < 9) throw new Error('В модели нет ни одного треугольника.')
    const printer = getPrinter(project.printerId)
    positions = transformMesh(positions, {
      dropToBed: true,
      centerXY: true,
      centerXYTarget: { x: printer.buildVolume.x / 2, y: printer.buildVolume.y / 2 }
    })
    const modelId = randomUUID()
    const modelName = (name?.trim() || basename(sourcePath)).slice(0, 120)
    const modelDir = join(this.projectDir(projectId), 'models', modelId, 'v1')
    await mkdir(modelDir, { recursive: true })
    const copyPath = join(modelDir, `source${ext}`)
    await writeFile(copyPath, buffer)
    const version = await this.createVersionFiles(project, modelId, 1, positions, 'Исходная модель', ext)
    version.sourcePath = this.rel(project.id, copyPath)
    if (ext === '.3mf') {
      let paintMaxExtruder = 0
      if (triangleExtruders) {
        for (let i = 0; i < triangleExtruders.length; i++) if (triangleExtruders[i] > paintMaxExtruder) paintMaxExtruder = triangleExtruders[i]
      }
      version.materials = parse3MFMaterialInfo(buffer, paintMaxExtruder)
      version.embeddedSettings = parseEmbeddedSettings(buffer)
      if (triangleExtruders && version.materials && version.materials.maxExtruder > 1
        && triangleExtruders.length === Math.floor(positions.length / 9)) {
        // A mesh that uses only one extruder is an ordinary single-colour model:
        // storing millions of identical extruder numbers would bloat project.json
        // (and every IPC update) for no benefit.
        let uniform = true
        for (let i = 1; i < triangleExtruders.length; i++) {
          if (triangleExtruders[i] !== triangleExtruders[0]) { uniform = false; break }
        }
        if (uniform) version.materials = undefined
        else version.triangleExtruders = Array.from(triangleExtruders)
      }
    }
    const model: ModelRecord = {
      id: modelId,
      name: modelName,
      format: ext === '.3mf' ? '3mf' : 'stl',
      createdAt: now(),
      versions: [version],
      activeVersionId: version.id
    }
    project.models.push(model)
    project.activeModelId = model.id
    // A new model invalidates the old plate layout: the user must re-pack.
    project.plates = undefined
    project.activePlateId = null
    project.updatedAt = now()
    await this.writeProject(project)
    if (this.activeId === project.id) this.active = structuredClone(project)
    return { project: structuredClone(project), model }
  }

  async addVersion(projectId: string, modelId: string, positions: Float32Array, label: string, inherit?: Pick<ModelVersion, 'materials' | 'triangleExtruders'>): Promise<ModelVersion> {
    const project = await this.loadProject(projectId)
    const model = project.models.find((m) => m.id === modelId)
    if (!model) throw new Error('Модель не найдена в проекте.')
    const nextVersion = Math.max(...model.versions.map((v) => v.version), 0) + 1
    const version = await this.createVersionFiles(project, modelId, nextVersion, positions, label, 'stl')
    // Translation / rotation / scaling keep triangle order, so multicolour
    // extruder assignments survive those operations.
    if (inherit?.materials) version.materials = structuredClone(inherit.materials)
    if (inherit?.triangleExtruders && inherit.triangleExtruders.length === Math.floor(positions.length / 9)) {
      version.triangleExtruders = [...inherit.triangleExtruders]
    }
    model.versions.push(version)
    model.activeVersionId = version.id
    // Geometry changed, so the previous plate layout is stale.
    project.plates = undefined
    project.activePlateId = null
    project.updatedAt = now()
    await this.writeProject(project)
    if (this.activeId === project.id) this.active = structuredClone(project)
    return version
  }

  /** Point a version to another source file (e.g. transformed multicolour 3MF). */
  async setVersionSourcePath(projectId: string, modelId: string, versionId: string, sourcePath: string): Promise<void> {
    const project = await this.loadProject(projectId)
    const model = project.models.find((m) => m.id === modelId)
    const version = model?.versions.find((v) => v.id === versionId)
    if (!model || !version) throw new Error('Версия модели не найдена.')
    version.sourcePath = sourcePath
    project.updatedAt = now()
    await this.writeProject(project)
    if (this.activeId === project.id) this.active = structuredClone(project)
  }

  private async createVersionFiles(project: ProjectFile, modelId: string, versionNumber: number, positions: Float32Array, label: string, sourceFormat: string): Promise<ModelVersion> {
    const dir = join(this.projectDir(project.id), 'models', modelId, `v${versionNumber}`)
    await mkdir(dir, { recursive: true })
    const meshPath = join(dir, 'mesh.f32')
    const stlPath = join(dir, 'model.stl')
    await writeFile(meshPath, Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength))
    const stl = meshToBinarySTL(positions, `${project.name}-${modelId}`)
    await writeFile(stlPath, stl)
    const analysis = analyzeMesh(positions)
    const version: ModelVersion = {
      id: randomUUID(),
      version: versionNumber,
      label,
      createdAt: now(),
      meshPath: this.rel(project.id, meshPath),
      stlPath: this.rel(project.id, stlPath),
      sourcePath: this.rel(project.id, join(dir, `source.${sourceFormat === '3mf' ? '3mf' : 'stl'}`)),
      sha256: sha256Buffer(Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength)),
      analysis
    }
    // Keep the exact imported source next to the generated mesh when it exists.
    return version
  }

  async saveCutPlan(projectId: string, plan: CutPlan): Promise<ProjectState> {
    const project = await this.loadProject(projectId)
    project.cutPlans = (project.cutPlans ?? []).filter((item) => item.id !== plan.id)
    project.cutPlans.push(plan)
    project.updatedAt = now()
    await this.writeProject(project)
    if (this.activeId === projectId) this.active = structuredClone(project)
    return structuredClone(project)
  }

  async importCutParts(projectId: string, input: {
    planId: string
    sourceModelId: string
    sourceName: string
    resultPath: string
    parts: Array<{ name: string; positions: Float32Array }>
  }): Promise<{ project: ProjectState; models: ModelRecord[] }> {
    const project = await this.loadProject(projectId)
    if (input.parts.length === 0) throw new Error('В результате разреза не найдено ни одной части.')
    const handoffDir = join(this.projectDir(projectId), 'cut-handoff', input.planId)
    await mkdir(handoffDir, { recursive: true })
    const resultCopy = join(handoffDir, 'result.3mf')
    await copyFile(input.resultPath, resultCopy)
    const imported: ModelRecord[] = []
    const combined = input.parts.reduce((box, part) => {
      const bounds = boundsOfPositions(part.positions)
      return {
        min: { x: Math.min(box.min.x, bounds.min.x), y: Math.min(box.min.y, bounds.min.y), z: Math.min(box.min.z, bounds.min.z) },
        max: { x: Math.max(box.max.x, bounds.max.x), y: Math.max(box.max.y, bounds.max.y), z: Math.max(box.max.z, bounds.max.z) }
      }
    }, { min: { x: Infinity, y: Infinity, z: Infinity }, max: { x: -Infinity, y: -Infinity, z: -Infinity } })
    const printer = getPrinter(project.printerId)
    const offsetX = printer.buildVolume.x / 2 - (combined.min.x + combined.max.x) / 2
    const offsetY = printer.buildVolume.y / 2 - (combined.min.y + combined.max.y) / 2
    for (let index = 0; index < input.parts.length; index += 1) {
      const part = input.parts[index]
      if (part.positions.length < 9) continue
      // Preserve the layout saved by Orca as one group; center the whole assembly, not each part independently.
      let positions = transformMesh(part.positions, { translate: { x: offsetX, y: offsetY, z: -combined.min.z }, dropToBed: false })
      positions = cleanMesh(positions).positions
      const modelId = randomUUID()
      const modelName = `${input.sourceName} — часть ${index + 1}`.slice(0, 120)
      const version = await this.createVersionFiles(project, modelId, 1, positions, 'Результат Cut', '3mf')
      version.sourcePath = this.rel(project.id, resultCopy)
      const model: ModelRecord = {
        id: modelId,
        name: modelName,
        format: '3mf',
        createdAt: now(),
        versions: [version],
        activeVersionId: version.id,
        partsGroupId: input.planId,
        sourceModelId: input.sourceModelId,
        partIndex: index
      }
      project.models.push(model)
      imported.push(model)
    }
    if (imported.length === 0) throw new Error('Все части оказались пустыми — импорт остановлен.')
    project.activeModelId = imported[0].id
    project.updatedAt = now()
    await this.writeProject(project)
    if (this.activeId === projectId) this.active = structuredClone(project)
    return { project: structuredClone(project), models: imported }
  }

  async deleteModel(projectId: string, modelId: string): Promise<ProjectState> {
    const project = await this.loadProject(projectId)
    project.models = project.models.filter((m) => m.id !== modelId)
    if (project.activeModelId === modelId) project.activeModelId = project.models[0]?.id ?? null
    project.plates = undefined
    project.activePlateId = null
    project.updatedAt = now()
    await this.writeProject(project)
    if (this.activeId === projectId) this.active = structuredClone(project)
    return structuredClone(project)
  }

  async renameModel(projectId: string, modelId: string, name: string): Promise<ProjectState> {
    const project = await this.loadProject(projectId)
    const model = project.models.find((m) => m.id === modelId)
    if (!model) throw new Error('Модель не найдена.')
    model.name = name.trim().slice(0, 120) || model.name
    project.updatedAt = now()
    await this.writeProject(project)
    if (this.activeId === projectId) this.active = structuredClone(project)
    return structuredClone(project)
  }

  async activateVersion(projectId: string, modelId: string, versionId: string): Promise<ProjectState> {
    const project = await this.loadProject(projectId)
    const model = project.models.find((m) => m.id === modelId)
    if (!model) throw new Error('Модель не найдена.')
    const version = model.versions.find((v) => v.id === versionId)
    if (!version) throw new Error('Версия не найдена.')
    model.activeVersionId = versionId
    project.activeModelId = modelId
    project.updatedAt = now()
    await this.writeProject(project)
    if (this.activeId === projectId) this.active = structuredClone(project)
    return structuredClone(project)
  }

  async setActiveModel(projectId: string, modelId: string): Promise<ProjectState> {
    const project = await this.loadProject(projectId)
    if (!project.models.some((model) => model.id === modelId)) throw new Error('Модель не найдена в проекте.')
    project.activeModelId = modelId
    project.updatedAt = now()
    await this.writeProject(project)
    if (this.activeId === projectId) this.active = structuredClone(project)
    return structuredClone(project)
  }

  async setPrinter(projectId: string, printerId: string): Promise<ProjectState> {
    getPrinter(printerId)
    const project = await this.loadProject(projectId)
    project.printerId = printerId
    project.updatedAt = now()
    await this.writeProject(project)
    if (this.activeId === projectId) this.active = structuredClone(project)
    return structuredClone(project)
  }

  async setDevice(projectId: string, deviceId: string, profileId: string, defaults?: { materialId?: string | null; settings?: PrintSettings | null; color?: string | null }): Promise<ProjectState> {
    getPrinter(profileId)
    const project = await this.loadProject(projectId)
    project.deviceId = deviceId
    project.printerId = profileId
    if (defaults?.materialId) {
      project.materialId = defaults.materialId
      project.materialColor = normalizeProjectColor(defaults.color) ?? getMaterial(defaults.materialId).color
    }
    if (defaults?.settings) project.settings = { ...project.settings, ...defaults.settings }
    project.updatedAt = now()
    await this.writeProject(project)
    if (this.activeId === projectId) this.active = structuredClone(project)
    return structuredClone(project)
  }

  async reconcileDevices(validIds: Set<string>): Promise<void> {
    const summaries = await this.listProjects()
    for (const summary of summaries) {
      try {
        const project = await this.loadProject(summary.id)
        if (!project.deviceId || validIds.has(project.deviceId)) continue
        project.deviceId = null
        project.updatedAt = now()
        await this.writeProject(project)
        if (this.activeId === project.id) this.active = structuredClone(project)
      } catch {
        // A broken project is ignored here; the normal project UI still reports it.
      }
    }
  }

  async appendAttachment(projectId: string, attachment: ChatAttachment): Promise<ProjectState> {
    const project = await this.loadProject(projectId)
    project.attachments.push(attachment)
    project.updatedAt = now()
    await this.writeProject(project)
    if (this.activeId === projectId) this.active = structuredClone(project)
    return structuredClone(project)
  }

  getAttachment(projectId: string, attachmentId: string): ChatAttachment {
    const project = this.activeId === projectId ? this.requireActive() : null
    if (!project) throw new Error('Проект не открыт.')
    const attachment = project.attachments.find((item) => item.id === attachmentId)
    if (!attachment) throw new Error('Фотография не найдена в проекте.')
    return attachment
  }

  async removeAttachment(projectId: string, attachmentId: string): Promise<ProjectState> {
    const project = await this.loadProject(projectId)
    project.attachments = project.attachments.filter((item) => item.id !== attachmentId)
    for (const message of project.messages) {
      if (message.attachments) message.attachments = message.attachments.filter((item) => item.id !== attachmentId)
    }
    project.updatedAt = now()
    await this.writeProject(project)
    if (this.activeId === projectId) this.active = structuredClone(project)
    return structuredClone(project)
  }

  async projectsUsingMaterial(materialId: string): Promise<string[]> {
    const names: string[] = []
    let entries: string[] = []
    try { entries = await readdir(this.projectsDir) } catch { return names }
    for (const entry of entries) {
      if (entry.startsWith('.') || entry.startsWith('trash-')) continue
      try {
        const project: ProjectFile = JSON.parse(await readFile(join(this.projectsDir, entry, 'project.json'), 'utf8'))
        if (project.materialId === materialId) names.push(project.name)
      } catch {
        // Ignore broken project files.
      }
    }
    return names
  }

  async setPlates(projectId: string, plates: ProjectPlate[] | undefined, activePlateId?: string | null): Promise<ProjectState> {
    const project = await this.loadProject(projectId)
    project.plates = plates && plates.length > 1 ? plates : undefined
    project.activePlateId = project.plates ? (activePlateId ?? project.plates[0]?.id ?? null) : null
    project.updatedAt = now()
    await this.writeProject(project)
    if (this.activeId === projectId) this.active = structuredClone(project)
    return structuredClone(project)
  }

  async setActivePlate(projectId: string, plateId: string): Promise<ProjectState> {
    const project = await this.loadProject(projectId)
    if (!project.plates?.some((plate) => plate.id === plateId)) throw new Error('Пластина не найдена.')
    project.activePlateId = plateId
    project.updatedAt = now()
    await this.writeProject(project)
    if (this.activeId === projectId) this.active = structuredClone(project)
    return structuredClone(project)
  }

  async saveJob(projectId: string, job: PrintJob): Promise<ProjectState> {
    const project = await this.loadProject(projectId)
    const index = project.jobs.findIndex((item) => item.id === job.id)
    if (index >= 0) project.jobs[index] = job
    else project.jobs.push(job)
    project.updatedAt = now()
    await this.writeProject(project)
    if (this.activeId === projectId) this.active = structuredClone(project)
    return structuredClone(project)
  }

  async removeJob(projectId: string, jobId: string): Promise<ProjectState> {
    const project = await this.loadProject(projectId)
    project.jobs = project.jobs.filter((item) => item.id !== jobId)
    project.updatedAt = now()
    await this.writeProject(project)
    if (this.activeId === projectId) this.active = structuredClone(project)
    return structuredClone(project)
  }

  async deleteSlice(projectId: string, sliceId: string): Promise<ProjectState> {
    const project = await this.loadProject(projectId)
    const slice = project.slices.find((item) => item.id === sliceId)
    if (!slice) throw new Error('Слайс не найден.')
    const active = project.jobs.find((job) => job.sliceId === sliceId && (job.status === 'printing' || job.status === 'starting'))
    if (active) throw new Error('Нельзя удалить слайс активной печати. Сначала остановите печать и дождитесь подтверждения принтера.')
    project.slices = project.slices.filter((item) => item.id !== sliceId)
    project.jobs = project.jobs.filter((job) => job.sliceId !== sliceId)
    project.updatedAt = now()
    await this.writeProject(project)
    await rm(join(this.projectDir(projectId), 'slices', sliceId), { recursive: true, force: true }).catch(() => undefined)
    if (this.activeId === projectId) this.active = structuredClone(project)
    return structuredClone(project)
  }

  getJob(projectId: string, jobId: string): PrintJob {
    const project = this.activeId === projectId ? this.requireActive() : null
    if (!project) throw new Error('Проект не открыт.')
    const job = project.jobs.find((item) => item.id === jobId)
    if (!job) throw new Error('Задание не найдено.')
    return job
  }

  async setMaterial(projectId: string, materialId: string, color?: string | null): Promise<ProjectState> {
    const material = getMaterial(materialId)
    const project = await this.loadProject(projectId)
    project.materialId = materialId
    project.materialColor = normalizeProjectColor(color) ?? material.color
    project.updatedAt = now()
    await this.writeProject(project)
    if (this.activeId === projectId) this.active = structuredClone(project)
    return structuredClone(project)
  }

  async updatePrintSettings(projectId: string, patch: Partial<PrintSettings>): Promise<ProjectState> {
    const project = await this.loadProject(projectId)
    const next = { ...project.settings, ...patch }
    if (!Number.isFinite(next.layerHeight) || next.layerHeight < 0.04 || next.layerHeight > 0.6) throw new Error('Высота слоя должна быть от 0.04 до 0.6 мм.')
    if (next.nozzleDiameter != null && ![0.2, 0.4, 0.6, 0.8].includes(next.nozzleDiameter)) throw new Error('Сопло должно быть 0.2, 0.4, 0.6 или 0.8 мм.')
    if (!Number.isFinite(next.infillPercent) || next.infillPercent < 0 || next.infillPercent > 100) throw new Error('Заполнение должно быть от 0 до 100%.')
    if (!Number.isFinite(next.walls) || next.walls < 1 || next.walls > 8) throw new Error('Количество стенок — от 1 до 8.')
    if (!Number.isFinite(next.speedMmS) || next.speedMmS < 10 || next.speedMmS > 500) throw new Error('Скорость должна быть от 10 до 500 мм/с.')
    if (!Number.isFinite(next.brimWidth) || next.brimWidth < 0 || next.brimWidth > 20) throw new Error('Каёмка должна быть от 0 до 20 мм.')
    if (!['off', 'tree', 'normal'].includes(next.supports)) throw new Error('Неизвестный режим поддержек.')
    const checkNumber = (key: keyof PrintSettings, min: number, max: number, label: string): void => {
      const value = next[key]
      if (value == null) return
      if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
        throw new Error(`${label}: допустимо от ${min} до ${max}.`)
      }
    }
    checkNumber('initialLayerHeight', 0.04, 1, 'Высота первого слоя')
    checkNumber('topLayers', 0, 10, 'Верхние слои')
    checkNumber('bottomLayers', 0, 10, 'Нижние слои')
    checkNumber('lineWidth', 0.2, 1.2, 'Ширина линии')
    checkNumber('supportAngle', 0, 90, 'Угол нависания')
    checkNumber('supportTopZDistance', 0, 2, 'Верхний Z-зазор поддержки')
    checkNumber('supportBottomZDistance', 0, 5, 'Нижний Z-зазор поддержки')
    checkNumber('supportInterfaceLayers', 0, 5, 'Интерфейсные слои поддержки')
    checkNumber('supportInterfaceSpacing', 0.1, 5, 'Шаг интерфейса поддержки')
    checkNumber('supportObjectXyDistance', 0.05, 5, 'Боковой зазор поддержки')
    if (next.supportInterfacePattern && !['auto', 'rectilinear', 'concentric', 'rectilinear_interlaced', 'grid', 'spiralinset'].includes(next.supportInterfacePattern)) throw new Error('Неизвестный узор интерфейса поддержки.')
    checkNumber('supportBasePatternSpacing', 0.2, 10, 'Шаг базового рисунка поддержки')
    checkNumber('bridgeSpeed', 5, 200, 'Скорость мостов')
    checkNumber('bridgeFlow', 0.5, 1.5, 'Поток мостов')
    checkNumber('flowRatio', 0.5, 1.5, 'Flow ratio')
    checkNumber('pressureAdvance', 0, 2, 'Pressure Advance')
    checkNumber('retractionLength', 0, 15, 'Длина ретракта')
    checkNumber('retractionSpeed', 5, 100, 'Скорость ретракта')
    checkNumber('zHop', 0, 5, 'Z-hop')
    checkNumber('maxVolumetricSpeed', 1, 100, 'Максимальный объёмный поток')
    checkNumber('nozzleTemp', 150, 350, 'Температура сопла')
    checkNumber('bedTemp', 0, 120, 'Температура стола')
    checkNumber('fanMin', 0, 100, 'Минимальный обдув')
    checkNumber('fanMax', 0, 100, 'Максимальный обдув')
    checkNumber('firstLayerFan', 0, 100, 'Обдув первого слоя')
    for (const key of ['outerWallSpeed', 'innerWallSpeed', 'infillSpeed', 'travelSpeed', 'initialLayerSpeed'] as const) {
      checkNumber(key, 5, 500, key)
    }
    checkNumber('acceleration', 100, 20000, 'Ускорение')
    checkNumber('jerk', 1, 50, 'Jerk')
    checkNumber('skirtLoops', 0, 10, 'Количество контуров skirt')
    checkNumber('raftLayers', 0, 10, 'Слои raft')
    checkNumber('brimGap', 0, 5, 'Зазор brim')
    if (next.flushMultiplier != null) {
      const value = next.flushMultiplier
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 3) throw new Error('Множитель очистки должен быть от 0 до 3.')
    }
    if (next.flushVolumesMatrix != null) {
      const matrix = next.flushVolumesMatrix
      const n = Array.isArray(matrix) ? Math.round(Math.sqrt(matrix.length)) : 0
      if (!Array.isArray(matrix) || n < 2 || n * n !== matrix.length || matrix.some((value) => typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 2000)) {
        throw new Error('Матрица объёмов очистки должна быть квадратной таблицей чисел от 0 до 2000 мм³.')
      }
    }
    if (next.supportPlacement && !['auto', 'buildplate', 'everywhere'].includes(next.supportPlacement)) throw new Error('Неизвестный режим размещения поддержек.')
    project.settings = next
    project.updatedAt = now()
    await this.writeProject(project)
    if (this.activeId === projectId) this.active = structuredClone(project)
    return structuredClone(project)
  }

  async appendMessage(projectId: string, message: ChatMessage): Promise<ProjectState> {
    const project = await this.loadProject(projectId)
    project.messages.push(message)
    if (project.messages.length > 240) project.messages = project.messages.slice(-220)
    project.updatedAt = now()
    await this.writeProject(project)
    if (this.activeId === projectId) this.active = structuredClone(project)
    return structuredClone(project)
  }

  async clearMessages(projectId: string): Promise<ProjectState> {
    const project = await this.loadProject(projectId)
    project.messages = []
    project.updatedAt = now()
    await this.writeProject(project)
    if (this.activeId === projectId) this.active = structuredClone(project)
    return structuredClone(project)
  }

  async replaceMessage(projectId: string, message: ChatMessage): Promise<ProjectState> {
    const project = await this.loadProject(projectId)
    const index = project.messages.findIndex((m) => m.id === message.id)
    if (index >= 0) project.messages[index] = message
    else project.messages.push(message)
    project.updatedAt = now()
    await this.writeProject(project)
    if (this.activeId === projectId) this.active = structuredClone(project)
    return structuredClone(project)
  }

  async saveSlice(projectId: string, slice: SliceRecord): Promise<ProjectState> {
    const project = await this.loadProject(projectId)
    const index = project.slices.findIndex((s) => s.id === slice.id)
    if (index >= 0) project.slices[index] = slice
    else project.slices.push(slice)
    project.updatedAt = now()
    await this.writeProject(project)
    if (this.activeId === projectId) this.active = structuredClone(project)
    return structuredClone(project)
  }

  async readGeometry(projectId: string, modelId: string, versionId?: string): Promise<{ buffer: Buffer; version: ModelVersion; model: ModelRecord }> {
    const project = await this.loadProject(projectId)
    const model = project.models.find((m) => m.id === modelId)
    if (!model) throw new Error('Модель не найдена.')
    const version = model.versions.find((v) => v.id === (versionId || model.activeVersionId))
    if (!version) throw new Error('Версия модели не найдена.')
    const file = this.resolveProjectFile(projectId, version.meshPath)
    return { buffer: await readFile(file), version, model }
  }

  async updateVersionAnalysis(projectId: string, modelId: string, versionId: string, analysis: ModelVersion['analysis']): Promise<void> {
    const project = await this.loadProject(projectId)
    const model = project.models.find((m) => m.id === modelId)
    const version = model?.versions.find((v) => v.id === versionId)
    if (!version) return
    version.analysis = analysis
    project.updatedAt = now()
    await this.writeProject(project)
    if (this.activeId === projectId) this.active = structuredClone(project)
  }

  getVersion(projectId: string, modelId: string, versionId?: string): ModelVersion {
    const project = this.activeId === projectId ? this.requireActive() : null
    const source = project ?? (() => { throw new Error('Проект не открыт.') })()
    const model = source.models.find((m) => m.id === modelId)
    const version = model?.versions.find((v) => v.id === (versionId || model.activeVersionId))
    if (!version) throw new Error('Версия модели не найдена.')
    return version
  }

  resolveProjectFile(projectId: string, relativePath: string): string {
    const root = this.projectDir(projectId)
    const target = isAbsolute(relativePath) ? resolve(relativePath) : resolve(root, relativePath)
    const rootResolved = resolve(root)
    if (target !== rootResolved && !target.startsWith(rootResolved + '\\') && !target.startsWith(rootResolved + '/')) {
      throw new Error('Недопустимый путь внутри проекта.')
    }
    return target
  }

  rel(projectId: string, absolutePath: string): string {
    return relative(this.projectDir(projectId), absolutePath).replace(/\\/g, '/')
  }

  projectDir(projectId: string): string {
    return join(this.projectsDir, safeSegment(projectId))
  }

  async readProject(projectId: string): Promise<ProjectState> {
    return structuredClone(await this.loadProject(projectId))
  }

  private async loadProject(projectId: string): Promise<ProjectFile> {
    const path = join(this.projectDir(projectId), 'project.json')
    const raw = await readFile(path, 'utf8')
    const parsed = JSON.parse(raw) as ProjectFile
    if (!parsed || parsed.id !== projectId) throw new Error('Файл проекта повреждён.')
    parsed.models ??= []
    parsed.slices ??= []
    parsed.messages ??= []
    parsed.jobs ??= []
    parsed.attachments ??= []
    parsed.deviceId ??= null
    parsed.materialColor ??= getMaterial(parsed.materialId).color
    parsed.settings = { ...DEFAULT_PRINT_SETTINGS, ...(parsed.settings ?? {}) }
    // Multi-plate layout was removed; drop its metadata from older projects.
    parsed.plates = undefined
    parsed.activePlateId = null
    parsed.jobs = (parsed.jobs ?? []).map(({ plateLabel: _plateLabel, plateIndex: _plateIndex, ...job }) => job)
    parsed.slices = (parsed.slices ?? []).map(({ plateLabel: _plateLabel, plateIndex: _plateIndex, ...slice }) => slice)
    parsed.cutPlans = (parsed.cutPlans ?? []).map((plan) => ({
      ...plan,
      connectionReason: repairMojibake(plan.connectionReason),
      instructions: (plan.instructions ?? []).map(repairMojibake),
      validation: plan.validation
        ? { ...plan.validation, warnings: (plan.validation.warnings ?? []).map(repairMojibake) }
        : plan.validation
    }))
    return parsed
  }

  private async writeProject(project: ProjectFile): Promise<void> {
    const dir = this.projectDir(project.id)
    await mkdir(dir, { recursive: true })
    const target = join(dir, 'project.json')
    const temporary = join(dir, `.project-${Date.now()}.tmp`)
    // Compact JSON: a 6.7M-entry triangleExtruders array is ~13 MB compact vs
    // ~100 MB pretty-printed (and loading/parsing 100 MB froze the app).
    await writeFile(temporary, JSON.stringify(project), 'utf8')
    let lastError: unknown = null
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try {
        await rename(temporary, target)
        return
      } catch (error) {
        lastError = error
        const code = (error as NodeJS.ErrnoException).code
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(code ?? '')) break
        await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)))
      }
    }
    await rm(temporary, { force: true }).catch(() => undefined)
    throw lastError instanceof Error ? lastError : new Error('Не удалось сохранить project.json.')
  }

  private requireActive(): ProjectState {
    if (!this.active) throw new Error('Проект ещё не открыт.')
    return this.active
  }

  private samplePath(): string {
    const sample = join(this.resourcesRoot, 'samples', '3DBenchy.stl')
    if (existsSync(sample)) return sample
    throw new Error('Не найден стартовый образец 3D-модели.')
  }
}

export function activeModel(project: ProjectState): ModelRecord | null {
  return project.models.find((m) => m.id === project.activeModelId) ?? project.models[0] ?? null
}

export function activeVersion(project: ProjectState, modelId?: string): ModelVersion | null {
  const model = modelId ? project.models.find((m) => m.id === modelId) : activeModel(project)
  if (!model) return null
  return model.versions.find((v) => v.id === model.activeVersionId) ?? model.versions[model.versions.length - 1] ?? null
}

export function latestSlice(project: ProjectState, modelId?: string): SliceRecord | null {
  const filtered = modelId ? project.slices.filter((s) => s.modelId === modelId) : project.slices
  return [...filtered].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null
}

export function projectFolderName(project: ProjectState): string {
  return safeSegment(project.name)
}

export function extOf(path: string): string {
  return extname(path).toLowerCase()
}

function normalizeProjectColor(value: string | null | undefined): string | null {
  const match = String(value || '').trim().match(/^#?([0-9a-fA-F]{6})$/)
  return match ? `#${match[1].toUpperCase()}` : null
}

export function isInside(root: string, target: string): boolean {
  const rel = relative(root, target)
  return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel)
}
