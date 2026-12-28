import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, stat, writeFile, copyFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { EmbeddedModelSettings, GcodeOptimizationResult, GcodePreview, GcodeValidation, MaterialInfo, OrcaStatus, PlateSliceSummary, PrinterInfo, PurgeMatrix, SettingsVerification, SlicePlatesOutcome, SliceRecord, SliceRequest, SliceStats } from '../../shared/types'
import type { PrintSettings } from '../../shared/types'
import { getMaterial, getPrinter } from './catalog'
import { inspectMultiColorGcode, parseGcode, parsePurgeMatrix, parseSliceStats, rewriteGcodeSingleFilamentIndex, rewriteThreeMFGcodeSingleFilamentIndex, validateGcode } from './gcode'
import { optimizeGcode } from './gcodeOptimize'
import { boundsOfPositions } from './mesh'
import { buildPlate3MF, packPlates, type PlateItem, type PlatePlan } from './platePlanner'
import type { ProfileRepository } from './profiles'
import { ProfileError, supportQualityFor } from './profiles'
import type { DeviceManager } from './devices'
import type { JobService } from './jobs'
import { activeVersion, latestSlice, type ProjectService } from './projects'
import type { SettingsService } from './settings'
import { planAdaptiveSpeeds } from './speedPlanner'
import { adaptEmbeddedProfile, clampSpeedsToFlow } from './profileAdaptation'
import { parseEmbeddedSettings, readThreeMFFlushMatrix, renumberThreeMFExtruders, sanitize3MFProjectSettings } from './threeMF'

export interface SliceOutcome {
  slice: SliceRecord
  project: ReturnType<ProjectService['getActive']>
  profiles?: string[]
}

export interface SliceProgress {
  stage: string
  percent: number
  message: string
}

export class OrcaService {
  private versionCache = new Map<string, { mtimeMs: number; version: string }>()

  constructor(private readonly settings: SettingsService) {}

  executable(configuredPath?: string): string | null {
    const configured = configuredPath ?? this.settings.get().orcaPath
    const candidates = [
      configured,
      'C:\\Program Files\\OrcaSlicer\\orca-slicer.exe',
      join(process.env.LOCALAPPDATA || '', 'OrcaSlicer', 'orca-slicer.exe')
    ].filter(Boolean)
    return candidates.find((candidate) => existsSync(candidate)) ?? null
  }

  async version(): Promise<string | null> {
    const exe = this.executable()
    if (!exe) return null
    try {
      const info = await stat(exe)
      const cached = this.versionCache.get(exe)
      if (cached && cached.mtimeMs === info.mtimeMs) return cached.version
      let version = (await this.versionFromLatestLog()) || ''
      if (!version) {
        version = (await this.runPowerShellVersion(exe)).trim()
      }
      version = version.replace(/^OrcaSlicer[\s-]*/i, '').replace(/^v/i, '').trim()
      if (!version || /^orca\s*slicer$/i.test(version)) version = ''
      this.versionCache.set(exe, { mtimeMs: info.mtimeMs, version })
      return version || null
    } catch {
      return null
    }
  }

  private async versionFromLatestLog(): Promise<string> {
    const dir = join(process.env.APPDATA || '', 'OrcaSlicer', 'log')
    if (!existsSync(dir)) return ''
    try {
      const files = await readdir(dir)
      const logs = await Promise.all(files.filter((name) => /^debug_.*\.log/i.test(name)).map(async (name) => {
        const path = join(dir, name)
        const info = await stat(path)
        return { path, mtime: info.mtimeMs }
      }))
      logs.sort((a, b) => b.mtime - a.mtime)
      for (const item of logs.slice(0, 3)) {
        const content = await readFile(item.path, 'utf8')
        const match = content.slice(0, 5000).match(/Current OrcaSlicer Version\s+([0-9][0-9A-Za-z.\-+]*)/i)
        if (match) return match[1]
      }
    } catch {
      // Fall back to file metadata/version text when logs are unavailable.
    }
    return ''
  }

  async status(): Promise<OrcaStatus> {
    const exe = this.executable()
    if (!exe) {
      return { available: false, version: null, path: null, message: 'OrcaSlicer не найден. Укажите путь в настройках.' }
    }
    const version = await this.version()
    return {
      available: true,
      version,
      path: exe,
      message: version ? `OrcaSlicer ${version} подключён` : 'OrcaSlicer найден'
    }
  }

  private runPowerShellVersion(exe: string): Promise<string> {
    return new Promise((resolve) => {
      const script = `(Get-Item -LiteralPath '${exe.replace(/'/g, "''")}').VersionInfo.ProductVersion`
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true })
      let output = ''
      child.stdout.on('data', (chunk) => { output += chunk.toString('utf8') })
      child.on('error', () => resolve(''))
      child.on('close', () => resolve(output))
      setTimeout(() => { child.kill(); resolve('') }, 5000)
    })
  }

  async slice(input: { modelPath: string; outputDir: string; profilesDir: string; logPath: string; settingsPath?: string; filamentPath?: string; filamentPaths?: string[]; effectivePath: string }): Promise<{ ok: boolean; exitCode: number | null; stderr: string; stdout: string; gcodePath: string | null; threeMfPath: string | null; statsPath: string | null; effectivePath: string | null; durationMs: number }> {
    const exe = this.executable()
    if (!exe) throw new Error('OrcaSlicer не найден. Укажите путь к orca-slicer.exe в настройках.')
    await mkdir(input.outputDir, { recursive: true })
    const args = [
      '--slice', '0',
      '--outputdir', input.outputDir,
      '--export-statistics',
      '--export-settings', input.effectivePath,
      '--export-3mf', 'plate_1.3mf'
    ]
    // Bambu Studio 2.9+ writes a 3MF file version newer than our OrcaSlicer CLI (2.5.2).
    // Without this flag the CLI aborts with CLI_FILE_VERSION_NOT_SUPPORTED (-24) before slicing.
    // The result is still checked by validateGcode / inspectMultiColorGcode afterwards.
    if (input.modelPath.toLowerCase().endsWith('.3mf')) args.push('--allow-newer-file')
    if (input.settingsPath) args.push('--load-settings', input.settingsPath)
    const filamentList = input.filamentPaths?.length ? input.filamentPaths.join(';') : input.filamentPath
    if (filamentList) args.push('--load-filaments', filamentList)
    args.push('--logfile', input.logPath, input.modelPath)
    const started = Date.now()
    return new Promise((resolve, reject) => {
      const child = spawn(exe, args, { cwd: input.profilesDir, windowsHide: true })
      let stdout = ''
      let stderr = ''
      let settled = false
      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true
          child.kill()
          reject(new Error('OrcaSlicer не завершил слайсинг за 15 минут.'))
        }
      }, 15 * 60_000)
      child.stdout?.on('data', (chunk) => { stdout += chunk.toString('utf8'); if (stdout.length > 200_000) stdout = stdout.slice(-200_000) })
      child.stderr?.on('data', (chunk) => { stderr += chunk.toString('utf8'); if (stderr.length > 200_000) stderr = stderr.slice(-200_000) })
      child.on('error', (error) => {
        if (settled) return
        settled = true
        clearTimeout(timeout)
        reject(error)
      })
      child.on('close', async (code) => {
        if (settled) return
        settled = true
        clearTimeout(timeout)
        try {
          const files = await readdir(input.outputDir)
          const gcode = files.find((name) => name.toLowerCase().endsWith('.gcode')) ?? null
          const threeMf = files.find((name) => name.toLowerCase().endsWith('.3mf')) ?? null
          const statsFile = files.find((name) => name.toLowerCase().endsWith('.statistics.json')) ?? null
          resolve({
            // Orca sometimes exits non-zero on harmless config warnings while
            // still producing a complete G-code. The file is the real result.
            ok: Boolean(gcode),
            exitCode: code,
            stderr,
            stdout,
            gcodePath: gcode ? join(input.outputDir, gcode) : null,
            threeMfPath: threeMf ? join(input.outputDir, threeMf) : null,
            statsPath: statsFile ? join(input.outputDir, statsFile) : null,
            effectivePath: existsSync(input.effectivePath) ? input.effectivePath : null,
            durationMs: Date.now() - started
          })
        } catch (error) {
          reject(error)
        }
      })
    })
  }

  async openApp(): Promise<void> {
    const exe = this.executable()
    if (!exe) throw new Error('OrcaSlicer не найден.')
    const child = spawn(exe, [], { detached: true, stdio: 'ignore', windowsHide: false })
    child.unref()
  }

  async openInOrca(path: string): Promise<void> {
    const exe = this.executable()
    if (!exe) throw new Error('OrcaSlicer не найден.')
    const child = spawn(exe, [path], { detached: true, stdio: 'ignore', windowsHide: false })
    child.unref()
  }
}

