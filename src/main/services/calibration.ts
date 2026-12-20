import type {
  CalibrationApplyResult,
  CalibrationKind,
  CalibrationResultInput,
  PrintSettings,
  ProjectState
} from '../../shared/types'
import { getMaterial, getPrinter } from './catalog'
import type { MaintenanceService } from './maintenance'
import type { ProjectService } from './projects'
import { calibrationKey, type DeviceManager } from './devices'
import type { ProfileRepository } from './profiles'
import type { OrcaService } from './slicer'
import { buildNativeFlowProject } from './nativeFlow'
import { readDrc, writeStl } from './drc'
import { applyTemperatureBands } from './temperature'
import { applyRetractionBands } from './retraction'
import { applyVolumetricBands, writeVolumetricTower } from './volumetric'
import { applyPressureAdvanceLabels } from './paLabels'
import { appendLegendToStl } from './legendGeometry'
import { logInfo } from './logger'
import { resourcesRoot } from '../paths'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const CALIBRATION_META: Record<CalibrationKind, {
  setting: keyof PrintSettings
  label: string
  taskId: string
  procedureId: string
  sourceUrl: string
  min: number
  max: number
}> = {
  flow: {
    setting: 'flowRatio',
    label: 'Flow Ratio',
    taskId: 'cal-flow',
    procedureId: 'orca-flow-calibration',
    sourceUrl: 'https://github.com/OrcaSlicer/OrcaSlicer/wiki/Calibration',
    min: 0.5,
    max: 1.5
  },
  pressure_advance: {
    setting: 'pressureAdvance',
    label: 'Pressure Advance',
    taskId: 'cal-pa',
    procedureId: 'orca-pressure-advance',
    sourceUrl: 'https://github.com/OrcaSlicer/OrcaSlicer/wiki/Pressure-Advance',
    min: 0,
    max: 2
  },
  temperature: {
    setting: 'nozzleTemp',
    label: 'Температура сопла',
    taskId: 'cal-temp',
    procedureId: 'orca-temperature-tower',
    sourceUrl: 'https://github.com/OrcaSlicer/OrcaSlicer/wiki/Calibration',
    min: 150,
    max: 350
  },
  max_volumetric: {
    setting: 'maxVolumetricSpeed',
    label: 'Максимальный объёмный поток',
    taskId: 'cal-max-flow',
    procedureId: 'orca-max-volumetric',
    sourceUrl: 'https://github.com/OrcaSlicer/OrcaSlicer/wiki/Calibration',
    min: 1,
    max: 100
  },
  retraction: {
    setting: 'retractionLength',
    label: 'Длина ретракта',
    taskId: 'cal-retraction',
    procedureId: 'orca-retraction',
    sourceUrl: 'https://github.com/OrcaSlicer/OrcaSlicer/wiki/Calibration',
    min: 0,
    max: 15
  }
}

export function findOrcaCalibrationFile(relativePath: string): string | null {
  const roots = [
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs') : undefined,
    process.env.LOCALAPPDATA
  ].filter((root): root is string => Boolean(root))
  for (const root of roots) {
    const candidate = join(root, 'OrcaSlicer', 'resources', 'calib', relativePath)
    if (existsSync(candidate)) return candidate
  }
  return null
}

export class CalibrationService {
  constructor(
    private readonly projects: ProjectService,
    private readonly maintenance: MaintenanceService,
    private readonly devices?: DeviceManager,
    private readonly profiles?: ProfileRepository,
    private readonly orca?: OrcaService
  ) {}

  async openTest(kind: CalibrationKind): Promise<{ path: string }> {
    if (!this.orca) throw new Error('OrcaSlicer не подключён.')
    const files: Record<CalibrationKind, string> = {
      flow: 'filament_flow/flowrate-test-pass1.3mf',
      pressure_advance: 'pressure_advance/pa_pattern.3mf',
      temperature: 'temperature_tower/temperature_tower.drc',
      max_volumetric: 'volumetric_speed/SpeedTestStructure.drc',
      retraction: 'retraction/retraction_tower.drc'
    }
    const source = findOrcaCalibrationFile(files[kind])
    if (!source) throw new Error(`В OrcaSlicer не найден тест для «${kind}».`)
    await this.orca.openInOrca(source)
    return { path: source }
  }

