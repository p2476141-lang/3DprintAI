import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, safeStorage, shell } from 'electron'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { arch as osArch, platform as osPlatform, release as osRelease } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'
import type { AppSettings, BootstrapData, GeometryPayload, PrintSettings, ProjectState, SliceRequest } from '../shared/types'
import { resourcesRoot, userDataRoot } from './paths'
import { AIService } from './services/ai'
import { PRINTERS } from './services/catalog'
import { GeometryService } from './services/geometry'
import { ProfileRepository } from './services/profiles'
import { MaterialRepository } from './services/materials'
import { ProjectService } from './services/projects'
import { SettingsService } from './services/settings'
import { OrcaService, SliceService } from './services/slicer'
import { ToolRegistry } from './services/tools'
import { PhotoService, VisionService } from './services/vision'
import { DeviceManager } from './services/devices'
import { OctoPrintManager } from './services/octoprint'
import { JobService } from './services/jobs'
import { KnowledgeRepository } from './services/knowledge'
import { MaintenanceService } from './services/maintenance'
import { CalibrationService } from './services/calibration'
import { CutService } from './services/cut'
import { activeVersion } from './services/projects'
import { parse3MFWithExtruders } from './services/threeMF'
import { UpdaterService } from './updater'
import { buildDiagnosticsZip } from './services/diagnostics'
import { initLogger, logError, logInfo, readLog } from './services/logger'

let mainWindow: BrowserWindow | null = null
let settingsService: SettingsService
let projectService: ProjectService
let profileRepo: ProfileRepository
let materialRepo: MaterialRepository
let devices: DeviceManager
let octoprint: OctoPrintManager
let jobs: JobService
let orca: OrcaService
let slices: SliceService
let cut: CutService
let geometry: GeometryService
let photos: PhotoService
let vision: VisionService
let knowledge: KnowledgeRepository
let maintenance: MaintenanceService
let calibration: CalibrationService
let ai: AIService
let updater: UpdaterService

async function updateActivePrinterSettings(patch: Partial<PrintSettings>): Promise<ProjectState> {
  const project = projectService.getActive()
  if (project.deviceId) {
    const device = devices.list().find((item) => item.id === project.deviceId)
    if (!device) return projectService.updatePrintSettings(project.id, patch)
    const updated = await devices.updateDevice(project.deviceId, {
      settings: patch,
      nozzleDiameter: patch.nozzleDiameter
    })
    return projectService.updatePrintSettings(project.id, { ...updated.settings, nozzleDiameter: updated.nozzleDiameter })
  }
  return projectService.updatePrintSettings(project.id, patch)
}

async function syncActiveDeviceSettings(): Promise<void> {
  const project = projectService.getActive()
  if (!project.deviceId) return
  const device = devices.list().find((item) => item.id === project.deviceId)
  if (!device) return
  await projectService.updatePrintSettings(project.id, { ...device.settings, nozzleDiameter: device.nozzleDiameter })
}

function hasActivePrint(): boolean {
  try {
    const project = projectService.getActive()
    if (project.jobs.some((job) => job.status === 'printing' || job.status === 'starting')) return true
    return devices.list().some((device) => {
      const state = device.telemetry?.gcodeState?.toUpperCase()
      return state === 'PREPARE' || state === 'RUNNING' || state === 'PAUSE'
    })
  } catch {
    return false
  }
}

if (process.env.DSH_3DPRINT_USER_DATA) {
  const requested = String(process.env.DSH_3DPRINT_USER_DATA)
  app.setPath('userData', isAbsolute(requested) ? requested : resolve(requested))
}

const gotLock = process.env.DSH_3DPRINT_NO_SINGLE_INSTANCE === '1' || app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })
}

function send(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload)
}

function broadcastProject(): void {
  try {
    send('project:updated', projectService.getActive())
  } catch {
    // The window may be closing.
  }
}

async function makeBootstrap(): Promise<BootstrapData> {
  for (const device of devices.list()) {
    if (device.connection === 'online') await jobs.syncFromDevice(device).catch(() => undefined)
  }
  const project = projectService.getActive()
  const [aiStatus, orcaStatus] = await Promise.all([ai.status(), orca.status()])
  let maintenanceDashboard: BootstrapData['maintenance'] = null
  if (project.deviceId) {
    try {
      maintenanceDashboard = await maintenance.getDashboard(project.deviceId)
    } catch {
      maintenanceDashboard = null
    }
  }
  return {
    project,
    projects: await projectService.listProjects(),
    printers: PRINTERS.map((printer) => {
      const availability = profileRepo.printerAvailability(printer.id)
      return { ...printer, profileReady: availability.ready, profileNote: availability.note }
    }),
    materials: materialRepo.list().map((material) => {
      const availability = profileRepo.materialAvailability(material.id, project.printerId)
      return { ...material, profileReady: availability.ready, profileNote: availability.note }
    }),
    devices: devices.list(),
    octoprintDevices: octoprint ? await octoprint.list() : [],
    maintenance: maintenanceDashboard,
    settings: settingsService.public(),
    aiStatus,
    orcaStatus,
    appVersion: app.getVersion(),
    showSetup: !settingsService.get().setupCompleted
      && process.env.DSH_3DPRINT_TEST_HIDDEN !== '1'
      && process.env.DSH_3DPRINT_NO_SETUP !== '1'
  }
}

async function broadcastBootstrap(): Promise<void> {
  try {
    send('bootstrap:updated', await makeBootstrap())
  } catch (error) {
    send('bootstrap:error', { message: error instanceof Error ? error.message : String(error) })
  }
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1500,
    height: 980,
    minWidth: 1180,
    minHeight: 760,
    backgroundColor: '#f4f7fd',
    frame: false,
    show: false,
    title: '3dprintAI',
    icon: join(resourcesRoot(), 'icon.png'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: true
    }
  })
  mainWindow.setMenuBarVisibility(false)
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  mainWindow.once('ready-to-show', () => {
    if (process.env.DSH_3DPRINT_TEST_HIDDEN !== '1') mainWindow?.show()
  })
  mainWindow.on('closed', () => { mainWindow = null })
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) void mainWindow.loadURL(devUrl)
  else void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
}