export class SliceService {
  constructor(
    private readonly projects: ProjectService,
    private readonly profiles: ProfileRepository,
    private readonly orca: OrcaService,
    private readonly settings: SettingsService,
    private readonly jobs: JobService,
    private readonly devices?: DeviceManager
  ) {}

  /** Author's 3MF profile, re-read for versions imported before it was stored. */
  private async embeddedProfileFor(
    projectId: string,
    version: { sourcePath: string; embeddedSettings?: EmbeddedModelSettings }
  ): Promise<EmbeddedModelSettings | undefined> {
    const embedded = version.embeddedSettings
    if (!embedded || embedded.profile) return embedded
    try {
      const source = this.projects.resolveProjectFile(projectId, version.sourcePath)
      const parsed = parseEmbeddedSettings(await readFile(source))
      if (parsed?.profile) return { ...embedded, profile: parsed.profile, filamentType: parsed.filamentType }
    } catch { /* no author profile — slice with our settings as before */ }
    return embedded
  }

  /**
   * Adopt the author's geometry/speeds while keeping our filament calibration.
   * Persists the settings so the slice matches the device settings.
   */
  private async applyEmbeddedAdaptation(
    projectId: string,
    settings: PrintSettings,
    embedded: EmbeddedModelSettings | undefined,
    material: { name: string; type: string },
    activeDevice: { id: string } | undefined,
    onProgress?: (progress: SliceProgress) => void
  ): Promise<string[]> {
    if (!embedded?.profile) return []
    const adapted = adaptEmbeddedProfile(settings, embedded, material)
    if (!adapted) return []
    Object.assign(settings, adapted.settings)
    onProgress?.({ stage: 'profiles', percent: 11, message: 'Адаптирую профиль автора 3MF под ваш пластик…' })
    if (activeDevice) await this.devices?.updateDevice(activeDevice.id, { settings: { ...settings } })
    await this.projects.updatePrintSettings(projectId, { ...settings })
    return adapted.changes
  }

  async sliceActive(request: SliceRequest = {}, onProgress?: (progress: SliceProgress) => void): Promise<SliceOutcome> {
    return this.slice(this.projects.getActive().id, request, onProgress)
  }