  async prepareFlowTest(materialId?: string): Promise<{ gcodePath: string; blocks: Array<{ name: string; modifierPercent: number }>; layerHeight: number; notes: string[] }> {
    if (!this.profiles || !this.orca) throw new Error('Калибровка недоступна: не подключены профили или OrcaSlicer.')
    const project = this.projects.getActive()
    const printer = getPrinter(project.printerId)
    const material = getMaterial(materialId ?? project.materialId)
    logInfo('calibration.prepare', { kind: 'flow', printer: printer.id, nozzle: printer.nozzleDiameter, extruder: project.settings.extruderType ?? printer.extruderType ?? 'direct', material: material.id })
    const source = findOrcaCalibrationFile('filament_flow/flowrate-test-pass1.3mf')
    if (!source) throw new Error('Не найден тест Flow Ratio в OrcaSlicer: resources/calib/filament_flow/flowrate-test-pass1.3mf.')
    const dir = join(this.projects.projectDir(project.id), 'calibration', `flow-${Date.now()}`)
    const profileDir = join(dir, 'profiles')
    const outputDir = join(dir, 'sliced')
    await mkdir(profileDir, { recursive: true })
    await mkdir(outputDir, { recursive: true })
    const prepared = await this.profiles.writeProfiles(profileDir, printer, material, project.settings, (materialId && materialId !== project.materialId ? material.color : (project.materialColor || material.color)), true)
    const settings = JSON.parse(await readFile(prepared.settingsPath, 'utf8')) as Record<string, unknown>
    const filament = JSON.parse(await readFile(prepared.filamentPath, 'utf8')) as Record<string, unknown>
    const number = (value: unknown, fallback: number): number => {
      const raw = Array.isArray(value) ? value[0] : value
      const parsed = Number(raw)
      return Number.isFinite(parsed) ? parsed : fallback
    }
    const nozzle = printer.nozzleDiameter
    const layerHeight = nozzle / 2
    const initialLayerHeight = Math.max(number(settings.initial_layer_print_height, project.settings.initialLayerHeight ?? project.settings.layerHeight), layerHeight)
    const fullSettings: Record<string, unknown> = {
      ...settings,
      ...filament,
      layer_height: String(layerHeight),
      initial_layer_print_height: String(initialLayerHeight),
      alternate_extra_wall: '0',
      reduce_crossing_wall: '1',
      enable_wrapping_detection: '0',
      wall_loops: '3',
      only_one_wall_top: '1',
      sparse_infill_density: '35%',
      bottom_shell_layers: '1',
      top_shell_layers: '5',
      detect_thin_wall: '1',
      filter_out_gap_fill: '0',
      sparse_infill_pattern: 'rectilinear',
      top_surface_line_width: (nozzle * 1.2).toFixed(3),
      internal_solid_infill_line_width: (nozzle * 1.2).toFixed(3),
      top_surface_pattern: 'monotonic',
      top_solid_infill_flow_ratio: '1',
      infill_direction: '45',
      ironing_type: 'no ironing'
    }
    const native = await buildNativeFlowProject({
      sourcePath: source,
      outputPath: join(dir, 'flow-native.3mf'),
      nozzleDiameter: nozzle,
      layerHeight,
      initialLayerHeight,
      filamentMaxVolumetricSpeed: number(filament.filament_max_volumetric_speed, material.maxVolumetricSpeed ?? 12),
      internalSolidInfillSpeed: number(settings.internal_solid_infill_speed, 200),
      topSurfaceSpeed: number(settings.top_surface_speed, 200),
      projectSettings: fullSettings
    })
    const result = await this.orca.slice({
      modelPath: native.path,
      outputDir,
      profilesDir: profileDir,
      logPath: join(dir, 'orca.log'),
      effectivePath: join(dir, 'effective-settings.json')
    })
    if (!result.ok || !result.gcodePath) {
      throw new Error(`OrcaSlicer не подготовил тест Flow Ratio: ${result.stderr || result.stdout || 'нет G-code'}`)
    }
    return {
      gcodePath: result.gcodePath,
      blocks: native.objects.map((object) => ({ name: object.name, modifierPercent: object.modifierPercent })),
      layerHeight: native.layerHeight,
      notes: prepared.notes
    }
  }