function registerIpc(): void {
  ipcMain.handle('app:bootstrap', async () => makeBootstrap())
  ipcMain.handle('app:refresh-bootstrap', async () => makeBootstrap())
  ipcMain.handle('setup:complete', async () => {
    try {
      await settingsService.markSetupCompleted()
      return { ok: true, data: await makeBootstrap() }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  ipcMain.handle('update:check', async () => {
    try { return { ok: true, data: await updater.check() } }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })
  ipcMain.handle('update:status', async () => {
    try { return { ok: true, data: updater.getStatus() } }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })
  ipcMain.handle('update:install', async () => {
    try { return await updater.install() }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('ai:send', async (_event, text: string, photoIds: string[] = []) => {
    try {
      const result = await ai.send(text, photoIds)
      return { ok: true, data: result }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
  ipcMain.handle('ai:cancel', (_event, runId: string) => { ai.cancel(runId); return { ok: true } })

  ipcMain.handle('photos:pick', async () => {
    try {
      const result = await dialog.showOpenDialog(mainWindow!, {
        title: 'Прикрепить фотографии к диалогу',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Фотографии', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp'] }]
      })
      if (result.canceled || result.filePaths.length === 0) return { ok: true, data: [] }
      const added = await photos.addPhotos(result.filePaths)
      broadcastProject()
      return { ok: true, data: added }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
  ipcMain.handle('photos:add-paths', async (_event, paths: string[]) => {
    try {
      const added = await photos.addPhotos(paths)
      broadcastProject()
      return { ok: true, data: added }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
  ipcMain.handle('photos:add-clipboard', async () => {
    let tempPath: string | null = null
    try {
      const image = clipboard.readImage()
      if (image.isEmpty()) return { ok: true, data: [] }
      tempPath = join(app.getPath('temp'), `3dprintai-clipboard-${Date.now()}.png`)
      await writeFile(tempPath, image.toPNG())
      const added = await photos.addPhotos([tempPath])
      broadcastProject()
      return { ok: true, data: added }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    } finally {
      if (tempPath) await rm(tempPath, { force: true }).catch(() => undefined)
    }
  })
  ipcMain.handle('photos:preview', async (_event, attachmentId: string) => {
    try {
      return { ok: true, data: { dataUrl: await photos.preview(attachmentId) } }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
  ipcMain.handle('photos:remove', async (_event, attachmentId: string) => {
    try {
      await photos.remove(attachmentId)
      broadcastProject()
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
  ipcMain.handle('chat:clear', async () => {
    try {
      const project = await projectService.clearMessages(projectService.getActive().id)
      broadcastProject()
      return { ok: true, data: project }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
  ipcMain.handle('ai:status', async () => {
    try { return { ok: true, data: await ai.status() } } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })
  ipcMain.handle('ai:models', async (_event, query?: import('../shared/types').AiModelQuery) => {
    try { return { ok: true, data: await ai.listModels(query) } } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('cut:propose', async (_event, request: import('../shared/types').CutPlanRequest) => {
    try {
      const result = await cut.propose(request ?? {})
      broadcastProject()
      return { ok: true, data: result }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('cut:prepare-handoff', async (_event, planId: string) => {
    try {
      const result = await cut.prepareHandoff(planId)
      broadcastProject()
      return { ok: true, data: result }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('cut:pick-import', async (_event, planId: string) => {
    try {
      const picked = await dialog.showOpenDialog({
        title: 'Импорт результата разреза OrcaSlicer',
        properties: ['openFile'],
        filters: [{ name: '3MF с частями', extensions: ['3mf'] }]
      })
      if (picked.canceled || !picked.filePaths[0]) return { ok: true, data: null }
      const result = await cut.importResult(planId, picked.filePaths[0])
      broadcastProject()
      return { ok: true, data: result }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('models:pick-and-import', async () => {
    try {
      const result = await dialog.showOpenDialog(mainWindow!, {
        title: 'Импорт 3D-модели',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: '3D-модели', extensions: ['stl', '3mf'] }]
      })
      if (result.canceled || result.filePaths.length === 0) return { ok: true, data: null }
      for (const path of result.filePaths) await projectService.importModel(projectService.getActive().id, path)
      broadcastProject()
      void broadcastBootstrap()
      return { ok: true, data: projectService.getActive() }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  ipcMain.handle('models:import-paths', async (_event, paths: string[]) => {
    try {
      if (!Array.isArray(paths) || paths.length === 0) throw new Error('Не переданы файлы для импорта.')
      for (const path of paths) {
        const info = await stat(path)
        if (!info.isFile()) throw new Error(`Не файл: ${path}`)
        await projectService.importModel(projectService.getActive().id, path)
      }
      broadcastProject()
      void broadcastBootstrap()
      return { ok: true, data: projectService.getActive() }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  ipcMain.handle('models:delete', async (_event, modelId: string) => {
    try {
      const project = await projectService.deleteModel(projectService.getActive().id, modelId)
      broadcastProject()
      return { ok: true, data: project }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('models:rename', async (_event, modelId: string, name: string) => {
    try {
      const project = await projectService.renameModel(projectService.getActive().id, modelId, name)
      broadcastProject()
      return { ok: true, data: project }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  // Older imports predate triangleExtruders: derive them lazily from the saved source 3MF.
  const extruderBackfillCache = new Map<string, number[]>()
  ipcMain.handle('models:geometry', async (_event, modelId: string, versionId?: string): Promise<GeometryPayload> => {
    const project = projectService.getActive()
    const { buffer, version } = await projectService.readGeometry(project.id, modelId, versionId)
    const positions = new ArrayBuffer(buffer.byteLength)
    new Uint8Array(positions).set(buffer)
    const triangleCount = Math.floor(buffer.byteLength / 36)
    let triangleExtruders = version.triangleExtruders && version.triangleExtruders.length === triangleCount
      ? version.triangleExtruders
      : undefined
    if (!triangleExtruders && version.materials && version.materials.maxExtruder > 1 && version.sourcePath?.toLowerCase().endsWith('.3mf')) {
      try {
        const cached = extruderBackfillCache.get(version.id)
        if (cached && cached.length === triangleCount) triangleExtruders = cached
        else {
          const source = await readFile(projectService.resolveProjectFile(project.id, version.sourcePath))
          const parsed = parse3MFWithExtruders(source)
          if (parsed.extruders && parsed.extruders.length === triangleCount) {
            triangleExtruders = Array.from(parsed.extruders)
            extruderBackfillCache.set(version.id, triangleExtruders)
          }
        }
      } catch { /* keep single-colour preview */ }
    }
    const extruders = triangleExtruders ? Uint8Array.from(triangleExtruders).buffer : undefined
    return {
      modelId,
      versionId: version.id,
      positions,
      triangleCount,
      dimensions: version.analysis.dimensions,
      triangleExtruders: extruders,
      extruderColors: version.materials?.colors
    }
  })

  ipcMain.handle('models:analyze', async (_event, modelId?: string, versionId?: string) => {
    try {
      const result = await geometry.analyze(modelId, versionId)
      broadcastProject()
      return {
        ok: true,
        data: {
          project: projectService.getActive(),
          summary: `${result.analysis.dimensions.x}×${result.analysis.dimensions.y}×${result.analysis.dimensions.z} мм; герметичность: ${result.analysis.watertight ? 'да' : 'нет'}; оценка ${result.analysis.printabilityScore}/100.`
        }
      }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('models:clone-on-plate', async (_event, options?: { modelId?: string; count?: number; gapMm?: number }) => {
    try {
      const result = await geometry.cloneOnPlate(options ?? {})
      broadcastProject()
      return { ok: true, data: { project: result.project, summary: result.summary, versionId: result.version.id } }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })
  ipcMain.handle('models:smart-supports', async (_event, modelId?: string) => {
    try {
      const project = projectService.getActive()
      const model = modelId ? project.models.find((item) => item.id === modelId) : project.models.find((item) => item.id === project.activeModelId)
      if (!model) throw new Error('Модель не найдена.')
      const version = model.versions.find((item) => item.id === model.activeVersionId) ?? model.versions[0]
      const overhang = version?.analysis.overhangPercent ?? 0
      const overhangArea = version?.analysis.overhangAreaMm2 ?? 0
      const angle = overhang > 10 ? 50 : 55
      const needsSupports = overhang >= 3 || overhangArea >= 50
      const patch = !needsSupports
        ? { supports: 'off' as const, supportAngle: angle }
        : {
            supports: 'tree' as const,
            supportAngle: angle,
            supportPlacement: 'buildplate' as const,
            supportTopZDistance: 0.2,
            supportBottomZDistance: 0.3,
            supportInterfaceLayers: 4,
            supportInterfaceSpacing: 0.2,
            supportInterfacePattern: 'concentric' as const,
            supportIroning: true,
            supportObjectXyDistance: 0.25,
            bridgeSpeed: 30,
            bridgeFlow: 1.1,
            supportBasePatternSpacing: 3
          }
      const updated = await updateActivePrinterSettings(patch)
      broadcastProject()
      return { ok: true, data: { project: updated, overhang, supports: patch.supports } }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('models:repair', async (_event, modelId?: string) => {
    try {
      const result = await geometry.repair(modelId)
      broadcastProject()
      return { ok: true, data: { project: result.project, summary: result.summary } }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('models:transform', async (_event, modelId: string | undefined, options: any) => {
    try {
      const result = await geometry.transform(modelId, options ?? {})
      broadcastProject()
      return { ok: true, data: { project: result.project, summary: result.summary } }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('models:orient', async (_event, modelId?: string) => {
    try {
      const result = await geometry.orient(modelId)
      broadcastProject()
      return { ok: true, data: { project: result.project, summary: result.summary } }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('models:center', async (_event, modelId?: string) => {
    try {
      const result = await geometry.centerOnBed(modelId)
      broadcastProject()
      return { ok: true, data: { project: result.project, summary: result.summary } }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('models:activate-version', async (_event, modelId: string, versionId: string) => {
    try {
      const project = await projectService.activateVersion(projectService.getActive().id, modelId, versionId)
      broadcastProject()
      return { ok: true, data: project }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('models:set-extruder-colors', async (_event, modelId: string, versionId: string, colors: string[]) => {
    try {
      const project = await projectService.reloadActive()
      const model = project.models.find((item) => item.id === modelId)
      const version = model?.versions.find((item) => item.id === versionId)
      if (!version?.materials) throw new Error('У этой версии нет многокрасочной палитры.')
      if (!Array.isArray(colors) || colors.length !== version.materials.colors.length) throw new Error('Нужно указать цвет для каждой зоны модели.')
      const normalized = colors.map((color) => String(color).trim().toUpperCase())
      if (normalized.some((color) => !/^#[0-9A-F]{6}$/.test(color))) throw new Error('Цвет зоны должен быть в формате #RRGGBB.')
      version.materials = { ...version.materials, colors: normalized }
      const saved = await projectService.save(project)
      broadcastProject()
      void broadcastBootstrap()
      return { ok: true, data: saved }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('models:calibration-cube', async () => {
    try {
      const project = projectService.getActive()
      const sample = join(resourcesRoot(), 'samples', 'OrcaCube-v2.3mf')
      if (!existsSync(sample)) throw new Error('Файл калибровочной модели OrcaCube v2 не найден в resources/samples.')
      const imported = await projectService.importModel(project.id, sample, 'OrcaCube v2 — калибровка')
      broadcastProject()
      return { ok: true, data: imported.project }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('models:export', async (_event, modelId?: string) => {
    try {
      const project = projectService.getActive()
      const id = modelId ?? project.activeModelId
      if (!id) throw new Error('В проекте нет модели.')
      const version = activeVersion(project, id)
      if (!version) throw new Error('Версия модели не найдена.')
      const result = await dialog.showSaveDialog(mainWindow!, {
        title: 'Экспорт модели',
        defaultPath: `${project.models.find((m) => m.id === id)?.name.replace(/\.(stl|3mf)$/i, '') || 'model'}.stl`,
        filters: [{ name: 'STL', extensions: ['stl'] }]
      })
      if (result.canceled || !result.filePath) return { ok: true, data: null }
      await copyFile(projectService.resolveProjectFile(project.id, version.stlPath), result.filePath)
      return { ok: true, data: { path: result.filePath } }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('project:select-printer', async (_event, printerId: string) => {
    try {
      const project = await projectService.setPrinter(projectService.getActive().id, printerId)
      broadcastProject()
      void broadcastBootstrap()
      return { ok: true, data: project }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('project:select-material', async (_event, materialId: string, color?: string | null) => {
    try {
      let project = await projectService.setMaterial(projectService.getActive().id, materialId, color)
      const calibrated = await calibration.applyStoredForProject().catch(() => null)
      if (calibrated) project = calibrated
      broadcastProject()
      void broadcastBootstrap()
      return { ok: true, data: project }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('materials:create', async (_event, input: any) => {
    try {
      await materialRepo.addCustom(input)
      void broadcastBootstrap()
      return { ok: true, data: await makeBootstrap() }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })
  ipcMain.handle('materials:update', async (_event, materialId: string, input: any) => {
    try {
      await materialRepo.updateCustom(materialId, input)
      void broadcastBootstrap()
      return { ok: true, data: await makeBootstrap() }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })
  ipcMain.handle('materials:delete', async (_event, materialId: string) => {
    try {
      const usedBy = await projectService.projectsUsingMaterial(materialId)
      if (usedBy.length > 0) throw new Error(`Материал используется в проекте «${usedBy[0]}». Сначала выберите другой материал в этих проектах.`)
      await materialRepo.deleteCustom(materialId)
      void broadcastBootstrap()
      return { ok: true, data: await makeBootstrap() }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('project:select-model', async (_event, modelId: string) => {
    try {
      const project = await projectService.setActiveModel(projectService.getActive().id, modelId)
      broadcastProject()
      return { ok: true, data: project }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('project:update-settings', async (_event, patch: Partial<PrintSettings>) => {
    try {
      const project = await updateActivePrinterSettings(patch)
      broadcastProject()
      return { ok: true, data: project }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('project:smart-settings', async () => {
    try {
      const project = projectService.getActive()
      const smart = await profileRepo.smartSettings(project.printerId, project.materialId, project.settings)
      let updated = await updateActivePrinterSettings(smart)
      // The generic PETG preset sets 235 °C — but a stored calibration result
      // (e.g. a temperature tower → 240 °C) must win over the preset.
      updated = (await calibration.applyStoredForProject().catch(() => null)) ?? updated
      broadcastProject()
      return { ok: true, data: updated }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('slice:current', async (_event, request: SliceRequest = {}) => {
    try {
      let project = projectService.getActive()
      if (request.printerId) project = await projectService.setPrinter(project.id, request.printerId)
      if (request.materialId) {
        project = await projectService.setMaterial(project.id, request.materialId)
        project = (await calibration.applyStoredForProject().catch(() => null)) ?? project
      }
      if (request.settings) project = await updateActivePrinterSettings(request.settings)
      const outcome = await slices.slice(project.id, request, (progress) => send('operation:progress', { ...progress, operation: 'slice' }))
      broadcastProject()
      void broadcastBootstrap()
      return { ok: true, data: { project: outcome.project, slice: outcome.slice } }
    } catch (error) {
      broadcastProject()
      return { ok: false, error: slices.summarizeFailure(error) }
    }
  })

  ipcMain.handle('slice:embedded', async () => {
    try {
      const outcome = await slices.sliceEmbedded((progress) => send('operation:progress', { ...progress, operation: 'slice' }))
      broadcastProject()
      void broadcastBootstrap()
      return { ok: true, data: { project: outcome.project, slice: outcome.slice } }
    } catch (error) {
      broadcastProject()
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  ipcMain.handle('slice:prepare', async (_event, options: { modelId?: string; printerId?: string; materialId?: string; settings?: Partial<PrintSettings> } = {}) => {
    try {
      let project = projectService.getActive()
      if (options.printerId) project = await projectService.setPrinter(project.id, options.printerId)
      if (options.materialId) {
        project = await projectService.setMaterial(project.id, options.materialId)
        project = (await calibration.applyStoredForProject().catch(() => null)) ?? project
      }
      if (options.settings) project = await updateActivePrinterSettings(options.settings)
      const outcome = await slices.slice(project.id, { modelId: options.modelId }, (progress) => send('operation:progress', { ...progress, operation: 'slice' }))
      broadcastProject()
      void broadcastBootstrap()
      return { ok: true, data: { project: outcome.project, slice: outcome.slice } }
    } catch (error) {
      return { ok: false, error: slices.summarizeFailure(error) }
    }
  })

  ipcMain.handle('slice:optimize', async (_event, sliceId: string, apply = false) => {
    try {
      const result = await slices.optimize(sliceId, apply)
      broadcastProject()
      return { ok: true, data: result }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('slice:validate', async (_event, sliceId: string) => {
    try {
      const validation = await slices.validate(sliceId)
      broadcastProject()
      return { ok: true, data: validation }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('slice:set-ams-mapping', async (_event, sliceId: string, mapping: number[]) => {
    try {
      const project = projectService.getActive()
      const slice = project.slices.find((item) => item.id === sliceId)
      if (!slice) throw new Error('Слайс не найден.')
      const colors = slice.materialColors ?? []
      if (colors.length < 2) throw new Error('Ручное сопоставление доступно только для многокрасочного слайса.')
      if (!Array.isArray(mapping) || mapping.length !== colors.length) throw new Error('Нужно указать слот AMS для каждого цвета слайса.')
      const device = devices.get(slice.deviceId ?? project.deviceId ?? project.printerId)
      const used = new Set<number>()
      const normalized: number[] = []
      for (let index = 0; index < colors.length; index += 1) {
        const slotIndex = Number(mapping[index])
        if (!Number.isInteger(slotIndex)) throw new Error(`Не указан слот AMS для цвета ${colors[index]}.`)
        if (used.has(slotIndex)) throw new Error('Один слот AMS нельзя назначить двум цветам.')
        const slot = device.slots.find((item) => item.index === slotIndex && item.source === 'ams' && item.status === 'loaded')
        if (!slot) throw new Error(`Слот AMS ${slotIndex + 1} не загружен.`)
        if (slot.materialId !== slice.materialId) throw new Error(`Слот AMS ${slotIndex + 1} — другой материал (${slot.type ?? 'неизвестно'}). Многокрасочная печать сейчас работает только с одним материалом: выберите слот того же материала.`)
        used.add(slotIndex)
        normalized.push(slotIndex)
      }
      const updated = await projectService.saveSlice(project.id, { ...slice, amsMappingOverride: normalized })
      const nextSlice = updated.slices.find((item) => item.id === sliceId) ?? { ...slice, amsMappingOverride: normalized }
      const existingJob = updated.jobs.find((job) => job.sliceId === sliceId)
      let nextProject = updated
      if (existingJob) {
        if (!['prepared', 'uploaded'].includes(existingJob.status)) {
          throw new Error('Сопоставление нельзя менять после запуска печати — переслайсьте модель.')
        }
        nextProject = await projectService.saveJob(updated.id, {
          ...existingJob,
          amsMapping: normalized,
          amsSlotIndex: normalized[0] ?? null,
          updatedAt: new Date().toISOString()
        })
      } else {
        nextProject = await jobs.createPrepared(updated, nextSlice)
      }
      broadcastProject()
      void broadcastBootstrap()
      return { ok: true, data: { project: nextProject, slice: nextSlice } }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('gcode:preview', async (_event, sliceId: string) => {
    try { return await slices.preview(sliceId) } catch (error) { throw new Error(error instanceof Error ? error.message : String(error)) }
  })

  ipcMain.handle('gcode:open', async (_event, sliceId?: string) => {
    try {
      const project = projectService.getActive()
      const slice = sliceId ? project.slices.find((s) => s.id === sliceId) : [...project.slices].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
      if (!slice?.gcodePath) throw new Error('G-code не найден. Сначала выполните слайсинг.')
      await orca.openInOrca(projectService.resolveProjectFile(project.id, slice.gcodePath))
      return { ok: true }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('path:reveal', async (_event, path: string) => {
    try {
      if (!path) throw new Error('Путь не указан.')
      shell.showItemInFolder(path)
      return { ok: true }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('external:open', async (_event, url: string) => {
    try {
      if (!/^https:\/\//i.test(url)) throw new Error('Разрешены только HTTPS-ссылки.')
      await shell.openExternal(url)
      return { ok: true }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('diagnostics:save', async () => {
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      const options = {
        title: 'Сохранить диагностику 3dprintAI',
        defaultPath: join(app.getPath('downloads'), `3dprintAI-diagnostics-${stamp}.zip`),
        filters: [{ name: 'ZIP-архив', extensions: ['zip'] }]
      }
      const picked = mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showSaveDialog(mainWindow, options)
        : await dialog.showSaveDialog(options)
      if (picked.canceled || !picked.filePath) return { ok: true, data: null }
      const [aiStatus, orcaStatus] = await Promise.all([ai.status(), orca.status()])
      const archive = buildDiagnosticsZip({
        appVersion: app.getVersion(),
        platform: osPlatform(),
        arch: osArch(),
        osRelease: osRelease(),
        setupCompleted: settingsService.get().setupCompleted,
        aiStatus,
        orcaStatus,
        devices: devices.list(),
        log: readLog()
      })
      await writeFile(picked.filePath, archive)
      logInfo('diagnostics.saved', { bytes: archive.length })
      return { ok: true, data: { path: picked.filePath } }
    } catch (error) {
      logError('diagnostics.save.failed', { error: error instanceof Error ? error.message : String(error) })
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  ipcMain.handle('settings:update', async (_event, patch: { ai?: Partial<AppSettings['ai']>; orcaPath?: string }) => {
    try {
      if (patch.ai?.endpoint !== undefined && !/^https?:\/\//i.test(patch.ai.endpoint)) throw new Error('Адрес AI должен начинаться с http:// или https://')
      if (patch.ai?.visionEndpoint !== undefined && !/^https?:\/\//i.test(patch.ai.visionEndpoint)) throw new Error('Адрес Vision должен начинаться с http:// или https://')
      await settingsService.update(patch)
      void broadcastBootstrap()
      return { ok: true, data: await makeBootstrap() }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('settings:detect-orca', async () => {
    try { return { ok: true, data: await orca.status() } } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('project:select-device', async (_event, deviceId: string) => {
    try {
      const device = devices.get(deviceId)
      if (!device.profileId) throw new Error(`Для устройства ${device.name} нет поддерживаемого профиля слайсинга.`)
      const availability = profileRepo.printerAvailability(device.profileId)
      if (!availability.ready) throw new Error(availability.note || 'Профиль принтера недоступен.')
      const currentReady = profileRepo.materialAvailability(projectService.getActive().materialId, device.profileId)
      const detectedReady = device.defaultMaterialId
        ? profileRepo.materialAvailability(device.defaultMaterialId, device.profileId).ready
        : false
      if (!currentReady.ready && !detectedReady) {
        throw new Error(`Текущий материал несовместим с ${device.name}, а принтер не сообщил достоверный материал. Выберите материал вручную.`)
      }
      const detectedFilament = detectedReady
        ? device.filaments.find((filament) => materialRepo.byFilamentCode(filament.rawCode)?.id === device.defaultMaterialId)
        : undefined
      let project = await projectService.setDevice(projectService.getActive().id, device.id, device.profileId, {
        materialId: detectedReady ? device.defaultMaterialId : undefined,
        color: detectedFilament?.color ?? null
      })
      project = await projectService.updatePrintSettings(project.id, { ...device.settings, nozzleDiameter: device.nozzleDiameter })
      broadcastProject()
      void broadcastBootstrap()
      return { ok: true, data: project }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('devices:discover', async (_event, timeoutMs = 5000) => {
    logInfo('devices.discover.start')
    try {
      const result = await devices.discover(Math.min(10_000, Math.max(1000, Number(timeoutMs) || 5000)))
      logInfo('devices.discover.done', { devices: result.devices.length, status: result.status })
      return { ok: true, data: result }
    } catch (error) {
      logError('devices.discover.failed', { error: error instanceof Error ? error.message : String(error) })
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
  ipcMain.handle('devices:add-discovered', async (_event, input: any) => {
    try {
      const device = await devices.addDiscovered(input)
      logInfo('devices.add.discovered', { profile: device.profileId ?? 'none' })
      return { ok: true, data: device }
    } catch (error) {
      logError('devices.add.discovered.failed', { error: error instanceof Error ? error.message : String(error) })
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
  ipcMain.handle('devices:add-manual', async (_event, input: any) => {
    try {
      const device = await devices.addManual(input)
      logInfo('devices.add.manual', { profile: device.profileId ?? 'none', manufacturer: device.manufacturer })
      return { ok: true, data: device }
    } catch (error) {
      logError('devices.add.manual.failed', { profile: input?.profileId ?? 'none', error: error instanceof Error ? error.message : String(error) })
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
  ipcMain.handle('devices:remove', async (_event, deviceId: string) => {
    try { await devices.remove(deviceId); logInfo('devices.removed'); return { ok: true } }
    catch (error) { logError('devices.remove.failed', { error: error instanceof Error ? error.message : String(error) }); return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })
  ipcMain.handle('devices:connect', async (_event, deviceId: string) => {
    try {
      const device = await devices.connect(deviceId)
      logInfo('devices.connect.done', { profile: device.profileId ?? 'none', connection: device.connection })
      return { ok: true, data: device }
    } catch (error) {
      logError('devices.connect.failed', { error: error instanceof Error ? error.message : String(error) })
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
  ipcMain.handle('devices:disconnect', async (_event, deviceId: string) => {
    try { return { ok: true, data: await devices.disconnect(deviceId) } }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })
  ipcMain.handle('devices:refresh', async () => {
    try { return { ok: true, data: await devices.refreshAll() } }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })
  // Test-only hook: simulate a sudden MQTT drop to verify auto-reconnect.
  // Disabled unless the app is started with DSH_3DPRINT_TEST_HOOKS=1.
  ipcMain.handle('debug:drop-mqtt', async (_event, deviceId: string) => {
    if (process.env.DSH_3DPRINT_TEST_HOOKS !== '1') return { ok: false, error: 'disabled' }
    try { return { ok: true, data: devices.debugDropConnection(deviceId) } }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })
  ipcMain.handle('devices:update', async (_event, deviceId: string, patch: any) => {
    try {
      if (patch?.defaultMaterialId) materialRepo.require(patch.defaultMaterialId)
      return { ok: true, data: await devices.updateDevice(deviceId, patch ?? {}) }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('devices:set-auto-switch-filament', async (_event, deviceId: string, enabled: boolean) => {
    try {
      await devices.setAutoSwitchFilament(deviceId, Boolean(enabled))
      void broadcastBootstrap()
      return { ok: true }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('devices:add-virtual-ams', async () => {
    try {
      await devices.addVirtualAmsDevice()
      void broadcastBootstrap()
      return { ok: true, data: await makeBootstrap() }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('octoprint:add', async (_event, input: any) => {
    try {
      const device = await octoprint.add(input)
      void broadcastBootstrap()
      return { ok: true, data: device }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })
  ipcMain.handle('octoprint:remove', async (_event, deviceId: string) => {
    try {
      await octoprint.remove(deviceId)
      void broadcastBootstrap()
      return { ok: true }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })
  ipcMain.handle('octoprint:connect', async (_event, deviceId: string) => {
    try {
      const device = await octoprint.connect(deviceId)
      void broadcastBootstrap()
      return { ok: true, data: device }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })
  ipcMain.handle('octoprint:refresh', async (_event, deviceId: string) => {
    try {
      const device = await octoprint.refresh(deviceId)
      void broadcastBootstrap()
      return { ok: true, data: device }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })
  ipcMain.handle('octoprint:pick-gcode', async () => {
    try {
      const result = await dialog.showOpenDialog({
        title: 'Выберите G-code для OctoPrint',
        properties: ['openFile'],
        filters: [{ name: 'G-code', extensions: ['gcode', 'gco', 'g'] }]
      })
      return { ok: true, data: result.canceled ? null : result.filePaths[0] ?? null }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })
  ipcMain.handle('octoprint:upload', async (_event, deviceId: string, localPath: string) => {
    try {
      const uploaded = await octoprint.upload(deviceId, localPath)
      return { ok: true, data: uploaded }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })
  ipcMain.handle('octoprint:start', async (_event, deviceId: string, remoteName: string, confirmation: string) => {
    try {
      await octoprint.start(deviceId, remoteName, confirmation)
      void broadcastBootstrap()
      return { ok: true }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })
  ipcMain.handle('octoprint:control', async (_event, deviceId: string, action: 'pause' | 'resume' | 'cancel') => {
    try {
      const device = await octoprint.control(deviceId, action)
      void broadcastBootstrap()
      return { ok: true, data: device }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('devices:set-material', async (_event, deviceId: string, materialId: string) => {
    try {
      const material = materialRepo.require(materialId)
      await devices.updateDevice(deviceId, { defaultMaterialId: material.id })
      const project = projectService.getActive()
      if (project.deviceId === deviceId) {
        await projectService.setMaterial(project.id, material.id, material.color)
        await calibration.applyStoredForProject().catch(() => null)
        broadcastProject()
      }
      void broadcastBootstrap()
      return { ok: true, data: await makeBootstrap() }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('devices:update-slots', async (_event, deviceId: string, slots: import('../shared/types').PrinterSlot[]) => {
    try {
      await devices.updateDeviceSlots(deviceId, slots)
      void broadcastBootstrap()
      return { ok: true, data: await makeBootstrap() }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('devices:update-external-slots', async (_event, deviceId: string, slots: import('../shared/types').PrinterSlot[]) => {
    try {
      await devices.updateExternalSlots(deviceId, slots)
      void broadcastBootstrap()
      return { ok: true, data: await makeBootstrap() }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('devices:update-ams-slots', async (_event, deviceId: string, slots: import('../shared/types').PrinterSlot[]) => {
    try {
      await devices.updateAmsSlotOverrides(deviceId, slots)
      void broadcastBootstrap()
      return { ok: true, data: await makeBootstrap() }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('devices:update-settings', async (_event, deviceId: string, settings: PrintSettings) => {
    try {
      const device = await devices.updateDevice(deviceId, { settings, nozzleDiameter: settings.nozzleDiameter })
      const project = projectService.getActive()
      if (project.deviceId === deviceId) {
        await projectService.updatePrintSettings(project.id, { ...device.settings, nozzleDiameter: device.nozzleDiameter })
      }
      broadcastProject()
      void broadcastBootstrap()
      return { ok: true, data: await makeBootstrap() }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('jobs:upload', async (_event, jobId: string) => {
    try { return { ok: true, data: await jobs.upload(jobId) } }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })
  ipcMain.handle('jobs:delete', async (_event, jobId: string) => {
    try { return { ok: true, data: await jobs.delete(jobId) } }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })
  ipcMain.handle('slices:delete', async (_event, sliceId: string) => {
    try {
      const project = projectService.getActive()
      const updated = await projectService.deleteSlice(project.id, sliceId)
      void broadcastBootstrap()
      return { ok: true, data: updated }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })
  ipcMain.handle('jobs:dispatch', async (_event, sliceId: string, deviceIds: string[], upload?: boolean) => {
    try { return { ok: true, data: await jobs.dispatch(sliceId, deviceIds, Boolean(upload)) } }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })
  ipcMain.handle('jobs:prepare-start', async (_event, jobId: string) => {
    try { return { ok: true, data: await jobs.prepareStart(jobId) } }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })
  ipcMain.handle('jobs:confirm-start', async (_event, token: string, confirmationText: string) => {
    try { return { ok: true, data: await jobs.confirmStart(token, confirmationText) } }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })
  ipcMain.handle('jobs:control', async (_event, jobId: string, action: 'pause' | 'resume' | 'cancel', confirmationText?: string) => {
    try { return { ok: true, data: await jobs.control(jobId, action, confirmationText) } }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('project:create', async (_event, name: string) => {
    try {
      await projectService.createProject(name)
      await syncActiveDeviceSettings()
      void broadcastBootstrap()
      return { ok: true, data: await makeBootstrap() }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('project:switch', async (_event, projectId: string) => {
    try {
      await projectService.switchProject(projectId)
      await syncActiveDeviceSettings()
      void broadcastBootstrap()
      return { ok: true, data: await makeBootstrap() }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('project:rename', async (_event, projectId: string, name: string) => {
    try {
      await projectService.renameProject(projectId, name)
      void broadcastBootstrap()
      return { ok: true, data: await makeBootstrap() }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('project:delete', async (_event, projectId: string) => {
    try {
      await projectService.deleteProject(projectId)
      void broadcastBootstrap()
      return { ok: true, data: await makeBootstrap() }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('maintenance:get', async (_event, deviceId?: string) => {
    try {
      const id = deviceId || projectService.getActive().deviceId
      if (!id) throw new Error('Сначала выберите физический принтер.')
      return { ok: true, data: await maintenance.getDashboard(id) }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('maintenance:set-hours', async (_event, deviceId: string, hours: number) => {
    try { return { ok: true, data: await maintenance.setManualHours(deviceId, Number(hours)) } }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('maintenance:procedures', async (_event, printerId?: string) => {
    try {
      const id = printerId || devices.list().find((device) => device.id === projectService.getActive().deviceId)?.profileId || projectService.getActive().printerId
      const list = await maintenance.listProcedures(id)
      return { ok: true, data: list.map((procedure) => ({ id: procedure.id, title: procedure.title, printerModels: procedure.printerModels, category: procedure.category, summary: procedure.summary, source: procedure.source })) }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('maintenance:procedure', async (_event, procedureId: string) => {
    try { return { ok: true, data: await maintenance.getProcedure(procedureId) } }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('maintenance:request', async (_event, input: { deviceId: string; taskId: string; note?: string; parts?: string[]; attachmentIds?: string[] }) => {
    try {
      if (!input?.deviceId || !input?.taskId) throw new Error('Не указан принтер или задача обслуживания.')
      return { ok: true, data: await maintenance.requestRecord(input.deviceId, input.taskId, { note: input.note, parts: input.parts, attachmentIds: input.attachmentIds }) }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('maintenance:confirm', async (_event, deviceId: string, pendingId: string) => {
    try { return { ok: true, data: await maintenance.confirmRecord(deviceId, pendingId) } }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('maintenance:cancel', async (_event, deviceId: string, pendingId: string) => {
    try { return { ok: true, data: await maintenance.cancelRecord(deviceId, pendingId) } }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('knowledge:search', async (_event, query: string, printerId?: string) => {
    try {
      const id = printerId || projectService.getActive().printerId
      return { ok: true, data: await knowledge.search(query, id) }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('knowledge:article', async (_event, articleId: string) => {
    try {
      const article = await knowledge.getArticle(articleId)
      if (!article) throw new Error('Статья не найдена.')
      return { ok: true, data: article }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('maintenance:check-photo', async (_event, deviceId: string, procedureId: string, stepIndex: number, photoIds: string[]) => {
    try {
      const device = devices.get(deviceId)
      const procedure = await maintenance.getProcedure(procedureId)
      if (procedure.printerModels.length > 0 && (!device.profileId || !procedure.printerModels.includes(device.profileId))) {
        throw new Error(`Процедура «${procedure.title}» не заявлена для этой модели принтера.`)
      }
      const step = procedure.steps[Number(stepIndex)]
      if (!step) throw new Error('Шаг процедуры не найден.')
      const project = projectService.getActive()
      const ids = Array.isArray(photoIds) ? [...new Set(photoIds)].slice(0, 4) : []
      if (ids.length === 0) throw new Error('Прикрепите хотя бы одну фотографию текущего шага.')
      const attachments = ids.map((id) => projectService.getAttachment(project.id, id))
      const report = await vision.analyze(attachments, 'Проверь фотографию текущего шага обслуживания. Определи узел, видимые ошибки/загрязнения и что делать дальше. Не утверждай внутренний дефект без видимых признаков.', {
        mode: 'equipment',
        procedureContext: `Процедура «${procedure.title}», шаг ${Number(stepIndex) + 1}: ${step.title}. ${step.body}. Источник: ${procedure.source.url}`
      })
      return { ok: true, data: { report: report.report } }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('calibration:apply', async (_event, input) => {
    try {
      if (!input || !input.kind) throw new Error('Не указан тип калибровки.')
      return { ok: true, data: await calibration.apply(input) }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('calibration:prepare-temperature', async (_event, materialId?: string) => {
    try {
      return { ok: true, data: await calibration.prepareTemperatureTest(materialId) }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('calibration:prepare-retraction', async (_event, materialId?: string) => {
    try {
      return { ok: true, data: await calibration.prepareRetractionTest(materialId) }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('calibration:prepare-volumetric', async (_event, materialId?: string) => {
    try {
      return { ok: true, data: await calibration.prepareVolumetricTest(materialId) }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('calibration:print-volumetric', async (_event, deviceId, materialId?: string) => {
    try {
      return { ok: true, data: await calibration.printVolumetricTest(deviceId, materialId) }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('calibration:print-retraction', async (_event, deviceId, materialId?: string) => {
    try {
      return { ok: true, data: await calibration.printRetractionTest(deviceId, materialId) }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('calibration:prepare-pa', async (_event, materialId?: string) => {
    try {
      return { ok: true, data: await calibration.preparePressureAdvanceTest(materialId) }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('calibration:print-pa', async (_event, deviceId, materialId?: string) => {
    try {
      return { ok: true, data: await calibration.printPressureAdvanceTest(deviceId, materialId) }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('calibration:print-temperature', async (_event, deviceId, materialId?: string) => {
    try {
      return { ok: true, data: await calibration.printTemperatureTest(deviceId, materialId) }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('calibration:print-flow', async (_event, deviceId, materialId?: string) => {
    try {
      return { ok: true, data: await calibration.printFlowTest(deviceId, materialId) }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('calibration:open-test', async (_event, kind) => {
    try {
      return { ok: true, data: await calibration.openTest(kind) }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('calibration:prepare-support-test', async (_event, variant?: 'quick' | 'full') => {
    try {
      const project = projectService.getActive()
      const file = variant === 'full' ? 'support-test.stl' : 'support-test-quick.stl'
      const sample = join(resourcesRoot(), 'samples', file)
      if (!existsSync(sample)) throw new Error('Файл теста поддержек не найден.')
      const imported = await projectService.importModel(project.id, sample, variant === 'full' ? 'Тест поддержек — полный' : 'Тест поддержек — быстрый')
      broadcastProject()
      return { ok: true, data: imported.project }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('calibration:print-object-test', async (_event, kind: 'support_top_z' | 'bridge_flow', deviceId?: string, materialId?: string) => {
    try {
      return { ok: true, data: await calibration.printObjectTest(kind, deviceId, materialId) }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('calibration:prepare-flow', async (_event, materialId?: string) => {
    try {
      return { ok: true, data: await calibration.prepareFlowTest(materialId) }
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.handle('settings:open-orca', async () => {
    try { await orca.openApp(); return { ok: true } }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
  })

  ipcMain.on('window:minimize', () => mainWindow?.minimize())
  ipcMain.on('window:toggle-maximize', () => {
    if (!mainWindow) return
    if (mainWindow.isMaximized()) mainWindow.unmaximize()
    else mainWindow.maximize()
  })
  ipcMain.on('window:close', () => mainWindow?.close())
}

async function bootstrapServices(): Promise<void> {
  initLogger(userDataRoot())
  logInfo('app.bootstrap.start', { version: app.getVersion(), packaged: app.isPackaged })
  settingsService = new SettingsService(userDataRoot())
  await settingsService.load()
  profileRepo = new ProfileRepository(resourcesRoot())
  materialRepo = new MaterialRepository(userDataRoot(), profileRepo)
  await materialRepo.initialize()
  projectService = new ProjectService(
    userDataRoot(),
    resourcesRoot(),
    () => settingsService.get().activeProjectId,
    async (id) => settingsService.setActiveProject(id)
  )
  await projectService.initialize()
  orca = new OrcaService(settingsService)
  const secureStore = {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (value: string) => safeStorage.encryptString(value).toString('base64'),
    decrypt: (value: string) => safeStorage.decryptString(Buffer.from(value, 'base64'))
  }
  devices = new DeviceManager(userDataRoot(), secureStore, profileRepo, (filamentCode) => materialRepo.byFilamentCode(filamentCode)?.id ?? null, () => projectService.getActive().settings)
  await devices.initialize()
  octoprint = new OctoPrintManager(userDataRoot(), secureStore, () => { void broadcastBootstrap() })
  await octoprint.list()
  await projectService.reconcileDevices(new Set(devices.list().map((device) => device.id)))
  await syncActiveDeviceSettings()
  jobs = new JobService(projectService, devices, () => {
    broadcastProject()
    void broadcastBootstrap()
  })
  slices = new SliceService(projectService, profileRepo, orca, settingsService, jobs, devices)
  cut = new CutService(projectService, orca)
  geometry = new GeometryService(projectService)
  knowledge = new KnowledgeRepository(resourcesRoot())
  maintenance = new MaintenanceService(userDataRoot(), devices, projectService, knowledge, () => void broadcastBootstrap())
  calibration = new CalibrationService(projectService, maintenance, devices, profileRepo, orca)
  const tools = new ToolRegistry(projectService, geometry, slices, orca, profileRepo, materialRepo, devices, knowledge, maintenance, calibration, cut)
  photos = new PhotoService(projectService)
  vision = new VisionService(settingsService, projectService, photos)
  ai = new AIService(settingsService, projectService, tools, orca, vision, devices, {
    emit: (event) => {
      send('ai:event', event)
      if (event.type === 'run-complete' && event.message.visionReport) {
        const project = projectService.getActive()
        if (project.deviceId) {
          const report = event.message.visionReport
          void maintenance.recordDiagnostic(project.deviceId, {
            subject: report.subject === 'equipment' ? 'equipment' : 'print',
            summary: report.summary,
            causes: report.findings.flatMap((finding) => finding.probableCauses),
            recommendations: report.recommendations,
            photoIds: report.photoIds
          }).catch(() => undefined)
        }
      } else if (event.type === 'run-complete' && event.message.text && event.message.steps?.some((step) => ['planner_history', 'get_maintenance_status'].includes(step.name))) {
        const project = projectService.getActive()
        if (project.deviceId) {
          void maintenance.recordDiagnostic(project.deviceId, {
            subject: 'text',
            summary: event.message.text.slice(0, 3000),
            causes: [],
            recommendations: [],
            photoIds: []
          }).catch(() => undefined)
        }
      }
    },
    projectUpdated: () => broadcastProject()
  })
  updater = new UpdaterService({
    send: (status) => send('update:status', status),
    hasActivePrint
  })
  devices.onChange((list) => {
    send('devices:updated', list)
    for (const device of list) {
      if (device.connection === 'online') void jobs.syncFromDevice(device).catch(() => undefined)
    }
    try {
      const project = projectService.getActive()
      const activeDevice = list.find((device) => device.id === project.deviceId)
      if (activeDevice?.materialSource === 'auto' && activeDevice.defaultMaterialId === project.materialId) {
        const filament = activeDevice.filaments.find((item) => materialRepo.byFilamentCode(item.rawCode)?.id === activeDevice.defaultMaterialId)
        if (filament?.color && filament.color.toUpperCase() !== (project.materialColor ?? '').toUpperCase()) {
          void projectService.setMaterial(project.id, project.materialId, filament.color)
            .then((updated) => { if (projectService.getActive().id === updated.id) send('project:updated', updated) })
            .catch(() => undefined)
        }
      }
    } catch {
      // Startup and shutdown can race with an active project transition.
    }
  })
  // Bambu's MQTT deltas often omit mc_percent/layer_num. Without a periodic
  // full status request the UI freezes on the values from the initial pushall.
  let deviceRefreshBusy = false
  const deviceRefreshTimer = setInterval(() => {
    if (deviceRefreshBusy) return
    deviceRefreshBusy = true
    void devices.refreshAll().finally(() => { deviceRefreshBusy = false })
  }, 15_000)
  deviceRefreshTimer.unref?.()

  // A printer may already be online and FINISH/IDLE before the onChange
  // subscription is installed; reconcile once after startup as well.
  for (const device of devices.list()) {
    if (device.connection === 'online') void jobs.syncFromDevice(device).catch(() => undefined)
  }
  setInterval(() => {
    for (const device of devices.list()) {
      if (device.connection === 'online') void jobs.syncFromDevice(device).catch(() => undefined)
    }
  }, 5_000)
}

app.whenReady().then(async () => {
  try {
    Menu.setApplicationMenu(null)
    await bootstrapServices()
    registerIpc()
    createWindow()
    updater.start()
    if (process.env.DSH_3DPRINT_TEST_HIDDEN !== '1' && process.env.DSH_3DPRINT_NO_DISCOVERY !== '1') {
      setTimeout(() => {
        void devices.autoConnectConfigured().catch(() => undefined)
        void devices.discover(3500).catch(() => undefined)
      }, 1500)
    }
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  } catch (error) {
    const message = error instanceof Error ? error.stack || error.message : String(error)
    dialog.showErrorBox('3dprintAI — ошибка запуска', message)
    app.quit()
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  updater?.dispose()
  void devices?.shutdown().catch(() => undefined)
  void octoprint?.shutdown().catch(() => undefined)
})