  async slice(projectId: string, request: SliceRequest = {}, onProgress?: (progress: SliceProgress) => void): Promise<SliceOutcome> {
    const project = await this.projects.openProject(projectId)
    const modelId = request.modelId ?? project.activeModelId
    if (!modelId) throw new Error('В проекте нет модели для слайсинга.')
    const model = project.models.find((m) => m.id === modelId)
    if (!model) throw new Error('Выбранная модель не найдена.')
    const version = activeVersion(project, modelId)
    if (!version) throw new Error('Нет доступной версии модели.')
    const printer = getPrinter(request.printerId ?? project.printerId)
    const material = getMaterial(request.materialId ?? project.materialId)
    const materialColor = (request.materialId && request.materialId !== project.materialId ? material.color : project.materialColor || material.color)
    const activeDevice = project.deviceId ? this.devices?.get(project.deviceId) : undefined
    const baseSettings = activeDevice
      ? { ...activeDevice.settings, nozzleDiameter: activeDevice.nozzleDiameter }
      : project.settings
    const settings = { ...baseSettings, nozzleDiameter: baseSettings.nozzleDiameter ?? printer.nozzleDiameter, ...(request.settings ?? {}) }
    const materialAvailability = this.profiles.materialAvailability(material.id, printer.id)
    if (!materialAvailability.ready) {
      throw new Error(`Материал ${material.name} не имеет проверенного профиля для ${printer.name}. ${materialAvailability.note ?? ''} Слайсинг остановлен, чтобы не подставить другие настройки.`)
    }
    // «Умная подготовка» встроена в нарезку — отдельная кнопка не нужна.
    // Берём материальный пресет, затем сохранённую калибровку и (ниже) профиль
    // автора из 3MF, если он есть.
    if (!request.settings) {
      Object.assign(settings, await this.profiles.smartSettings(printer.id, material.id, settings))
      const calibrated = project.deviceId
        ? this.devices?.materialCalibration(project.deviceId, material.id, settings.nozzleDiameter ?? printer.nozzleDiameter)
        : null
      if (calibrated) Object.assign(settings, calibrated)
      if (!version.embeddedSettings) {
        // Без авторского профиля решение о поддержках принимаем по нависаниям.
        const overhang = version.analysis.overhangPercent ?? 0
        const angle = overhang > 10 ? 50 : 55
        if (overhang < 3) {
          Object.assign(settings, { supports: 'off' as const, supportAngle: angle })
        } else {
          Object.assign(settings, {
            supports: 'tree' as const, supportAngle: angle, supportPlacement: 'buildplate' as const,
            supportTopZDistance: 0.2, supportBottomZDistance: 0.3, supportInterfaceLayers: 4,
            supportInterfaceSpacing: 0.2, supportInterfacePattern: 'concentric' as const, supportIroning: true,
            supportObjectXyDistance: 0.25, bridgeSpeed: 30, bridgeFlow: 1.1, supportBasePatternSpacing: 3
          })
        }
      }
      if (activeDevice) await this.devices?.updateDevice(activeDevice.id, { settings: { ...settings } })
      await this.projects.updatePrintSettings(project.id, { ...settings })
    }
    let speedPlan: SliceRecord['speedPlan']
    if ((settings.speedMode ?? 'auto') === 'auto') {
      const profileSpeeds = await this.profiles.speedDefaults(printer.id, settings.nozzleDiameter ?? printer.nozzleDiameter)
      const plan = planAdaptiveSpeeds({ profile: profileSpeeds, material, analysis: version.analysis, settings })
      Object.assign(settings, plan.settings, { speedMode: 'auto' })
      speedPlan = { strategy: plan.strategy, notes: plan.notes, sources: plan.sources }
      onProgress?.({ stage: 'profiles', percent: 10, message: `Стратегия скоростей: ${plan.strategy} (${plan.notes[0]})` })
    }
    // The author's 3MF profile knows the geometry (brim, supports, walls…),
    // but its filament values (PLA 220 °C etc.) must not override our
    // material and its calibration. Adopt the geometry part only.
    const adaptationNotes = request.settings
      ? []
      : await this.applyEmbeddedAdaptation(
          project.id, settings, await this.embeddedProfileFor(project.id, version), material, activeDevice, onProgress
        )
    // Supports are decided by the app from the overhang analysis, never by the
    // author's profile: enable tree supports when the overhang is significant by
    // area (not only by percentage — 200 mm² can be < 1% of the surface).
    if (!request.settings) {
      const overhangPercent = version.analysis.overhangPercent ?? 0
      const overhangArea = version.analysis.overhangAreaMm2 ?? 0
      const before = settings.supports
      const settingsBefore = JSON.stringify(settings)
      if (overhangPercent >= 3 || overhangArea >= 50) {
        Object.assign(settings, {
          supports: 'tree' as const,
          supportPlacement: 'buildplate' as const,
          ...supportQualityFor(material.type),
          supportAngle: overhangPercent > 10 ? 50 : 55
        })
        if (before !== 'tree') adaptationNotes.push(`Поддержки включены автоматически: нависания ${overhangPercent.toFixed(2)}% (${Math.round(overhangArea)} мм²).`)
      } else if (before !== 'off') {
        settings.supports = 'off'
        adaptationNotes.push(`Поддержки выключены: нависания ${overhangPercent.toFixed(2)}% (${Math.round(overhangArea)} мм²) ниже порога.`)
      }
      if (JSON.stringify(settings) !== settingsBefore) {
        if (activeDevice) await this.devices?.updateDevice(activeDevice.id, { settings: { ...settings } })
        await this.projects.updatePrintSettings(project.id, { ...settings })
      }
    }
    // Preset speeds (e.g. after a move the model loses the author's 3MF profile)
    // must still respect the material's max volumetric flow for the current
    // layer height — otherwise the slice peaks above the limit.
    const autoFlowNotes = request.settings ? [] : clampSpeedsToFlow(settings)
    if (autoFlowNotes.length > 0) {
      if (activeDevice) await this.devices?.updateDevice(activeDevice.id, { settings: { ...settings } })
      await this.projects.updatePrintSettings(project.id, { ...settings })
    }

    const dims = version.analysis.dimensions
    if (dims.x > printer.buildVolume.x + 0.01 || dims.y > printer.buildVolume.y + 0.01 || dims.z > printer.buildVolume.z + 0.01) {
      throw new Error(`Модель ${dims.x}×${dims.y}×${dims.z} мм не помещается в рабочую область ${printer.name} (${printer.buildVolume.x}×${printer.buildVolume.y}×${printer.buildVolume.z} мм).`)
    }
    const meshBuffer = await this.projects.readGeometry(project.id, modelId, version.id)
    const bbox = boundsOfPositions(new Float32Array(meshBuffer.buffer.buffer, meshBuffer.buffer.byteOffset, meshBuffer.buffer.byteLength / 4))
    if (bbox.min.x < -0.6 || bbox.min.y < -0.6 || bbox.min.z < -0.6 ||
        bbox.max.x > printer.buildVolume.x + 0.6 || bbox.max.y > printer.buildVolume.y + 0.6 || bbox.max.z > printer.buildVolume.z + 0.6) {
      throw new Error(`Модель расположена за пределами стола ${printer.name}. Отцентрируйте её или уменьшите.`)
    }
    if (!version.analysis.watertight) {
      // OrcaSlicer can still repair some meshes, but we do not silently claim a clean model.
      onProgress?.({ stage: 'check', percent: 8, message: 'Модель негерметична — OrcaSlicer попробует исправить её при слайсинге.' })
    }
    onProgress?.({ stage: 'profiles', percent: 12, message: 'Готовлю профили принтера и материала…' })
    const multiMaterial = Boolean(version.materials && version.materials.maxExtruder > 1)
    // After an import/cut some colour zones can be empty (no triangles). They must
    // not require a spool in AMS: the G-code only lists the extruders actually used.
    const usedExtruders = [...new Set((version.triangleExtruders ?? []).filter((value) => value > 0))].sort((left, right) => left - right)
    // Some A1 firmware ignores ams_mapping when the G-code filament list is sparse
    // (e.g. `; filament: 1,3`). Bake the chosen AMS slots into the model: renumber
    // the colour zones so that filament index == AMS slot index.
    let sliceColors: string[] = version.materials?.colors ?? []
    let sliceUsedExtruders = usedExtruders
    let extruderRemap: Map<number, number> | null = null
    if (multiMaterial && activeDevice) {
      const candidate = new Map<number, number>()
      let valid = true
      for (const extruder of usedExtruders) {
        const color = (version.materials?.colors?.[extruder - 1] ?? '').toLowerCase()
        const slot = activeDevice.slots.find((item) => item.source === 'ams' && item.status === 'loaded' && item.materialId === material.id && item.color?.toLowerCase() === color)
        if (!slot) { valid = false; break }
        candidate.set(extruder, slot.index + 1)
      }
      if (valid && candidate.size > 0 && [...candidate].some(([from, to]) => from !== to) && new Set(candidate.values()).size === candidate.size) {
        extruderRemap = candidate
      }
    }
    if (extruderRemap) {
      sliceUsedExtruders = usedExtruders.map((extruder) => extruderRemap!.get(extruder) ?? extruder).sort((left, right) => left - right)
      sliceColors = version.materials!.colors.map((color, index) => {
        const source = [...extruderRemap!].find(([, to]) => to === index + 1)
        if (source) return version.materials!.colors[source[0] - 1]
        const slot = activeDevice?.slots.find((item) => item.index === index && item.source === 'ams')
        return slot?.color ?? color
      })
    }
    if (multiMaterial && !this.profiles.hasAmsProfile(printer.id)) {
      throw new Error('Для многокрасочной печати нужен профиль Bambu Studio/OrcaSlicer с AMS-макросами. Установите Bambu Studio или выберите принтер с AMS-профилем.')
    }
    const flushNotes: string[] = []
    if (multiMaterial) {
      const filamentCount = version.materials!.colors.length
      if (!settings.flushVolumesMatrix || settings.flushVolumesMatrix.length !== filamentCount * filamentCount) {
        // The stored matrix belongs to a slice with another filament count.
        const sourcePath = this.projects.resolveProjectFile(project.id, version.sourcePath)
        const from3mf = existsSync(sourcePath) ? readThreeMFFlushMatrix(await readFile(sourcePath)) : null
        const use3mf = Boolean(from3mf && from3mf.length === filamentCount * filamentCount)
        settings.flushVolumesMatrix = use3mf
          ? from3mf!
          : Array.from({ length: filamentCount * filamentCount }, (_, index) => (Math.floor(index / filamentCount) === index % filamentCount ? 0 : 280))
        if (activeDevice) await this.devices?.updateDevice(activeDevice.id, { settings: { ...settings } })
        await this.projects.updatePrintSettings(project.id, { ...settings })
        flushNotes.push(`Матрица очистки: под ${filamentCount} филамента взята матрица ${filamentCount}×${filamentCount} ${use3mf ? 'из 3MF' : 'по умолчанию'}.`)
      }
    }
    const supportSlotSetting = settings.supportFilamentSlot
    const supportSlot = !multiMaterial && settings.supports !== 'off' && supportSlotSetting != null
      ? activeDevice?.slots.find((slot) => slot.index === supportSlotSetting && slot.status === 'loaded' && slot.materialId && slot.color)
      : undefined
    const useSupportFilament = Boolean(supportSlot)
    const sliceId = crypto.randomUUID()
    const sliceDir = join(this.projects.getActiveDir(), 'slices', sliceId)
    const profileDir = join(sliceDir, 'profiles')
    await mkdir(profileDir, { recursive: true })
    const prepared = multiMaterial
      ? await this.profiles.writeMultiProfiles(profileDir, printer, material, settings, sliceColors)
      : useSupportFilament
        ? await this.profiles.writeSupportProfiles(profileDir, printer, material, settings, materialColor, { materialId: supportSlot!.materialId!, color: supportSlot!.color! })
        : await this.profiles.writeProfiles(profileDir, printer, material, settings, materialColor)
    if (multiMaterial) prepared.notes.push('3MF создан более новой версией Bambu Studio: OrcaSlicer запущен с --allow-newer-file, чтобы открыть файл.')
    if (adaptationNotes.length > 0) prepared.notes.push(...adaptationNotes)
    if (autoFlowNotes.length > 0) prepared.notes.push(...autoFlowNotes)
    if (flushNotes.length > 0) prepared.notes.push(...flushNotes)
    const inputPath = join(sliceDir, multiMaterial ? 'input.3mf' : 'input.stl')
    if (multiMaterial) {
      const source = this.projects.resolveProjectFile(project.id, version.sourcePath)
      if (!existsSync(source)) {
        throw new Error('Исходный multi-material 3MF не найден. Многокрасочная печать доступна только для исходной версии 3MF; после поворота/масштаба/ремонта импортируйте 3MF заново.')
      }
      const sanitized = sanitize3MFProjectSettings(await readFile(source))
      let inputBuffer = sanitized.data
      if (extruderRemap) {
        const renumbered = renumberThreeMFExtruders(inputBuffer, extruderRemap)
        inputBuffer = renumbered.data
        if (renumbered.fixes.length > 0) prepared.notes.push(...renumbered.fixes)
      }
      await writeFile(inputPath, inputBuffer)
      if (sanitized.fixes.length > 0) prepared.notes.push(...sanitized.fixes)
    } else {
      const sourceStl = this.projects.resolveProjectFile(project.id, version.stlPath)
      await writeFile(inputPath, await readFile(sourceStl))
    }
    const outputDir = join(sliceDir, 'sliced')
    const logPath = join(sliceDir, 'orca.log')
    const effectivePath = join(sliceDir, 'effective-settings.json')
    onProgress?.({ stage: 'slicing', percent: 22, message: 'OrcaSlicer режет модель — это может занять до минуты…' })
    const startedAt = new Date()
    let result: Awaited<ReturnType<OrcaService['slice']>>
    try {
      result = await this.orca.slice({
        modelPath: inputPath,
        outputDir,
        profilesDir: profileDir,
        logPath,
        settingsPath: prepared.settingsPath,
        filamentPath: prepared.filamentPath,
        filamentPaths: prepared.filamentPaths,
        effectivePath
      })
    } catch (error) {
      const slice: SliceRecord = {
        id: sliceId,
        modelId,
        versionId: version.id,
        printerId: printer.id,
        deviceId: activeDevice?.id ?? project.deviceId ?? undefined,
        materialId: material.id,
        materialColor,
        materialColors: multiMaterial ? sliceColors : useSupportFilament ? [materialColor, supportSlot!.color!] : undefined,
        usedExtruders: multiMaterial ? sliceUsedExtruders : undefined,
        settings,
        status: 'failed',
        createdAt: startedAt.toISOString(),
        durationMs: 0,
        stats: null,
        validation: null,
        profileNotes: prepared.notes,
        speedPlan,
        error: error instanceof Error ? error.message : String(error)
      }
      await this.projects.saveSlice(project.id, slice)
      throw error
    }

    if (result.ok && result.gcodePath && !multiMaterial && materialColor) {
      const slot = activeDevice?.slots.find((item) => item.source === 'ams' && item.status === 'loaded' && item.materialId === material.id && item.color?.toLowerCase() === materialColor.toLowerCase())
      if (slot && slot.index > 0) {
        const changed = await rewriteGcodeSingleFilamentIndex(result.gcodePath, slot.index)
        if (result.threeMfPath) await rewriteThreeMFGcodeSingleFilamentIndex(result.threeMfPath, slot.index)
        if (changed) prepared.notes.push(`G-code: индекс филамента → ${slot.index} (слот ${slot.index + 1}) для одноцветной печати.`)
      }
    }

    onProgress?.({ stage: 'validation', percent: 84, message: 'Проверяю G-code и статистику печати…' })
    if (multiMaterial && result.ok && result.gcodePath) {
      // After a cut/import a 3MF may still list an extruder that has no triangles left
      // (e.g. object-level "extruder 1" while its parts are 2 and 3). Orca then writes
      // fewer filaments than maxExtruder — expect the number actually used.
      const usedExtruders = version.triangleExtruders
        ? new Set(version.triangleExtruders.filter((value) => value > 0)).size
        : 0
      const expectedFilaments = usedExtruders > 1 ? usedExtruders : version.materials!.maxExtruder
      const multi = await inspectMultiColorGcode(result.gcodePath, expectedFilaments)
      if (!multi.ok) {
        throw new Error(`OrcaSlicer не создала многокрасочный G-code: филаментов ${multi.filaments}/${multi.expectedFilaments}, смен инструмента ${multi.toolChanges}, AMS-команд ${multi.amsChanges}, прочисток ${multi.flushBlocks}. Печать остановлена, чтобы не выдать одноцветный G-code за многокрасочный.`)
      }
    }
    let stats: SliceStats | null = null
    try {
      if (result.statsPath) stats = parseSliceStats(JSON.parse(await readFile(result.statsPath, 'utf8')))
    } catch {
      stats = null
    }
    let validation: GcodeValidation | null = null
    let settingsVerification: SettingsVerification[] = []
    if (result.gcodePath) {
      try {
        validation = await validateGcode(result.gcodePath, printer, material, stats, settings)
      } catch (error) {
        validation = {
          status: 'invalid',
          checkedAt: new Date().toISOString(),
          issues: [{ code: 'validation_failed', severity: 'error', title: 'Проверка G-code не выполнена', description: error instanceof Error ? error.message : String(error) }],
          facts: {}
        }
      }
    }
    if (result.gcodePath && result.effectivePath) {
      try {
        const effective = JSON.parse(await readFile(result.effectivePath, 'utf8')) as Record<string, unknown>
        settingsVerification = verifyEffectiveSettings(settings, effective)
        const failed = settingsVerification.filter((item) => !item.applied)
        if (validation && failed.length > 0) {
          validation.issues.push({
            code: 'setting_not_applied',
            severity: 'warning',
            title: 'Часть параметров не подтверждена в effective-settings',
            description: failed.map((item) => `${item.key}: ожидалось ${String(item.requested)}, получено ${String(item.actual)}`).join('; ')
          })
          if (validation.status === 'valid') validation.status = 'warning'
        }
      } catch {
        settingsVerification = []
      }
    }
    if (result.gcodePath) {
      try {
        const filamentData = JSON.parse(await readFile(prepared.filamentPath, 'utf8')) as Record<string, unknown>
        settingsVerification.push(...verifyFilamentSettings(settings, filamentData))
      } catch {
        // The filament profile is generated by this process; a read failure is surfaced by Orca itself.
      }
    }
    const errorText = !result.ok
      ? (result.stderr.trim() || `OrcaSlicer завершился с кодом ${result.exitCode ?? '—'} без G-code.`)
      : undefined
    let purgeMatrix: PurgeMatrix | undefined
    if (result.ok && result.gcodePath) {
      try {
        purgeMatrix = await parsePurgeMatrix(result.gcodePath)
      } catch {
        // The matrix is optional metadata; a read failure must not invalidate a finished slice.
      }
    }
    const modelSlotForSupport = useSupportFilament
      ? activeDevice?.slots.find((slot) => slot.status === 'loaded' && slot.materialId === material.id && slot.color?.toLowerCase() === (materialColor || '').toLowerCase())
      : undefined
    const slice: SliceRecord = {
      id: sliceId,
      modelId,
      versionId: version.id,
      printerId: printer.id,
      deviceId: activeDevice?.id ?? project.deviceId ?? undefined,
      materialId: material.id,
      materialColor,
      materialColors: multiMaterial ? sliceColors : useSupportFilament ? [materialColor, supportSlot!.color!] : undefined,
      usedExtruders: multiMaterial ? sliceUsedExtruders : undefined,
      amsMappingOverride: useSupportFilament && modelSlotForSupport ? [modelSlotForSupport.index, supportSlot!.index] : undefined,
      settings,
      status: result.ok ? 'completed' : 'failed',
      createdAt: startedAt.toISOString(),
      durationMs: result.durationMs,
      gcodePath: result.gcodePath ? this.projects.rel(project.id, result.gcodePath) : undefined,
      threeMfPath: result.threeMfPath ? this.projects.rel(project.id, result.threeMfPath) : undefined,
      statsPath: result.statsPath ? this.projects.rel(project.id, result.statsPath) : undefined,
      settingsPath: this.projects.rel(project.id, prepared.settingsPath),
      logPath: existsSync(logPath) ? this.projects.rel(project.id, logPath) : undefined,
      profileNotes: prepared.notes,
      stats,
      validation,
      settingsVerification,
      purgeMatrix,
      speedPlan,
      error: errorText
    }
    const updated = await this.projects.saveSlice(project.id, slice)
    if (!result.ok) {
      throw new Error(errorText || 'OrcaSlicer не создал G-code.')
    }
    const withJob = await this.jobs.createPrepared(updated, slice).catch((error) => {
      const code = typeof error === 'object' && error && 'code' in error ? String((error as { code?: unknown }).code) : ''
      // A generic profile (Creality, Prusa, ...) has no Bambu device/job.
      // The G-code is still valid; it is uploaded manually through the HTTP bridge.
      if (!activeDevice && !project.deviceId && printer.vendor !== 'Bambu Lab' && (code === 'device_not_found' || code === 'device_unsupported')) {
        return updated
      }
      throw error
    })
    onProgress?.({ stage: 'done', percent: 100, message: 'G-code готов и проверен.' })
    return { slice, project: withJob, profiles: [prepared.settingsPath, prepared.filamentPath] }
  }