  private async homeAtEnd(gcodePath: string): Promise<void> {
    const lines = (await readFile(gcodePath, 'utf8')).split(/\r?\n/)
    if (lines.some((line) => /^G28\b/.test(line.trim()))) return
    let insertAt = -1
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      if (lines[index].trim().startsWith('M18 X Y Z')) { insertAt = index; break }
    }
    if (insertAt < 0) return
    lines.splice(insertAt, 0, 'G28 X Y ; return home after calibration')
    await writeFile(gcodePath, lines.join('\n'), 'utf8')
  }

  private async sendGcode(gcodePath: string, prefix: string, deviceId?: string): Promise<string> {
    if (!this.devices) throw new Error('Принтер не подключён.')
    const project = this.projects.getActive()
    const targetId = deviceId || project.deviceId
    if (!targetId) throw new Error('Выберите принтер в проекте.')
    await this.homeAtEnd(gcodePath)
    const device = this.devices.get(targetId)
    if (device.connection !== 'online') throw new Error('Принтер не в сети. Подключите его по LAN.')
    const remoteName = `${prefix}-${Date.now()}.gcode`
    await this.devices.upload(targetId, gcodePath, remoteName)
    await this.devices.startPrint(targetId, remoteName, { useAms: false, amsMapping: [] })
    return remoteName
  }

  async prepareTemperatureTest(materialId?: string): Promise<{ gcodePath: string; temperatures: number[]; notes: string[] }> {
    if (!this.profiles || !this.orca) throw new Error('Калибровка недоступна: не подключены профили или OrcaSlicer.')
    const project = this.projects.getActive()
    const printer = getPrinter(project.printerId)
    const material = getMaterial(materialId ?? project.materialId)
    logInfo('calibration.prepare', { kind: 'temperature', printer: printer.id, nozzle: printer.nozzleDiameter, extruder: project.settings.extruderType ?? printer.extruderType ?? 'direct', material: material.id })
    const source = findOrcaCalibrationFile('temperature_tower/temperature_tower.drc')
    if (!source) throw new Error('Не найден температурный тест OrcaSlicer.')
    const dir = join(this.projects.projectDir(project.id), 'calibration', `temperature-${Date.now()}`)
    const profileDir = join(dir, 'profiles')
    const outputDir = join(dir, 'sliced')
    await mkdir(profileDir, { recursive: true })
    await mkdir(outputDir, { recursive: true })
    const prepared = await this.profiles.writeProfiles(profileDir, printer, material, project.settings, (materialId && materialId !== project.materialId ? material.color : (project.materialColor || material.color)), true)
    const settings = JSON.parse(await readFile(prepared.settingsPath, 'utf8')) as Record<string, unknown>
    const filament = JSON.parse(await readFile(prepared.filamentPath, 'utf8')) as Record<string, unknown>
    const start = Math.round(material.nozzleMax)
    const end = Math.round(material.nozzleMin)
    const step = 5
    const bandCount = Math.max(1, Math.floor((start - end) / step) + 1)
    const mesh = await readDrc(source)
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
    for (let index = 0; index < mesh.vertices.length; index += 3) {
      minX = Math.min(minX, mesh.vertices[index]); maxX = Math.max(maxX, mesh.vertices[index])
      minY = Math.min(minY, mesh.vertices[index + 1]); maxY = Math.max(maxY, mesh.vertices[index + 1])
    }
    const offsetX = printer.buildVolume.x / 2 - (minX + maxX) / 2
    const offsetY = printer.buildVolume.y / 2 - (minY + maxY) / 2
    const cutHeight = bandCount * 10
    const stlPath = join(dir, 'temperature-tower.stl')
    await writeStl(stlPath, mesh, (x, y, z) => [x + offsetX, y + offsetY, z], cutHeight)
    await appendLegendToStl(
      stlPath,
      Array.from({ length: bandCount }, (_value, index) => String(start - index * step)),
      Math.min(11, (printer.buildVolume.x - 20) / bandCount),
      printer.buildVolume.x / 2,
      Math.max(15, printer.buildVolume.y * 0.08)
    )
    const filamentPath = join(profileDir, 'filament-temperature.json')
    filament.nozzle_temperature = [String(start)]
    filament.nozzle_temperature_initial_layer = [String(start)]
    await writeFile(filamentPath, JSON.stringify(filament, null, 2), 'utf8')
    const result = await this.orca.slice({
      modelPath: stlPath,
      outputDir,
      profilesDir: profileDir,
      logPath: join(dir, 'orca.log'),
      settingsPath: prepared.settingsPath,
      filamentPath,
      effectivePath: join(dir, 'effective-settings.json')
    })
    if (!result.ok || !result.gcodePath) throw new Error(`OrcaSlicer не подготовил температурный тест: ${result.stderr || result.stdout || 'нет G-code'}`)
    const gcodePath = join(outputDir, 'plate_1-temperature.gcode')
    const layerHeight = Number(settings.layer_height ?? project.settings.layerHeight)
    const bands = await applyTemperatureBands(result.gcodePath, gcodePath, start, end, step, layerHeight)
    return { gcodePath, temperatures: bands.map((band) => band.temperature), notes: prepared.notes }
  }

  async printTemperatureTest(deviceId?: string, materialId?: string): Promise<{ remoteName: string; temperatures: number[] }> {
    const prepared = await this.prepareTemperatureTest(materialId)
    const remoteName = await this.sendGcode(prepared.gcodePath, '3dprintAI-temperature', deviceId)
    return { remoteName, temperatures: prepared.temperatures }
  }

  async preparePressureAdvanceTest(materialId?: string): Promise<{ gcodePath: string; values: number[] }> {
    if (!this.profiles || !this.orca) throw new Error('Калибровка недоступна: не подключены профили или OrcaSlicer.')
    const project = this.projects.getActive()
    const printer = getPrinter(project.printerId)
    const material = getMaterial(materialId ?? project.materialId)
    logInfo('calibration.prepare', { kind: 'pressure_advance', printer: printer.id, nozzle: printer.nozzleDiameter, extruder: project.settings.extruderType ?? printer.extruderType ?? 'direct', material: material.id })
    const source = findOrcaCalibrationFile('pressure_advance/pa_pattern.3mf')
    if (!source) throw new Error('Не найден тест Pressure Advance в OrcaSlicer.')
    const dir = join(this.projects.projectDir(project.id), 'calibration', `pa-${Date.now()}`)
    const profileDir = join(dir, 'profiles')
    const outputDir = join(dir, 'sliced')
    await mkdir(profileDir, { recursive: true })
    await mkdir(outputDir, { recursive: true })
    const prepared = await this.profiles.writeProfiles(profileDir, printer, material, project.settings, (materialId && materialId !== project.materialId ? material.color : (project.materialColor || material.color)), true)
    const result = await this.orca.slice({
      modelPath: source,
      outputDir,
      profilesDir: profileDir,
      logPath: join(dir, 'orca.log'),
      settingsPath: prepared.settingsPath,
      filamentPath: prepared.filamentPath,
      effectivePath: join(dir, 'effective-settings.json')
    })
    if (!result.ok || !result.gcodePath) throw new Error(`OrcaSlicer не подготовил тест Pressure Advance: ${result.stderr || result.stdout || 'нет G-code'}`)
    const bowden = (project.settings.extruderType ?? printer.extruderType ?? 'direct') === 'bowden'
    const targetValues = bowden
      ? Array.from({ length: 16 }, (_value, index) => Number((0.1 + index * 0.06).toFixed(2)))
      : Array.from({ length: 16 }, (_value, index) => Number((0.005 + index * 0.005).toFixed(3)))
    const text = await readFile(result.gcodePath, 'utf8')
    const foundValues = [...new Set([...text.matchAll(/M900 K(\d+(?:\.\d+)?)/g)]
      .map((match) => Number(match[1]))
      .filter((value) => Number.isFinite(value) && value > 0 && value <= 1))]
      .sort((left, right) => left - right)
    let sourceGcode = result.gcodePath
    let values = foundValues
    if (foundValues.length === targetValues.length) {
      let rewritten = text
      foundValues.forEach((oldValue, index) => {
        rewritten = rewritten.split(`M900 K${oldValue}`).join(`M900 K${targetValues[index]}`)
      })
      sourceGcode = join(outputDir, 'plate_1-pa-values.gcode')
      await writeFile(sourceGcode, rewritten, 'utf8')
      values = targetValues
    }
    const gcodePath = join(outputDir, 'plate_1-pa-labeled.gcode')
    await applyPressureAdvanceLabels(sourceGcode, gcodePath)
    return { gcodePath, values }
  }

  async printPressureAdvanceTest(deviceId?: string, materialId?: string): Promise<{ remoteName: string; values: number[] }> {
    const prepared = await this.preparePressureAdvanceTest(materialId)
    const remoteName = await this.sendGcode(prepared.gcodePath, '3dprintAI-pa', deviceId)
    return { remoteName, values: prepared.values }
  }

  async prepareRetractionTest(materialId?: string): Promise<{ gcodePath: string; values: number[] }> {
    if (!this.profiles || !this.orca) throw new Error('Калибровка недоступна: не подключены профили или OrcaSlicer.')
    const project = this.projects.getActive()
    const printer = getPrinter(project.printerId)
    const material = getMaterial(materialId ?? project.materialId)
    logInfo('calibration.prepare', { kind: 'retraction', printer: printer.id, nozzle: printer.nozzleDiameter, extruder: project.settings.extruderType ?? printer.extruderType ?? 'direct', material: material.id })
    const source = findOrcaCalibrationFile('retraction/retraction_tower.drc')
    if (!source) throw new Error('Не найден тест Retraction в OrcaSlicer.')
    const dir = join(this.projects.projectDir(project.id), 'calibration', `retraction-${Date.now()}`)
    const profileDir = join(dir, 'profiles')
    const outputDir = join(dir, 'sliced')
    await mkdir(profileDir, { recursive: true })
    await mkdir(outputDir, { recursive: true })
    const prepared = await this.profiles.writeProfiles(profileDir, printer, material, project.settings, (materialId && materialId !== project.materialId ? material.color : (project.materialColor || material.color)), true)
    const settings = JSON.parse(await readFile(prepared.settingsPath, 'utf8')) as Record<string, unknown>
    settings.layer_height = 0.2
    settings.initial_layer_print_height = 0.2
    settings.wall_loops = 2
    settings.alternate_extra_wall = false
    settings.top_shell_layers = 0
    settings.bottom_shell_layers = 3
    settings.sparse_infill_density = 0
    await writeFile(prepared.settingsPath, JSON.stringify(settings, null, 2), 'utf8')
    const mesh = await readDrc(source)
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
    for (let index = 0; index < mesh.vertices.length; index += 3) {
      minX = Math.min(minX, mesh.vertices[index]); maxX = Math.max(maxX, mesh.vertices[index])
      minY = Math.min(minY, mesh.vertices[index + 1]); maxY = Math.max(maxY, mesh.vertices[index + 1])
    }
    const offsetX = printer.buildVolume.x / 2 - (minX + maxX) / 2
    const offsetY = printer.buildVolume.y / 2 - (minY + maxY) / 2
    const stlPath = join(dir, 'retraction-tower.stl')
    await writeStl(stlPath, mesh, (x, y, z) => [x + offsetX, y + offsetY, z], 9.4)
    await appendLegendToStl(
      stlPath,
      Array.from({ length: 9 }, (_value, index) => String(index + 1)),
      Math.min(9, (printer.buildVolume.x - 20) / 9),
      printer.buildVolume.x / 2,
      Math.max(15, printer.buildVolume.y * 0.08)
    )
    const result = await this.orca.slice({
      modelPath: stlPath,
      outputDir,
      profilesDir: profileDir,
      logPath: join(dir, 'orca.log'),
      settingsPath: prepared.settingsPath,
      filamentPath: prepared.filamentPath,
      effectivePath: join(dir, 'effective-settings.json')
    })
    if (!result.ok || !result.gcodePath) throw new Error(`OrcaSlicer не подготовил тест Retraction: ${result.stderr || result.stdout || 'нет G-code'}`)
    const gcodePath = join(outputDir, 'plate_1-retraction.gcode')
    const bowden = (project.settings.extruderType ?? printer.extruderType ?? 'direct') === 'bowden'
    const retractionStart = bowden ? 1 : 0.2
    const retractionStep = bowden ? 0.5 : 0.1
    const retractionEnd = bowden ? 5 : 1
    const values = Array.from({ length: 9 }, (_value, index) => Number((retractionStart + index * retractionStep).toFixed(2)))
    await applyRetractionBands(result.gcodePath, gcodePath, retractionStart, retractionStep, retractionEnd, 9)
    return { gcodePath, values }
  }

  async printRetractionTest(deviceId?: string, materialId?: string): Promise<{ remoteName: string; values: number[] }> {
    const prepared = await this.prepareRetractionTest(materialId)
    const remoteName = await this.sendGcode(prepared.gcodePath, '3dprintAI-retraction', deviceId)
    return { remoteName, values: prepared.values }
  }

  async prepareVolumetricTest(materialId?: string): Promise<{ gcodePath: string; values: number[] }> {
    if (!this.profiles || !this.orca) throw new Error('Калибровка недоступна: не подключены профили или OrcaSlicer.')
    const project = this.projects.getActive()
    const printer = getPrinter(project.printerId)
    const material = getMaterial(materialId ?? project.materialId)
    logInfo('calibration.prepare', { kind: 'max_volumetric', printer: printer.id, nozzle: printer.nozzleDiameter, extruder: project.settings.extruderType ?? printer.extruderType ?? 'direct', material: material.id })
    const dir = join(this.projects.projectDir(project.id), 'calibration', `volumetric-${Date.now()}`)
    const profileDir = join(dir, 'profiles')
    const outputDir = join(dir, 'sliced')
    await mkdir(profileDir, { recursive: true })
    await mkdir(outputDir, { recursive: true })
    const prepared = await this.profiles.writeProfiles(profileDir, printer, material, project.settings, (materialId && materialId !== project.materialId ? material.color : (project.materialColor || material.color)), true)
    const settings = JSON.parse(await readFile(prepared.settingsPath, 'utf8')) as Record<string, unknown>
    const filament = JSON.parse(await readFile(prepared.filamentPath, 'utf8')) as Record<string, unknown>
    const nozzle = printer.nozzleDiameter
    const lineWidth = nozzle * 1.75
    const layerHeight = nozzle * 0.8
    settings.layer_height = layerHeight
    settings.initial_layer_print_height = layerHeight
    settings.max_layer_height = layerHeight
    settings.wall_loops = 2
    settings.top_shell_layers = 3
    settings.bottom_shell_layers = 3
    settings.sparse_infill_density = 15
    settings.spiral_mode = false
    settings.enable_support = false
    settings.outer_wall_line_width = lineWidth
    settings.enable_overhang_speed = false
    await writeFile(prepared.settingsPath, JSON.stringify(settings, null, 2), 'utf8')
    filament.filament_max_volumetric_speed = ['50']
    await writeFile(prepared.filamentPath, JSON.stringify(filament, null, 2), 'utf8')
    const stlPath = join(dir, 'volumetric-tower.stl')
    const volumetricStart = Math.max(2, Math.round(5 * Math.pow(nozzle / 0.4, 1.5)))
    const volumetricEnd = volumetricStart * 4
    const values = Array.from({ length: 8 }, (_value, index) => Math.round(volumetricStart + (volumetricEnd - volumetricStart) * index / 7))
    await writeVolumetricTower(stlPath, printer.buildVolume.x / 2, printer.buildVolume.y / 2)
    await appendLegendToStl(
      stlPath,
      values.map(String),
      Math.min(9, (printer.buildVolume.x - 20) / 8),
      printer.buildVolume.x / 2,
      Math.max(15, printer.buildVolume.y * 0.08)
    )
    const result = await this.orca.slice({
      modelPath: stlPath,
      outputDir,
      profilesDir: profileDir,
      logPath: join(dir, 'orca.log'),
      settingsPath: prepared.settingsPath,
      filamentPath: prepared.filamentPath,
      effectivePath: join(dir, 'effective-settings.json')
    })
    if (!result.ok || !result.gcodePath) throw new Error(`OrcaSlicer не подготовил тест Max Volumetric: ${result.stderr || result.stdout || 'нет G-code'}`)
    const flowRatio = Number((Array.isArray(filament.filament_flow_ratio) ? filament.filament_flow_ratio[0] : filament.filament_flow_ratio) ?? 0.95)
    const mm3PerMm = (lineWidth * layerHeight - layerHeight * layerHeight * (1 - Math.PI / 4)) * flowRatio
    const gcodePath = join(outputDir, 'plate_1-volumetric.gcode')
    const step = (values[7] - values[0]) / 7
    await applyVolumetricBands(result.gcodePath, gcodePath, values[0], step, 5, 8, mm3PerMm)
    return { gcodePath, values }
  }

  async printVolumetricTest(deviceId?: string, materialId?: string): Promise<{ remoteName: string; values: number[] }> {
    const prepared = await this.prepareVolumetricTest(materialId)
    const remoteName = await this.sendGcode(prepared.gcodePath, '3dprintAI-volumetric', deviceId)
    return { remoteName, values: prepared.values }
  }

  async printFlowTest(deviceId?: string, materialId?: string): Promise<{ remoteName: string; blocks: Array<{ name: string; modifierPercent: number }>; layerHeight: number }> {
    const prepared = await this.prepareFlowTest(materialId)
    const remoteName = await this.sendGcode(prepared.gcodePath, '3dprintAI-flow', deviceId)
    return { remoteName, blocks: prepared.blocks, layerHeight: prepared.layerHeight }
  }

  async prepareObjectTest(kind: 'support_top_z' | 'bridge_flow', materialId?: string): Promise<{ gcodePath: string; values: number[] }> {
    if (!this.profiles || !this.orca) throw new Error('Калибровка недоступна: не подключены профили или OrcaSlicer.')
    const project = this.projects.getActive()
    const printer = getPrinter(project.printerId)
    const material = getMaterial(materialId ?? project.materialId)
    const file = kind === 'support_top_z' ? 'support-top-z.3mf' : 'bridge-flow.3mf'
    const source = join(resourcesRoot(), 'samples', 'calibration', file)
    if (!existsSync(source)) throw new Error(`Не найден тест ${file}.`)
    logInfo('calibration.prepare', { kind, printer: printer.id, nozzle: printer.nozzleDiameter, extruder: project.settings.extruderType ?? printer.extruderType ?? 'direct', material: material.id })
    const dir = join(this.projects.projectDir(project.id), 'calibration', `${kind}-${Date.now()}`)
    const profileDir = join(dir, 'profiles')
    const outputDir = join(dir, 'sliced')
    await mkdir(profileDir, { recursive: true })
    await mkdir(outputDir, { recursive: true })
    const prepared = await this.profiles.writeProfiles(profileDir, printer, material, project.settings, (materialId && materialId !== project.materialId ? material.color : (project.materialColor || material.color)), true)
    const result = await this.orca.slice({
      modelPath: source,
      outputDir,
      profilesDir: profileDir,
      logPath: join(dir, 'orca.log'),
      settingsPath: prepared.settingsPath,
      filamentPath: prepared.filamentPath,
      effectivePath: join(dir, 'effective-settings.json')
    })
    if (!result.ok || !result.gcodePath) throw new Error(`OrcaSlicer не подготовил тест: ${result.stderr || result.stdout || 'нет G-code'}`)
    const values = kind === 'support_top_z'
      ? [0.1, 0.12, 0.14, 0.16, 0.18, 0.22, 0.24, 0.26, 0.28, 0.3, 0.32, 0.34, 0.36, 0.38, 0.4]
      : [1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9]
    return { gcodePath: result.gcodePath, values }
  }

  async printObjectTest(kind: 'support_top_z' | 'bridge_flow', deviceId?: string, materialId?: string): Promise<{ remoteName: string; values: number[] }> {
    const prepared = await this.prepareObjectTest(kind, materialId)
    const remoteName = await this.sendGcode(prepared.gcodePath, `3dprintAI-${kind}`, deviceId)
    return { remoteName, values: prepared.values }
  }

  async apply(input: CalibrationResultInput): Promise<CalibrationApplyResult> {
    const meta = CALIBRATION_META[input.kind]
    if (!meta) throw new Error('Неизвестный тип калибровки.')
    const project = this.projects.getActive()
    const value = Number(input.value)
    if (!Number.isFinite(value) || value < meta.min || value > meta.max) {
      throw new Error(`${meta.label}: допустимый диапазон ${meta.min}–${meta.max}.`)
    }
    const materialId = input.materialId || project.materialId
    const material = getMaterial(materialId)
    if (input.kind === 'temperature' && (value < material.nozzleMin || value > material.nozzleMax)) {
      throw new Error(`Температура ${value} °C вне диапазона ${material.nozzleMin}–${material.nozzleMax} °C для ${material.name}.`)
    }
    if (input.kind === 'max_volumetric' && material.maxVolumetricSpeed != null && value > material.maxVolumetricSpeed) {
      throw new Error(`Объёмный поток ${value} мм³/с выше предела материала ${material.maxVolumetricSpeed} мм³/с.`)
    }
    const deviceId = input.deviceId || project.deviceId
    const device = deviceId ? this.devices?.get(deviceId) : null
    const nozzle = Number(project.settings.nozzleDiameter ?? getPrinter(project.printerId).nozzleDiameter ?? 0.4)
    const appliesToCurrent = materialId === project.materialId
    const stored = deviceId ? this.devices?.materialCalibration(deviceId, materialId, nozzle) ?? null : null
    const previous = !appliesToCurrent
      ? stored?.[meta.setting] ?? null
      : device ? device.settings[meta.setting] : project.settings[meta.setting]
    let updated = project
    if (device) {
      await this.devices!.recordMaterialCalibration(device.id, materialId, nozzle, { [meta.setting]: value } as Partial<PrintSettings>)
      if (appliesToCurrent) {
        await this.devices!.updateDevice(device.id, { settings: { [meta.setting]: value } })
        if (device.id === project.deviceId) {
          const nextDevice = this.devices!.get(device.id)
          updated = await this.projects.updatePrintSettings(project.id, { ...nextDevice.settings, nozzleDiameter: nextDevice.nozzleDiameter })
        }
      }
    } else if (appliesToCurrent) {
      updated = await this.projects.updatePrintSettings(project.id, { [meta.setting]: value })
    }
    let pending = null
    if (deviceId) {
      try {
        pending = await this.maintenance.requestRecord(deviceId, meta.taskId, {
          note: `${meta.label} = ${value}${input.note ? `; ${input.note}` : ''}`,
          sourceUrl: meta.sourceUrl,
          procedureId: input.procedureId ?? meta.procedureId
        })
      } catch {
        // Calibration settings still apply even if no maintenance task is registered for this device.
      }
    }
    return {
      kind: input.kind,
      value,
      previous: typeof previous === 'number' ? previous : null,
      project: updated,
      pending,
      sourceUrl: meta.sourceUrl,
      needsReslice: true
    }
  }

  /**
   * Apply the saved calibration of the project's current material and nozzle.
   * Called after a material switch, so every material keeps its own values.
   */
  async applyStoredForProject(): Promise<ProjectState | null> {
    if (!this.devices) return null
    const project = this.projects.getActive()
    const deviceId = project.deviceId
    if (!deviceId) return null
    const nozzle = Number(project.settings.nozzleDiameter ?? getPrinter(project.printerId).nozzleDiameter ?? 0.4)
    const saved = this.devices.materialCalibration(deviceId, project.materialId, nozzle)
    if (!saved || Object.keys(saved).length === 0) return null
    const device = this.devices.get(deviceId)
    await this.devices.updateDevice(deviceId, { settings: { ...device.settings, ...saved } })
    const nextDevice = this.devices.get(deviceId)
    return await this.projects.updatePrintSettings(project.id, { ...nextDevice.settings, nozzleDiameter: nextDevice.nozzleDiameter })
  }
}