  /**
   * Packs all models of the project into the minimum number of plates with
   * 0°/90° rotations, slices each plate as one multi-object 3MF, and creates
   * one print job per plate so the user can print them one after another.
   */
  async slicePlates(projectId: string, request: SliceRequest = {}, onProgress?: (progress: SliceProgress) => void): Promise<SlicePlatesOutcome> {
    const project = await this.projects.openProject(projectId)
    const printer = getPrinter(request.printerId ?? project.printerId)
    const material = getMaterial(request.materialId ?? project.materialId)
    const materialColor = (request.materialId && request.materialId !== project.materialId ? material.color : project.materialColor || material.color)
    const activeDevice = project.deviceId ? this.devices?.get(project.deviceId) : undefined
    const baseSettings = activeDevice
      ? { ...activeDevice.settings, nozzleDiameter: activeDevice.nozzleDiameter }
      : project.settings
    const settings = { ...baseSettings, nozzleDiameter: baseSettings.nozzleDiameter ?? printer.nozzleDiameter, ...(request.settings ?? {}) }
    const materialAvailability = this.profiles.materialAvailability(material.id, printer.id)
    if (!materialAvailability.ready) {
      throw new Error(`Материал ${material.name} не имеет проверенного профиля для ${printer.name}. ${materialAvailability.note ?? ''} Слайсинг остановлен.`)
    }
    let speedPlan: SliceRecord['speedPlan']
    if ((settings.speedMode ?? 'auto') === 'auto') {
      const profileSpeeds = await this.profiles.speedDefaults(printer.id, settings.nozzleDiameter ?? printer.nozzleDiameter)
      const plan = planAdaptiveSpeeds({ profile: profileSpeeds, material, analysis: project.models[0]?.versions[0]?.analysis ?? { dimensions: { x: 0, y: 0, z: 0 } } as any, settings })
      Object.assign(settings, plan.settings, { speedMode: 'auto' })
      speedPlan = { strategy: plan.strategy, notes: plan.notes, sources: plan.sources }
    }

    const skipped: SlicePlatesOutcome['skipped'] = []
    const items: Array<PlateItem & { positions: Float32Array; versionId: string }> = []
    for (const model of project.models) {
      const version = activeVersion(project, model.id)
      if (!version) {
        skipped.push({ id: model.id, name: model.name, reason: 'У модели нет готовой версии.' })
        continue
      }
      if ((version.materials?.maxExtruder ?? 1) > 1) {
        skipped.push({ id: model.id, name: model.name, reason: 'Многокрасочная модель: упаковка пластин пока поддерживает только один материал.' })
        continue
      }
      const dims = version.analysis.dimensions
      if (dims.z > printer.buildVolume.z + 0.01) {
        skipped.push({ id: model.id, name: model.name, reason: `Высота ${dims.z.toFixed(1)} мм больше рабочей области ${printer.buildVolume.z} мм.` })
        continue
      }
      const mesh = await this.projects.readGeometry(project.id, model.id, version.id)
      const positions = new Float32Array(mesh.buffer.buffer, mesh.buffer.byteOffset, mesh.buffer.byteLength / 4)
      items.push({
        id: model.id,
        name: model.name,
        width: dims.x,
        depth: dims.y,
        height: dims.z,
        positions,
        versionId: version.id
      })
    }

    let adaptationNotes: string[] = []
    if (!request.settings) {
      const profileItem = items.find((item) => {
        const model = project.models.find((candidate) => candidate.id === item.id)
        return model ? Boolean(activeVersion(project, model.id)?.embeddedSettings) : false
      })
      if (profileItem) {
        const profileVersion = activeVersion(project, profileItem.id)
        if (profileVersion) {
          adaptationNotes = await this.applyEmbeddedAdaptation(project.id, settings, await this.embeddedProfileFor(project.id, profileVersion), material, activeDevice, onProgress)
        }
      }
    }
    onProgress?.({ stage: 'layout', percent: 8, message: `Раскладываю ${items.length} деталей по пластинам…` })
    const plan = packPlates(items, { bedWidth: printer.buildVolume.x, bedDepth: printer.buildVolume.y })
    skipped.push(...plan.skipped)
    if (plan.plates.length === 0) throw new Error('Ни одна деталь не помещается на стол принтера.')

    const plates: PlateSliceSummary[] = []
    for (const plate of plan.plates) {
      const first = plate.placements[0]
      const firstItem = items.find((item) => item.id === first.id)
      if (!firstItem) throw new Error('Не найдена геометрия для первой детали пластины.')
      const plateLabel = `Пластина ${plate.index}`
      onProgress?.({ stage: 'slicing', percent: 10 + Math.round((plate.index / plan.plates.length) * 75), message: `${plateLabel}: ${plate.placements.length} дет. — режет OrcaSlicer…` })
      const sliceId = crypto.randomUUID()
      const sliceDir = join(this.projects.getActiveDir(), 'slices', sliceId)
      const profileDir = join(sliceDir, 'profiles')
      const outputDir = join(sliceDir, 'sliced')
      await mkdir(profileDir, { recursive: true })
      const prepared = await this.profiles.writeProfiles(profileDir, printer, material, settings, materialColor)
      const inputPath = join(sliceDir, 'input.3mf')
      await writeFile(inputPath, buildPlate3MF(items, plate))
      const startedAt = new Date()
      const result = await this.orca.slice({
        modelPath: inputPath,
        outputDir,
        profilesDir: profileDir,
        logPath: join(sliceDir, 'orca.log'),
        settingsPath: prepared.settingsPath,
        filamentPath: prepared.filamentPath,
        effectivePath: join(sliceDir, 'effective-settings.json')
      })
      let stats: SliceStats | null = null
      try {
        if (result.statsPath) stats = parseSliceStats(JSON.parse(await readFile(result.statsPath, 'utf8')))
      } catch {
        stats = null
      }
      let validation: GcodeValidation | null = null
      if (result.gcodePath) {
        try {
          validation = await validateGcode(result.gcodePath, printer, material, stats, settings)
        } catch (error) {
          validation = {
            status: 'invalid',
            checkedAt: new Date().toISOString(),
            issues: [{ code: 'validation_failed', severity: 'error', title: 'Проверка G-code не выполнена', description: error instanceof Error ? error.message : String(error) }],
            facts: {}
          }
        }
      }
      const slice: SliceRecord = {
        id: sliceId,
        modelId: first.id,
        versionId: firstItem.versionId,
        printerId: printer.id,
        deviceId: activeDevice?.id ?? project.deviceId ?? undefined,
        materialId: material.id,
        materialColor,
        settings,
        status: result.ok ? 'completed' : 'failed',
        createdAt: startedAt.toISOString(),
        durationMs: result.durationMs,
        gcodePath: result.gcodePath ? this.projects.rel(project.id, result.gcodePath) : undefined,
        threeMfPath: result.threeMfPath ? this.projects.rel(project.id, result.threeMfPath) : undefined,
        statsPath: result.statsPath ? this.projects.rel(project.id, result.statsPath) : undefined,
        settingsPath: this.projects.rel(project.id, prepared.settingsPath),
        logPath: existsSync(join(sliceDir, 'orca.log')) ? this.projects.rel(project.id, join(sliceDir, 'orca.log')) : undefined,
        profileNotes: [...prepared.notes, `${plateLabel}: ${plate.placements.length} деталей.`, ...adaptationNotes],
        stats,
        validation,
        speedPlan,
        plateIndex: plate.index,
        plateLabel,
        error: result.ok ? undefined : (result.stderr.trim() || `OrcaSlicer завершился с кодом ${result.exitCode ?? '—'} без G-code.`)
      }
      const updated = await this.projects.saveSlice(project.id, slice)
      if (!result.ok) throw new Error(slice.error || `${plateLabel}: OrcaSlicer не создал G-code.`)
      const withJob = await this.jobs.createPrepared(updated, slice).catch((error) => {
        const code = typeof error === 'object' && error && 'code' in error ? String((error as { code?: unknown }).code) : ''
        if (!activeDevice && !project.deviceId && printer.vendor !== 'Bambu Lab' && (code === 'device_not_found' || code === 'device_unsupported')) return updated
        throw error
      })
      const job = withJob.jobs.find((item) => item.sliceId === slice.id)
      plates.push({
        index: plate.index,
        modelIds: plate.placements.map((placement) => placement.id),
        modelNames: plate.placements.map((placement) => placement.name),
        slice,
        jobId: job?.id
      })
    }
    onProgress?.({ stage: 'done', percent: 100, message: `Готово пластин: ${plates.length}.` })
    const storedPlates = plates.map((summary) => {
      const planPlate = plan.plates.find((item) => item.index === summary.index)
      return {
        id: crypto.randomUUID(),
        index: summary.index,
        modelIds: summary.modelIds,
        placements: (planPlate?.placements ?? []).map((placement) => ({
          modelId: placement.id,
          x: placement.x,
          y: placement.y,
          width: placement.width,
          depth: placement.depth,
          rotation: placement.rotation
        })),
        sliceId: summary.slice.id,
        jobId: summary.jobId
      }
    })
    const updatedProject = await this.projects.setPlates(project.id, storedPlates, storedPlates[0]?.id)
    return { project: updatedProject, plates, skipped }
  }

  /** Computes the packing only and stores the plates without slicing. */
  async planPlates(projectId: string, request: SliceRequest = {}, onProgress?: (progress: SliceProgress) => void): Promise<{ project: SlicePlatesOutcome['project']; skipped: SlicePlatesOutcome['skipped'] }> {
    const project = await this.projects.openProject(projectId)
    const printer = getPrinter(request.printerId ?? project.printerId)
    const material = getMaterial(request.materialId ?? project.materialId)
    const activeDevice = project.deviceId ? this.devices?.get(project.deviceId) : undefined
    const baseSettings = activeDevice
      ? { ...activeDevice.settings, nozzleDiameter: activeDevice.nozzleDiameter }
      : project.settings
    const settings = { ...baseSettings, nozzleDiameter: baseSettings.nozzleDiameter ?? printer.nozzleDiameter, ...(request.settings ?? {}) }
    const materialAvailability = this.profiles.materialAvailability(material.id, printer.id)
    if (!materialAvailability.ready) {
      throw new Error(`Материал ${material.name} не имеет проверенного профиля для ${printer.name}. ${materialAvailability.note ?? ''} Слайсинг остановлен.`)
    }
    const skipped: SlicePlatesOutcome['skipped'] = []
    const items: PlateItem[] = []
    for (const model of project.models) {
      const version = activeVersion(project, model.id)
      if (!version) {
        skipped.push({ id: model.id, name: model.name, reason: 'У модели нет готовой версии.' })
        continue
      }
      if ((version.materials?.maxExtruder ?? 1) > 1) {
        skipped.push({ id: model.id, name: model.name, reason: 'Многокрасочная модель: упаковка пластин пока поддерживает только один материал.' })
        continue
      }
      const dims = version.analysis.dimensions
      if (dims.z > printer.buildVolume.z + 0.01) {
        skipped.push({ id: model.id, name: model.name, reason: `Высота ${dims.z.toFixed(1)} мм больше рабочей области ${printer.buildVolume.z} мм.` })
        continue
      }
      items.push({ id: model.id, name: model.name, width: dims.x, depth: dims.y, height: dims.z })
    }
    onProgress?.({ stage: 'layout', percent: 8, message: `Раскладываю ${items.length} деталей по пластинам…` })
    const plan = packPlates(items, { bedWidth: printer.buildVolume.x, bedDepth: printer.buildVolume.y })
    skipped.push(...plan.skipped)
    if (plan.plates.length === 0) throw new Error('Ни одна деталь не помещается на стол принтера.')
    const storedPlates = plan.plates.map((plate) => ({
      id: crypto.randomUUID(),
      index: plate.index,
      modelIds: plate.placements.map((placement) => placement.id),
      placements: plate.placements.map((placement) => ({
        modelId: placement.id,
        x: placement.x,
        y: placement.y,
        width: placement.width,
        depth: placement.depth,
        rotation: placement.rotation
      }))
    }))
    const updatedProject = await this.projects.setPlates(project.id, storedPlates, storedPlates[0]?.id)
    return { project: updatedProject, skipped }
  }

  /** Slices one stored plate again (after switching plates in the UI). */
  async slicePlate(projectId: string, plateId: string, onProgress?: (progress: SliceProgress) => void): Promise<SliceOutcome> {
    const project = await this.projects.openProject(projectId)
    const plate = project.plates?.find((item) => item.id === plateId)
    if (!plate) throw new Error('Пластина не найдена. Нажмите «Разложить по пластинам», чтобы построить раскладку заново.')
    const printer = getPrinter(project.printerId)
    const material = getMaterial(project.materialId)
    const activeDevice = project.deviceId ? this.devices?.get(project.deviceId) : undefined
    const baseSettings = activeDevice
      ? { ...activeDevice.settings, nozzleDiameter: activeDevice.nozzleDiameter }
      : project.settings
    const settings = { ...baseSettings, nozzleDiameter: baseSettings.nozzleDiameter ?? printer.nozzleDiameter }
    const materialColor = project.materialColor || material.color
    let speedPlan: SliceRecord['speedPlan']
    if ((settings.speedMode ?? 'auto') === 'auto') {
      const profileSpeeds = await this.profiles.speedDefaults(printer.id, settings.nozzleDiameter ?? printer.nozzleDiameter)
      const analysis = project.models.find((model) => plate.modelIds.includes(model.id))?.versions[0]?.analysis
      const plan = planAdaptiveSpeeds({ profile: profileSpeeds, material, analysis: analysis ?? ({ dimensions: { x: 0, y: 0, z: 0 } } as any), settings })
      Object.assign(settings, plan.settings, { speedMode: 'auto' })
      speedPlan = { strategy: plan.strategy, notes: plan.notes, sources: plan.sources }
    }

    const items: Array<PlateItem & { positions: Float32Array; versionId: string }> = []
    for (const placement of plate.placements) {
      const model = project.models.find((item) => item.id === placement.modelId)
      const version = model ? activeVersion(project, model.id) : null
      if (!model || !version) throw new Error('Модель пластины не найдена. Постройте раскладку заново.')
      const mesh = await this.projects.readGeometry(project.id, model.id, version.id)
      items.push({
        id: model.id,
        name: model.name,
        width: placement.width,
        depth: placement.depth,
        height: version.analysis.dimensions.z,
        positions: new Float32Array(mesh.buffer.buffer, mesh.buffer.byteOffset, mesh.buffer.byteLength / 4),
        versionId: version.id
      })
    }
    let adaptationNotes: string[] = []
    const plateProfileVersion = plate.placements
      .map((placement) => project.models.find((model) => model.id === placement.modelId))
      .map((model) => (model ? activeVersion(project, model.id) : null))
      .find((candidate) => candidate?.embeddedSettings)
    if (plateProfileVersion) {
      adaptationNotes = await this.applyEmbeddedAdaptation(project.id, settings, await this.embeddedProfileFor(project.id, plateProfileVersion), material, activeDevice, onProgress)
    }
    const planPlate: PlatePlan = {
      index: plate.index,
      placements: plate.placements.map((placement) => ({
        id: placement.modelId,
        name: project.models.find((model) => model.id === placement.modelId)?.name ?? 'Деталь',
        x: placement.x,
        y: placement.y,
        width: placement.width,
        depth: placement.depth,
        rotation: placement.rotation
      })),
      usedArea: plate.placements.reduce((sum, placement) => sum + placement.width * placement.depth, 0)
    }

    const plateLabel = `Пластина ${plate.index}`
    onProgress?.({ stage: 'slicing', percent: 20, message: `${plateLabel}: ${planPlate.placements.length} дет. — режет OrcaSlicer…` })
    const sliceId = crypto.randomUUID()
    const sliceDir = join(this.projects.getActiveDir(), 'slices', sliceId)
    const profileDir = join(sliceDir, 'profiles')
    await mkdir(profileDir, { recursive: true })
    const prepared = await this.profiles.writeProfiles(profileDir, printer, material, settings, materialColor)
    const inputPath = join(sliceDir, 'input.3mf')
    await writeFile(inputPath, buildPlate3MF(items, planPlate))
    const startedAt = new Date()
    const result = await this.orca.slice({
      modelPath: inputPath,
      outputDir: join(sliceDir, 'sliced'),
      profilesDir: profileDir,
      logPath: join(sliceDir, 'orca.log'),
      settingsPath: prepared.settingsPath,
      filamentPath: prepared.filamentPath,
      effectivePath: join(sliceDir, 'effective-settings.json')
    })
    let stats: SliceStats | null = null
    try {
      if (result.statsPath) stats = parseSliceStats(JSON.parse(await readFile(result.statsPath, 'utf8')))
    } catch {
      stats = null
    }
    let validation: GcodeValidation | null = null
    if (result.gcodePath) {
      try {
        validation = await validateGcode(result.gcodePath, printer, material, stats, settings)
      } catch (error) {
        validation = {
          status: 'invalid',
          checkedAt: new Date().toISOString(),
          issues: [{ code: 'validation_failed', severity: 'error', title: 'Проверка G-code не выполнена', description: error instanceof Error ? error.message : String(error) }],
          facts: {}
        }
      }
    }
    const first = planPlate.placements[0]
    const firstItem = items.find((item) => item.id === first.id)!
    const slice: SliceRecord = {
      id: sliceId,
      modelId: first.id,
      versionId: firstItem.versionId,
      printerId: printer.id,
      deviceId: activeDevice?.id ?? project.deviceId ?? undefined,
      materialId: material.id,
      materialColor,
      settings,
      status: result.ok ? 'completed' : 'failed',
      createdAt: startedAt.toISOString(),
      durationMs: result.durationMs,
      gcodePath: result.gcodePath ? this.projects.rel(project.id, result.gcodePath) : undefined,
      threeMfPath: result.threeMfPath ? this.projects.rel(project.id, result.threeMfPath) : undefined,
      statsPath: result.statsPath ? this.projects.rel(project.id, result.statsPath) : undefined,
      settingsPath: this.projects.rel(project.id, prepared.settingsPath),
      logPath: existsSync(join(sliceDir, 'orca.log')) ? this.projects.rel(project.id, join(sliceDir, 'orca.log')) : undefined,
      profileNotes: [...prepared.notes, `${plateLabel}: ${planPlate.placements.length} деталей.`, ...adaptationNotes],
      stats,
      validation,
      speedPlan,
      plateIndex: plate.index,
      plateLabel,
      error: result.ok ? undefined : (result.stderr.trim() || `OrcaSlicer завершился с кодом ${result.exitCode ?? '—'} без G-code.`)
    }
    const updated = await this.projects.saveSlice(project.id, slice)
    if (!result.ok) throw new Error(slice.error || `${plateLabel}: OrcaSlicer не создал G-code.`)
    const withJob = await this.jobs.createPrepared(updated, slice)
    const job = withJob.jobs.find((item) => item.sliceId === slice.id)
    const nextPlates = (this.projects.getActive().plates ?? []).map((item) => item.id === plate.id ? { ...item, sliceId: slice.id, jobId: job?.id } : item)
    const finalProject = await this.projects.setPlates(project.id, nextPlates, plate.id)
    return { slice, project: finalProject }
  }

  async sliceEmbedded(onProgress?: (progress: SliceProgress) => void): Promise<SliceOutcome> {
    const project = this.projects.getActive()
    const modelId = project.activeModelId
    if (!modelId) throw new Error('В проекте нет модели для слайсинга.')
    const model = project.models.find((item) => item.id === modelId)
    if (!model) throw new Error('Модель не найдена.')
    const version = activeVersion(project, modelId)
    if (!version?.embeddedSettings) throw new Error('В этом 3MF нет встроенных настроек принтера. Импортируйте 3MF, экспортированный из OrcaSlicer с профилем печати.')
    const source = this.projects.resolveProjectFile(project.id, version.sourcePath)
    if (!existsSync(source)) throw new Error('Исходный 3MF не найден. После поворота/масштаба/ремонта импортируйте 3MF заново.')
    const dims = version.analysis.dimensions
    if (dims.x > version.embeddedSettings.buildVolume.x + 0.01 || dims.y > version.embeddedSettings.buildVolume.y + 0.01 || dims.z > version.embeddedSettings.buildVolume.z + 0.01) {
      throw new Error(`Модель ${dims.x}×${dims.y}×${dims.z} мм не помещается в профиль 3MF ${version.embeddedSettings.printerModel} (${version.embeddedSettings.buildVolume.x}×${version.embeddedSettings.buildVolume.y}×${version.embeddedSettings.buildVolume.z} мм).`)
    }
    const sliceId = crypto.randomUUID()
    const sliceDir = join(this.projects.getActiveDir(), 'slices', sliceId)
    await mkdir(sliceDir, { recursive: true })
    const inputPath = join(sliceDir, 'input.3mf')
    await writeFile(inputPath, await readFile(source))
    const outputDir = join(sliceDir, 'sliced')
    const logPath = join(sliceDir, 'orca.log')
    const effectivePath = join(sliceDir, 'effective-settings.json')
    const startedAt = new Date()
    onProgress?.({ stage: 'slicing', percent: 30, message: `OrcaSlicer режет 3MF с профилем ${version.embeddedSettings.printerModel}…` })
    let result: Awaited<ReturnType<OrcaService['slice']>>
    try {
      result = await this.orca.slice({
        modelPath: inputPath,
        outputDir,
        profilesDir: sliceDir,
        logPath,
        effectivePath
      })
    } catch (error) {
      throw error
    }
    let stats: SliceStats | null = null
    if (result.statsPath) {
      try { stats = parseSliceStats(JSON.parse(await readFile(result.statsPath, 'utf8'))) } catch { stats = null }
    }
    let purgeMatrix: PurgeMatrix | undefined
    if (result.ok && result.gcodePath) {
      try { purgeMatrix = await parsePurgeMatrix(result.gcodePath) } catch { /* optional metadata */ }
    }
    const errorText = !result.ok ? (result.stderr.trim() || `OrcaSlicer завершился с кодом ${result.exitCode ?? '—'} без G-code.`) : undefined
    const slice: SliceRecord = {
      id: sliceId,
      modelId,
      versionId: version.id,
      printerId: 'embedded-3mf',
      deviceId: project.deviceId ?? undefined,
      materialId: project.materialId,
      materialColor: project.materialColor ?? undefined,
      settings: project.settings,
      status: result.ok ? 'completed' : 'failed',
      createdAt: startedAt.toISOString(),
      durationMs: result.durationMs,
      gcodePath: result.gcodePath ? this.projects.rel(project.id, result.gcodePath) : undefined,
      threeMfPath: result.threeMfPath ? this.projects.rel(project.id, result.threeMfPath) : undefined,
      statsPath: result.statsPath ? this.projects.rel(project.id, result.statsPath) : undefined,
      settingsPath: this.projects.rel(project.id, effectivePath),
      logPath: existsSync(logPath) ? this.projects.rel(project.id, logPath) : undefined,
      profileNotes: [`Настройки взяты из 3MF: ${version.embeddedSettings.printerModel}, ${version.embeddedSettings.buildVolume.x}×${version.embeddedSettings.buildVolume.y}×${version.embeddedSettings.buildVolume.z} мм.`],
      stats,
      validation: null,
      purgeMatrix,
      embeddedSettings: true,
      error: errorText
    }
    const updated = await this.projects.saveSlice(project.id, slice)
    if (!result.ok) throw new Error(errorText || 'OrcaSlicer не создал G-code.')
    onProgress?.({ stage: 'done', percent: 100, message: 'G-code создан с настройками из 3MF.' })
    return { slice, project: updated }
  }

  async preview(sliceId: string): Promise<GcodePreview> {
    const project = this.projects.getActive()
    const slice = project.slices.find((s) => s.id === sliceId)
    if (!slice?.gcodePath) throw new Error('G-code для этого слайса не найден.')
    const path = this.projects.resolveProjectFile(project.id, slice.gcodePath)
    const toolColorIndex = slice.usedExtruders?.length && slice.materialColors?.length === slice.usedExtruders.length
      ? slice.usedExtruders.reduce<number[]>((acc, extruder, index) => { acc[extruder - 1] = index; return acc }, [])
      : undefined
    const parsed = await parseGcode(path, undefined, slice.materialColors, toolColorIndex)
    parsed.preview.sliceId = sliceId
    return parsed.preview
  }

  async optimize(sliceId: string, apply = false): Promise<GcodeOptimizationResult> {
    const project = this.projects.getActive()
    const slice = project.slices.find((item) => item.id === sliceId)
    if (!slice?.gcodePath) throw new Error('G-code для оптимизации не найден.')
    const source = this.projects.resolveProjectFile(project.id, slice.gcodePath)
    const output = join(dirname(source), 'optimized.gcode')
    const printer = getPrinter(slice.printerId)
    const material = getMaterial(slice.materialId)
    const minLayerTime = material.type === 'PETG' ? 10 : material.type === 'PLA' ? 6 : 8
    const flowLimit = material.type === 'PETG' ? 12 : material.type === 'PLA' ? 18 : 10
    const stats = await optimizeGcode(source, output, { minLayerTime, flowLimit })
    const before = await validateGcode(source, printer, material, slice.stats, slice.settings)
    const after = await validateGcode(output, printer, material, slice.stats, slice.settings)
    if (apply && stats.changedMoves > 0) {
      const backup = source.replace(/\.gcode$/i, '.before-optimize.gcode')
      await copyFile(source, backup)
      await copyFile(output, source)
      slice.validation = after
      await this.projects.saveSlice(project.id, slice)
    }
    return {
      optimizedPath: this.projects.rel(project.id, output),
      applied: apply && stats.changedMoves > 0,
      ...stats,
      before: before.smart ?? null,
      after: after.smart ?? null
    }
  }

  async validate(sliceId: string): Promise<GcodeValidation> {
    const project = this.projects.getActive()
    const slice = project.slices.find((s) => s.id === sliceId)
    if (!slice?.gcodePath) throw new Error('G-code для проверки не найден.')
    const printer = getPrinter(slice.printerId)
    const material = getMaterial(slice.materialId)
    const result = await validateGcode(this.projects.resolveProjectFile(project.id, slice.gcodePath), printer, material, slice.stats, slice.settings)
    slice.validation = result
    await this.projects.saveSlice(project.id, slice)
    return result
  }

  async latest(): Promise<SliceRecord | null> {
    const project = this.projects.getActive()
    return latestSlice(project)
  }

  summarizeFailure(error: unknown): string {
    const text = error instanceof Error ? error.message : String(error)
    if (error instanceof ProfileError) return text
    if (/OrcaSlicer.*(not found|не найден)/i.test(text)) return 'OrcaSlicer не найден. Проверьте путь в настройках.'
    if (/load-set|unknown option|invalid option/i.test(text)) return `Ошибка профиля OrcaSlicer: ${text}`
    return text
  }
}

function verifyEffectiveSettings(settings: PrintSettings, effective: Record<string, unknown>): SettingsVerification[] {
  const entries: SettingsVerification[] = []
  const scalar = (key: string): unknown => {
    const value = effective[key]
    if (Array.isArray(value)) return value[0]
    return value
  }
  const asNumber = (value: unknown): number | null => {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null
    if (typeof value === 'string') {
      const parsed = Number(value.replace('%', '').replace(',', '.'))
      return Number.isFinite(parsed) ? parsed : null
    }
    return null
  }
  const compare = (key: string, expected: unknown, actual: unknown, equal: (left: unknown, right: unknown) => boolean): void => {
    entries.push({ key: key as keyof PrintSettings, requested: expected as string | number | boolean | null, actual: actual as string | number | boolean | null, applied: actual !== undefined && actual !== null && equal(expected, actual), note: actual === undefined || actual === null ? 'Ключ отсутствует в effective-settings OrcaSlicer' : undefined })
  }
  const numbersEqual = (left: unknown, right: unknown): boolean => {
    const a = asNumber(left)
    const b = asNumber(right)
    return a != null && b != null && Math.abs(a - b) < 0.001
  }
  const stringsEqual = (left: unknown, right: unknown): boolean => String(left) === String(right)
  compare('layerHeight', settings.layerHeight, scalar('layer_height'), numbersEqual)
  if (settings.initialLayerHeight != null) compare('initialLayerHeight', settings.initialLayerHeight, scalar('initial_layer_print_height'), numbersEqual)
  compare('infillPercent', settings.infillPercent, scalar('sparse_infill_density'), numbersEqual)
  compare('walls', settings.walls, scalar('wall_loops'), numbersEqual)
  compare('brimWidth', settings.brimWidth, scalar('brim_width'), numbersEqual)
  compare('plateType', settings.plateType, scalar('curr_bed_type'), stringsEqual)
  const supportOn = settings.supports !== 'off'
  const actualSupportOn = String(scalar('enable_support')) === '1'
  const actualSupportType = String(scalar('support_type') ?? '')
  const expectedSupportType = settings.supports === 'tree' ? 'tree(auto)' : 'normal(auto)'
  entries.push({ key: 'supports', requested: settings.supports, actual: actualSupportOn ? actualSupportType : 'off', applied: supportOn === actualSupportOn && (!supportOn || actualSupportType.startsWith(settings.supports === 'tree' ? 'tree' : 'normal')) })
  if (settings.topLayers != null) compare('topLayers', settings.topLayers, scalar('top_shell_layers'), numbersEqual)
  if (settings.bottomLayers != null) compare('bottomLayers', settings.bottomLayers, scalar('bottom_shell_layers'), numbersEqual)
  if (settings.lineWidth != null) compare('lineWidth', settings.lineWidth, scalar('line_width'), numbersEqual)
  if (settings.infillPattern) compare('infillPattern', settings.infillPattern, scalar('sparse_infill_pattern'), stringsEqual)
  if (settings.supportPlacement) {
    const actualOnBuildPlate = String(scalar('support_on_build_plate_only') ?? '')
    const expectedOnBuildPlate = settings.supportPlacement === 'everywhere' ? '0' : '1'
    entries.push({
      key: 'supportPlacement',
      requested: settings.supportPlacement,
      actual: actualOnBuildPlate === '1' ? 'buildplate' : actualOnBuildPlate === '0' ? 'everywhere' : null,
      applied: actualOnBuildPlate === expectedOnBuildPlate,
      note: actualOnBuildPlate === '' ? 'Ключ отсутствует в effective-settings OrcaSlicer' : undefined
    })
  }
  if (settings.supportAngle != null) compare('supportAngle', settings.supportAngle, scalar('support_threshold_angle'), numbersEqual)
  if (settings.supportTopZDistance != null) compare('supportTopZDistance', settings.supportTopZDistance, scalar('support_top_z_distance'), numbersEqual)
  if (settings.supportBottomZDistance != null) compare('supportBottomZDistance', settings.supportBottomZDistance, scalar('support_bottom_z_distance'), numbersEqual)
  if (settings.supportInterfaceLayers != null) compare('supportInterfaceLayers', settings.supportInterfaceLayers, scalar('support_interface_top_layers'), numbersEqual)
  if (settings.supportInterfaceSpacing != null) compare('supportInterfaceSpacing', settings.supportInterfaceSpacing, scalar('support_interface_spacing'), numbersEqual)
  if (settings.supportBasePatternSpacing != null) compare('supportBasePatternSpacing', settings.supportBasePatternSpacing, scalar('support_base_pattern_spacing'), numbersEqual)
  if (settings.bridgeSpeed != null) compare('bridgeSpeed', settings.bridgeSpeed, scalar('bridge_speed'), numbersEqual)
  if (settings.bridgeFlow != null) compare('bridgeFlow', settings.bridgeFlow, scalar('bridge_flow'), numbersEqual)
  if (settings.acceleration != null) compare('acceleration', settings.acceleration, scalar('default_acceleration'), numbersEqual)
  if (settings.jerk != null) compare('jerk', settings.jerk, scalar('default_jerk'), numbersEqual)
  if (settings.skirtLoops != null) compare('skirtLoops', settings.skirtLoops, scalar('skirt_loops'), numbersEqual)
  if (settings.raftLayers != null) compare('raftLayers', settings.raftLayers, scalar('raft_layers'), numbersEqual)
  if (settings.brimGap != null) compare('brimGap', settings.brimGap, scalar('brim_object_gap'), numbersEqual)
  if (settings.retractionLength != null) compare('retractionLength', settings.retractionLength, scalar('retraction_length'), numbersEqual)
  if (settings.retractionSpeed != null) compare('retractionSpeed', settings.retractionSpeed, scalar('retraction_speed'), numbersEqual)
  if (settings.zHop != null) compare('zHop', settings.zHop, scalar('z_hop'), numbersEqual)
  const outer = settings.outerWallSpeed ?? settings.speedMmS
  compare(settings.outerWallSpeed != null ? 'outerWallSpeed' : 'speedMmS', outer, scalar('outer_wall_speed'), numbersEqual)
  return entries
}

function verifyFilamentSettings(settings: PrintSettings, filament: Record<string, unknown>): SettingsVerification[] {
  const entries: SettingsVerification[] = []
  const scalar = (key: string): unknown => {
    const value = filament[key]
    if (Array.isArray(value)) return value[0]
    return value
  }
  const numbersEqual = (left: unknown, right: unknown): boolean => {
    const a = Number(String(left).replace('%', ''))
    const b = Number(String(right).replace('%', ''))
    return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 0.001
  }
  const check = (key: string, expected: number, actual: unknown): void => {
    entries.push({ key: key as keyof PrintSettings, requested: expected, actual: actual == null ? null : Number(actual), applied: numbersEqual(expected, actual), note: actual == null ? 'Ключ отсутствует в filament-профиле' : undefined })
  }
  if (settings.flowRatio != null) check('flowRatio', settings.flowRatio, scalar('filament_flow_ratio'))
  if (settings.pressureAdvance != null) check('pressureAdvance', settings.pressureAdvance, scalar('pressure_advance'))
  if (settings.nozzleTemp != null) check('nozzleTemp', settings.nozzleTemp, scalar('nozzle_temperature'))
  if (settings.bedTemp != null) check('bedTemp', settings.bedTemp, scalar('bed_temperature'))
  if (settings.fanMin != null) check('fanMin', settings.fanMin, scalar('fan_min_speed'))
  if (settings.fanMax != null) check('fanMax', settings.fanMax, scalar('fan_max_speed'))
  if (settings.firstLayerFan != null) check('firstLayerFan', settings.firstLayerFan, scalar('first_layer_fan_speed'))
  if (settings.maxVolumetricSpeed != null) check('maxVolumetricSpeed', settings.maxVolumetricSpeed, scalar('filament_max_volumetric_speed'))
  return entries
}
