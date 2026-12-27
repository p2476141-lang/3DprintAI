import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import type { MaterialInfo, PrinterInfo, PrintSettings } from '../../shared/types'
import { getMaterial, getPrinter, PRINTER_PROCESS_MAP } from './catalog'

type Kind = 'machine' | 'process' | 'filament'

interface ProfileEntry {
  path: string
  kind: Kind
  priority: number
  name: string
}

export interface PreparedProfiles {
  settingsPath: string
  filamentPath: string
  filamentPaths: string[]
  notes: string[]
  machineName: string
  processName: string
  materialName: string
}

const NOZZLE_PROCESSES: Record<string, Record<string, string>> = {
  'creality-ender3-v3': {
    '0.4': '0.20mm Standard @Creality Ender-3 V3'
  },
  'prusa-mk4': {
    '0.4': '0.20mm Standard @MK4'
  },
  'anycubic-kobra3': {
    '0.4': '0.20mm Standard @Anycubic Kobra 3 0.4 nozzle'
  },
  'bambu-a1': {
    '0.2': '0.10mm Standard @BBL A1 0.2 nozzle',
    '0.4': '0.20mm Standard @BBL A1',
    '0.6': '0.30mm Standard @BBL A1 0.6 nozzle',
    '0.8': '0.40mm Standard @BBL A1 0.8 nozzle'
  },
  'bambu-a1-mini': {
    '0.2': '0.10mm Standard @BBL A1M 0.2 nozzle',
    '0.4': '0.20mm Standard @BBL A1M',
    '0.6': '0.30mm Standard @BBL A1M 0.6 nozzle',
    '0.8': '0.40mm Standard @BBL A1M 0.8 nozzle'
  },
  'bambu-x1c': {
    '0.2': '0.10mm Standard @BBL X1C 0.2 nozzle',
    '0.4': '0.20mm Standard @BBL X1C',
    '0.6': '0.30mm Standard @BBL X1C 0.6 nozzle',
    '0.8': '0.40mm Standard @BBL X1C 0.8 nozzle'
  }
}

const NOZZLE_SUFFIXES: Record<string, Record<string, string>> = {
  'creality-ender3-v3': { '0.4': '@Ender-3V3-all' },
  'prusa-mk4': { '0.4': '@MK4' },
  'anycubic-kobra3': { '0.4': '@Anycubic Kobra 3 0.4 nozzle' },
  'bambu-a1': { '0.2': '@BBL A1 0.2 nozzle', '0.4': '@BBL A1', '0.6': '@BBL A1 0.6 nozzle', '0.8': '@BBL A1 0.8 nozzle' },
  'bambu-a1-mini': { '0.2': '@BBL A1M 0.2 nozzle', '0.4': '@BBL A1M', '0.6': '@BBL A1M 0.6 nozzle', '0.8': '@BBL A1M 0.8 nozzle' },
  'bambu-x1c': { '0.2': '@BBL X1C 0.2 nozzle', '0.4': '@BBL X1C', '0.6': '@BBL X1C 0.6 nozzle', '0.8': '@BBL X1C 0.8 nozzle' }
}

function nozzleKey(value: number | undefined, fallback: number): string {
  const nozzle = Number(value ?? fallback)
  return ['0.2', '0.4', '0.6', '0.8'].includes(String(nozzle)) ? String(nozzle) : String(fallback)
}

/**
 * Material-aware support quality: gap between the support interface and the
 * model, interface density and whether it is ironed. Tuned per filament family
 * so supports release cleanly and leave a tidy surface (the author's profile is
 * usually for PLA and its 0.2 mm gap welds to PETG).
 */
export function supportQualityFor(materialType: string): Partial<PrintSettings> {
  const type = String(materialType || '').toUpperCase()
  const base: Partial<PrintSettings> = {
    supportAngle: 50,
    supportTopZDistance: 0.25,
    supportBottomZDistance: 0.25,
    supportInterfaceLayers: 2,
    supportInterfaceSpacing: 0.5,
    supportInterfacePattern: 'auto',
    supportIroning: false,
    supportObjectXyDistance: 0.3,
    supportBasePatternSpacing: 2.5
  }
  if (type.includes('PETG')) {
    return { ...base, supportTopZDistance: 0.3, supportBottomZDistance: 0.3, supportObjectXyDistance: 0.35 }
  }
  if (type.startsWith('PLA')) {
    return { ...base, supportAngle: 55, supportTopZDistance: 0.2, supportBottomZDistance: 0.2, supportInterfaceLayers: 3 }
  }
  if (type === 'ABS' || type === 'ASA') {
    return { ...base, supportTopZDistance: 0.2, supportBottomZDistance: 0.2 }
  }
  if (type === 'TPU') {
    return { ...base, supportObjectXyDistance: 0.4, supportBasePatternSpacing: 3 }
  }
  return base
}

export class ProfileError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

export class ProfileRepository {
  readonly resourcesRoot: string
  private index: Map<string, ProfileEntry[]> | null = null
  private cache = new Map<string, Record<string, unknown>>()
  private roots: Array<{ path: string; priority: number; kindHint?: string }> = []

  constructor(resourcesRoot: string) {
    this.resourcesRoot = resourcesRoot
    const pf = process.env.ProgramFiles || 'C:\\Program Files'
    const appData = process.env.APPDATA || ''
    const candidates: Array<{ path: string; priority: number }> = [
      { path: join(resourcesRoot, 'profiles'), priority: 5 },
      { path: join(pf, 'Bambu Studio', 'resources', 'profiles', 'BBL'), priority: 10 },
      { path: join(pf, 'OrcaSlicer', 'resources', 'profiles', 'BBL'), priority: 20 },
      { path: join(pf, 'OrcaSlicer', 'resources', 'profiles', 'Qidi'), priority: 20 },
      { path: join(appData, 'BambuStudio', 'ota', 'presets', 'BBL'), priority: 30 },
      { path: join(appData, 'OrcaSlicer', 'user'), priority: 40 },
      { path: join(appData, 'BambuStudio', 'user'), priority: 45 }
    ]
    for (const candidate of candidates) {
      if (existsSync(candidate.path)) this.roots.push(candidate)
    }
  }

  private buildIndex(): Map<string, ProfileEntry[]> {
    if (this.index) return this.index
    const index = new Map<string, ProfileEntry[]>()
    const walk = (dir: string, priority: number, depth: number): void => {
      if (depth > 4) return
      let entries: string[]
      try {
        entries = readdirSync(dir)
      } catch {
        return
      }
      for (const name of entries) {
        if (name.startsWith('.') || name.toLowerCase().includes('backup')) continue
        const full = join(dir, name)
        let stat
        try {
          stat = statSync(full)
        } catch {
          continue
        }
        if (stat.isDirectory()) {
          walk(full, priority, depth + 1)
          continue
        }
        if (!name.toLowerCase().endsWith('.json')) continue
        const stem = basename(name, '.json')
        const kind = inferKind(full)
        if (!kind) continue
        const key = `${kind}:${stem.toLowerCase()}`
        if (!index.has(key)) index.set(key, [])
        index.get(key)!.push({ path: full, kind, priority, name: stem })
      }
    }
    for (const root of this.roots) walk(root.path, root.priority, 0)
    for (const list of index.values()) list.sort((a, b) => a.priority - b.priority)
    this.index = index
    return index
  }

  find(name: string, kind: Kind): string | null {
    const entries = this.buildIndex().get(`${kind}:${name.toLowerCase()}`)
    if (!entries || entries.length === 0) return null
    return entries[0].path
  }

  listProfiles(kind: Kind): Array<{ name: string; path: string }> {
    const result: Array<{ name: string; path: string }> = []
    for (const [key, entries] of this.buildIndex()) {
      if (!key.startsWith(`${kind}:`) || entries.length === 0) continue
      if (/template/i.test(entries[0].name)) continue
      result.push({ name: entries[0].name, path: entries[0].path })
    }
    return result
  }

  private async load(path: string): Promise<Record<string, unknown>> {
    const cached = this.cache.get(path)
    if (cached) return cached
    let raw: string
    try {
      raw = await readFile(path, 'utf8')
    } catch {
      throw new ProfileError('profile_unreadable', `Не удалось прочитать профиль ${basename(path)}.`)
    }
    let data: Record<string, unknown>
    try {
      data = JSON.parse(raw)
    } catch {
      throw new ProfileError('profile_invalid', `Профиль ${basename(path)} содержит некорректный JSON.`)
    }
    this.cache.set(path, data)
    return data
  }

  async resolve(name: string, kind: Kind, seen = new Set<string>()): Promise<Record<string, any>> {
    const key = name.toLowerCase()
    if (seen.has(key)) throw new ProfileError('profile_cycle', `Циклическое наследование профиля ${name}.`)
    const path = this.find(name, kind)
    if (!path) throw new ProfileError('profile_not_found', `Профиль ${name} не найден в Bambu Studio/OrcaSlicer.`)
    const data = await this.load(path)
    const merged: Record<string, any> = {}
    const parent = typeof data.inherits === 'string' ? data.inherits.trim() : ''
    if (parent) {
      const parentData = await this.resolve(parent, kind, new Set([...seen, key]))
      Object.assign(merged, parentData)
    }
    const includes = Array.isArray(data.include) ? data.include : typeof data.include === 'string' ? [data.include] : []
    for (const include of includes) {
      if (typeof include !== 'string' || !include.trim()) continue
      const included = await this.resolve(include.trim(), kind, new Set([...seen, key]))
      Object.assign(merged, included)
    }
    Object.assign(merged, data)
    delete merged.inherits
    delete merged.instantiation
    delete merged.setting_id
    delete merged.from
    merged.name = name
    merged.type = kind
    return merged
  }

  hasAmsProfile(printerId: string): boolean {
    const printer = getPrinter(printerId)
    const path = this.find(printer.profileName, 'machine')
    if (!path) return false
    try {
      const raw = readFileSync(path, 'utf8')
      return raw.includes('change_filament_gcode')
    } catch {
      return false
    }
  }

  printerAvailability(printerId: string): { ready: boolean; note?: string } {
    const printer = getPrinter(printerId)
    const map = PRINTER_PROCESS_MAP[printerId]
    if (!map) return { ready: false, note: 'Для принтера не настроен процесс слайсинга.' }
    if (!this.find(printer.profileName, 'machine')) {
      if (printerId === 'bambu-a1' && existsSync(join(this.resourcesRoot, 'profiles', 'fallback-a1-machine.json'))) {
        return { ready: true }
      }
      return { ready: false, note: `Не найден профиль ${printer.profileName}.` }
    }
    if (!this.find(map.process, 'process')) return { ready: false, note: `Не найден профиль ${map.process}.` }
    return { ready: true }
  }

  materialAvailability(materialId: string, printerId: string): { ready: boolean; note?: string } {
    const material = getMaterial(materialId)
    const map = PRINTER_PROCESS_MAP[printerId]
    if (!map) return { ready: false, note: 'Нет профиля процесса для выбранного принтера.' }
    if (material.source === 'custom') {
      const baseName = material.baseProfileName
      if (!baseName) return { ready: false, note: `Для пользовательского материала ${material.name} не найден базовый технический профиль типа ${material.type}.` }
      if (this.find(`${baseName} ${map.materialSuffix}`, 'filament') || this.find(`${baseName} @base`, 'filament')) return { ready: true }
      return { ready: false, note: `Базовый профиль ${baseName} недоступен для этого принтера.` }
    }
    const exact = this.find(`${material.profileName} ${map.materialSuffix}`, 'filament')
    const base = this.find(`${material.profileName} @base`, 'filament')
    if (!exact && !base) return { ready: false, note: `Не найден профиль материала ${material.profileName} для этого принтера.` }
    return { ready: true }
  }

  async speedDefaults(printerId: string, nozzleDiameter: number): Promise<{ outerWall: number; innerWall: number; infill: number; travel: number; initialLayer: number; bridge: number; support: number }> {
    const printer = getPrinter(printerId)
    const map = PRINTER_PROCESS_MAP[printerId]
    const nozzle = nozzleKey(nozzleDiameter, printer.nozzleDiameter)
    const processName = NOZZLE_PROCESSES[printerId]?.[nozzle] ?? map?.process ?? ''
    const fallback = Math.max(60, printer.maxSpeedMmS || 300)
    const number = (value: unknown, defaultValue: number): number => {
      const parsed = Number(value)
      return Number.isFinite(parsed) && parsed > 0 ? parsed : defaultValue
    }
    try {
      const process = processName ? await this.resolve(processName, 'process') : {}
      return {
        outerWall: number(process.outer_wall_speed, Math.round(fallback * 0.45)),
        innerWall: number(process.inner_wall_speed, Math.round(fallback * 0.62)),
        infill: number(process.sparse_infill_speed, Math.round(fallback * 0.72)),
        travel: number(process.travel_speed, Math.min(500, Math.round(fallback * 0.9))),
        initialLayer: number(process.initial_layer_speed, 30),
        bridge: number(process.bridge_speed, 40),
        support: number(process.support_speed, Math.round(fallback * 0.6))
      }
    } catch {
      return {
        outerWall: Math.round(fallback * 0.45),
        innerWall: Math.round(fallback * 0.62),
        infill: Math.round(fallback * 0.72),
        travel: Math.min(500, Math.round(fallback * 0.9)),
        initialLayer: 30,
        bridge: 40,
        support: Math.round(fallback * 0.6)
      }
    }
  }

  async smartSettings(printerId: string, materialId: string, current: PrintSettings): Promise<Partial<PrintSettings>> {
    const speeds = await this.speedDefaults(printerId, current.nozzleDiameter ?? getPrinter(printerId).nozzleDiameter)
    const material = getMaterial(materialId)
    const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, Math.round(value)))
    const petg = material.type === 'PETG'
    // Restore the native A1 speeds: the slow preset did not fix anything — the
    // photo after it had no stringing, so speed was not the cause. Only the
    // bridge over supports stays slow (30) and gets 1.15 flow to press onto
    // the interface.
    return {
      speedMode: 'manual',
      outerWallSpeed: clamp(speeds.outerWall, 35, 120),
      innerWallSpeed: clamp(speeds.innerWall, 45, 180),
      infillSpeed: clamp(speeds.infill, 60, 220),
      travelSpeed: clamp(speeds.travel, 200, 500),
      initialLayerSpeed: clamp(speeds.initialLayer, 20, 60),
      bridgeSpeed: petg ? 30 : clamp(speeds.bridge, 20, 60),
      bridgeFlow: petg ? 1.1 : undefined,
      supportSpeed: clamp(speeds.support, 30, 120),
      supportInterfaceSpeed: petg ? 40 : undefined,
      maxVolumetricSpeed: petg ? 12 : material.type === 'PLA' ? 15 : 8,
      retractionLength: petg ? 1.2 : 0.8,
      retractionSpeed: petg ? 40 : 35,
      zHop: petg ? 0.6 : 0.4,
      nozzleTemp: petg ? 235 : current.nozzleTemp,
      // The layer above support is sliced as a bridge. Closer gap, 4 dense
      // concentric interface layers and support ironing make it sit on a flat
      // surface; bridge flow 1.15 squishes those lines together.
      ...supportQualityFor(material.type)
    }
  }

  async buildCombinedSettings(printerId: string, settings: PrintSettings, options: { multiMaterial?: boolean; vendorGcode?: boolean } = {}): Promise<{ data: Record<string, any>; notes: string[]; machineName: string; processName: string }> {
    const printer = getPrinter(printerId)
    const map = PRINTER_PROCESS_MAP[printerId]
    if (!map) throw new ProfileError('printer_unsupported', `Слайсинг для ${printer.name} не настроен.`)
    const nozzle = Number(nozzleKey(settings.nozzleDiameter, printer.nozzleDiameter))
    const machineName = nozzle === printer.nozzleDiameter ? printer.profileName : printer.profileName.replace(/0\.4 nozzle/, `${nozzle} nozzle`)
    const processName = NOZZLE_PROCESSES[printerId]?.[String(nozzle)] ?? map.process
    const notes: string[] = []
    let machine: Record<string, any>
    let process: Record<string, any>
    const fallbackMachine = join(this.resourcesRoot, 'profiles', 'fallback-a1-machine.json')
    if (nozzle === printer.nozzleDiameter && printerId === 'bambu-a1' && !this.find(printer.profileName, 'machine') && existsSync(fallbackMachine)) {
      machine = JSON.parse(readFileSync(fallbackMachine, 'utf8'))
      // Keep Orca's native A1 process profile for speeds and cooling. Using an
      // empty process made every print fall back to the very slow app defaults.
      try {
        process = processName ? await this.resolve(processName, 'process') : {}
      } catch {
        process = {}
      }
      notes.push('Принтер Bambu Lab A1 использует встроенный проверенный профиль 3dprintAI.')
    } else {
      machine = await this.resolve(machineName, 'machine')
      process = await this.resolve(processName, 'process')
    }
    if (nozzle !== printer.nozzleDiameter) notes.push(`Проект настроен под сопло ${nozzle} мм; используется профиль ${machineName}.`)

    const data: Record<string, any> = { ...machine, ...process }
    data.type = 'machine'
    data.name = `${printer.name} · 3dprintAI`
    data.from = 'user'
    data.printer_model = printer.name
    data.printer_variant = String(nozzle)
    data.nozzle_diameter = [String(nozzle)]
    data.bed_shape = data.bed_shape ?? [
      `0x0`, `${printer.buildVolume.x}x0`, `${printer.buildVolume.x}x${printer.buildVolume.y}`, `0x${printer.buildVolume.y}`
    ]
    data.printable_area = data.printable_area ?? data.bed_shape
    data.printable_height = data.printable_height ?? String(printer.buildVolume.z)
    data.max_print_height = data.max_print_height ?? String(printer.buildVolume.z)
    data.curr_bed_type = settings.plateType
    data.layer_height = String(settings.layerHeight)
    data.initial_layer_print_height = String(settings.initialLayerHeight ?? Math.min(settings.layerHeight, 0.28))
    data.line_width = String(settings.lineWidth ?? 0.42)
    data.sparse_infill_density = `${settings.infillPercent}%`
    if (settings.infillPattern) data.sparse_infill_pattern = settings.infillPattern
    data.wall_loops = String(settings.walls)
    if (settings.topLayers != null) data.top_shell_layers = String(settings.topLayers)
    if (settings.bottomLayers != null) data.bottom_shell_layers = String(settings.bottomLayers)
    data.enable_support = settings.supports === 'off' ? '0' : '1'
    data.support_type = settings.supports === 'normal' ? 'normal(auto)' : 'tree(auto)'
    data.support_threshold_angle = String(settings.supportAngle ?? 40)
    if (settings.supports === 'tree') {
      const supportWidth = Number(data.support_line_width ?? nozzle)
      const tip = Number(data.tree_support_tip_diameter ?? 0)
      if (!Number.isFinite(tip) || tip < supportWidth) data.tree_support_tip_diameter = String(Math.max(0.4, supportWidth))
      // PETG sticks to supports: thinner tips and a larger contact gap make
      // them removable without tearing the surface.
      data.tree_support_tip_diameter = '0.8'
      data.tree_support_branch_diameter = '2'
      data.tree_support_branch_angle = '45'
    }
    data.support_top_z_distance = String(settings.supportTopZDistance ?? 0.2)
    data.support_bottom_z_distance = String(settings.supportBottomZDistance ?? 0.2)
    if (settings.supportPlacement) data.support_on_build_plate_only = settings.supportPlacement === 'everywhere' ? '0' : '1'
    if (settings.supportInterfaceLayers != null) data.support_interface_top_layers = String(settings.supportInterfaceLayers)
    if (settings.supportInterfaceSpacing != null) data.support_interface_spacing = String(settings.supportInterfaceSpacing)
    if (settings.supportInterfacePattern) data.support_interface_pattern = settings.supportInterfacePattern
    if (settings.supportIroning != null) data.support_ironing = settings.supportIroning ? '1' : '0'
    if (settings.supportObjectXyDistance != null) data.support_object_xy_distance = String(settings.supportObjectXyDistance)
    if (settings.supportBasePatternSpacing != null) data.support_base_pattern_spacing = String(settings.supportBasePatternSpacing)
    if (settings.supportTopZDistance != null) data.support_top_z_distance = String(settings.supportTopZDistance)
    data.brim_type = settings.brimWidth > 0 ? 'outer_only' : 'no_brim'
    data.brim_width = String(settings.brimWidth)
    if (settings.brimGap != null) data.brim_object_gap = String(settings.brimGap)
    if (settings.skirtLoops != null) data.skirt_loops = String(settings.skirtLoops)
    if (settings.raftLayers != null) data.raft_layers = String(settings.raftLayers)
    data.outer_wall_speed = String(settings.outerWallSpeed ?? settings.speedMmS)
    data.inner_wall_speed = String(settings.innerWallSpeed ?? Math.min(300, Math.round(settings.speedMmS * 1.35)))
    data.sparse_infill_speed = String(settings.infillSpeed ?? Math.min(400, Math.round(settings.speedMmS * 1.7)))
    data.travel_speed = String(settings.travelSpeed ?? Math.min(500, Math.max(200, Math.round(settings.speedMmS * 3.3))))
    data.initial_layer_speed = String(settings.initialLayerSpeed ?? Math.max(20, Math.round(settings.speedMmS * 0.5)))
    if (settings.supportSpeed != null) data.support_speed = String(settings.supportSpeed)
    if (settings.supportInterfaceSpeed != null) data.support_interface_speed = String(settings.supportInterfaceSpeed)
    if (settings.bridgeSpeed != null) data.bridge_speed = String(settings.bridgeSpeed)
    if (settings.bridgeFlow != null) data.bridge_flow = String(settings.bridgeFlow)
    if (settings.acceleration != null) data.default_acceleration = String(settings.acceleration)
    if (settings.jerk != null) data.default_jerk = String(settings.jerk)
    data.initial_layer_acceleration = data.initial_layer_acceleration ?? '500'
    data.default_acceleration = data.default_acceleration ?? '3000'
    if (printerId === 'anycubic-kobra3') {
      // The vendor profile concatenates several exclusion polygons; OrcaSlicer
      // rejects a centred model as "too close" to the malformed area.
      data.bed_exclude_area = []
      notes.push('Зона исключения Anycubic не применяется: в профиле она задана несколькими пересекающимися полигонами. Проверьте размещение модели вручную.')
    }
    data.gcode_comments = '1'
    data.verbose_gcode = '1'
    data.use_relative_e_distances = '1'
    data.layer_gcode = ensureG92(data.layer_gcode)
    data.before_layer_change_gcode = ensureG92(data.before_layer_change_gcode)
    if (!data.layer_change_gcode) data.layer_change_gcode = 'G92 E0'
    // Use a compact, printer-neutral start/end sequence for single-material
    // slices. Multi-material must keep the vendor AMS macros, otherwise Orca
    // silently emits a four-colour header with no actual tool changes.
    if (!options.multiMaterial && !options.vendorGcode) {
      data.machine_start_gcode = [
        'G28',
        'M190 S[bed_temperature_initial_layer_single]',
        'M109 S[nozzle_temperature_initial_layer]',
        'G1 Z5 F600',
        'G92 E0',
        'G1 X5 Y5 F6000',
        'G1 Z0.3',
        'M83',
        'G1 X100 E8 F1200',
        'G1 E4 F1800',
        'G92 E0',
        ''
      ].join('\n')
      data.machine_end_gcode = 'M104 S0\nM140 S0\nG91\nG1 Z10 F600\nG90\nG28 X0 Y0\nM84\n'
      data.change_filament_gcode = ''
      data.time_lapse_gcode = ''
    } else if (options.multiMaterial) {
      if (!String(data.change_filament_gcode || '').trim()) {
        throw new ProfileError('multicolor_profile_missing', 'Для многокрасочной печати нужен профиль Bambu Studio/OrcaSlicer с AMS-макросами (change_filament_gcode). Установите Bambu Studio или выберите профиль с AMS.')
      }
      data.enable_prime_tower = '1'
      data.purge_in_prime_tower = '1'
      data.prime_tower_width = data.prime_tower_width ?? '60'
      data.prime_tower_brim_width = data.prime_tower_brim_width ?? '3'
      data.prime_volume = data.prime_volume ?? '45'
      data.wipe_tower_extra_flow = data.wipe_tower_extra_flow ?? '100%'
      if (settings.flushVolumesMatrix?.length) data.flush_volumes_matrix = settings.flushVolumesMatrix.map(String)
      if (settings.flushMultiplier != null) data.flush_multiplier = [String(settings.flushMultiplier)]
      notes.push('Многокрасочный режим: включены AMS-макросы, prime tower и матрица прочистки.')
    }
    data.before_layer_change_gcode = ensureG92(data.before_layer_change_gcode)
    delete data.inherits
    delete data.compatible_printers
    delete data.compatible_printers_condition
    delete data.different_settings_to_system
    delete data.default_print_profile
    delete data.default_filament_profile
    delete data.print_settings_id
    return { data, notes, machineName, processName }
  }

  async buildFilament(materialId: string, printerId: string, materialColor?: string | null, settings?: PrintSettings, allowBaseFilament = false): Promise<{ data: Record<string, any>; notes: string[]; materialName: string }> {
    const material = getMaterial(materialId)
    const map = PRINTER_PROCESS_MAP[printerId]
    if (!map) throw new ProfileError('printer_unsupported', 'Нет процесса для выбранного принтера.')
    const printer = getPrinter(printerId)
    const nozzle = nozzleKey(settings?.nozzleDiameter, printer.nozzleDiameter)
    const notes: string[] = []
    const custom = material.source === 'custom'
    let profileBase = custom ? material.baseProfileName : material.profileName
    if (!profileBase) {
      throw new ProfileError('material_profile_missing', `Для материала ${material.name} не найден технический профиль. Слайсинг остановлен, подмена профиля запрещена.`)
    }
    const suffix = NOZZLE_SUFFIXES[printerId]?.[String(nozzle)] ?? map.materialSuffix
    const exactName = `${profileBase} ${suffix}`
    const baseName = `${profileBase} @base`
    let data: Record<string, any>
    if (this.find(exactName, 'filament')) {
      data = await this.resolve(exactName, 'filament')
      profileBase = exactName
    } else if ((String(nozzle) === String(printer.nozzleDiameter) || allowBaseFilament) && this.find(baseName, 'filament')) {
      data = await this.resolve(baseName, 'filament')
      profileBase = baseName
      notes.push(`Для материала ${material.name} использован общий системный профиль ${baseName}; проверьте параметры для конкретного принтера.`)
    } else {
      throw new ProfileError('material_profile_missing', `Не найден совместимый профиль материала ${profileBase} для сопла ${nozzle} мм. Слайсинг остановлен, подмена профиля запрещена.`)
    }

    if (custom) {
      notes.push(`Пользовательский материал: температуры, плотность и ограничения заданы в профиле; базовые технические поля взяты из ${baseName}.`)
    }
    const typeFromProfile = Array.isArray(data.filament_type) ? String(data.filament_type[0] || '') : ''
    if (typeFromProfile && material.type && typeFromProfile.toUpperCase() !== material.type.toUpperCase()) {
      throw new ProfileError('material_profile_mismatch', `Профиль ${profileBase} относится к ${typeFromProfile}, а выбран материал ${material.type}. Слайсинг остановлен.`)
    }

    data.type = 'filament'
    data.name = `${material.name} · 3dprintAI`
    data.filament_settings_id = [data.name]
    data.from = 'user'
    data.filament_type = [material.type]
    data.filament_vendor = [material.manufacturer || (Array.isArray(data.filament_vendor) ? String(data.filament_vendor[0] || '') : '')]
    data.filament_diameter = ['1.75']
    if (custom) {
      const recommended = material.nozzleRecommended ?? Math.round((material.nozzleMin + material.nozzleMax) / 2)
      data.filament_density = [String(material.densityGPerCm3)]
      data.nozzle_temperature = [String(recommended)]
      data.nozzle_temperature_initial_layer = [String(recommended)]
      data.nozzle_temperature_range_low = [String(material.nozzleMin)]
      data.nozzle_temperature_range_high = [String(material.nozzleMax)]
      for (const key of ['hot_plate_temp', 'textured_plate_temp', 'eng_plate_temp']) data[key] = [String(material.bedTemp)]
      for (const key of ['hot_plate_temp_initial_layer', 'textured_plate_temp_initial_layer', 'eng_plate_temp_initial_layer']) data[key] = [String(material.bedTemp)]
      data.cool_plate_temp = [String(Math.max(0, material.bedTemp - 10))]
      data.cool_plate_temp_initial_layer = [String(Math.max(0, material.bedTemp - 10))]
      data.bed_temperature = [String(material.bedTemp)]
      data.bed_temperature_initial_layer = [String(material.bedTemp)]
      if (material.maxVolumetricSpeed != null) {
        data.filament_max_volumetric_speed = [String(material.maxVolumetricSpeed)]
      }
      if (material.fanMin != null) data.fan_min_speed = [String(material.fanMin)]
      if (material.fanMax != null) data.fan_max_speed = [String(material.fanMax)]
      if (material.chamberTemp != null) data.chamber_temperature = [String(material.chamberTemp)]
    }
    if (settings?.nozzleTemp != null) {
      if (settings.nozzleTemp < material.nozzleMin || settings.nozzleTemp > material.nozzleMax) {
        throw new ProfileError('setting_out_of_range', `Температура сопла ${settings.nozzleTemp} °C вне диапазона ${material.nozzleMin}–${material.nozzleMax} °C для ${material.name}.`)
      }
      data.nozzle_temperature = [String(settings.nozzleTemp)]
      data.nozzle_temperature_initial_layer = [String(settings.nozzleTemp)]
    }
    if (settings?.bedTemp != null) {
      const low = material.bedTempMin ?? Math.max(0, material.bedTemp - 15)
      const high = material.bedTempMax ?? material.bedTemp + 15
      if (settings.bedTemp < low || settings.bedTemp > high) {
        throw new ProfileError('setting_out_of_range', `Температура стола ${settings.bedTemp} °C вне диапазона ${low}–${high} °C для ${material.name}.`)
      }
      data.bed_temperature = [String(settings.bedTemp)]
      data.bed_temperature_initial_layer = [String(settings.bedTemp)]
      for (const key of ['hot_plate_temp', 'textured_plate_temp', 'eng_plate_temp', 'hot_plate_temp_initial_layer', 'textured_plate_temp_initial_layer', 'eng_plate_temp_initial_layer']) {
        data[key] = [String(settings.bedTemp)]
      }
    }
    if (settings?.fanMin != null) data.fan_min_speed = [String(settings.fanMin)]
    if (settings?.fanMax != null) data.fan_max_speed = [String(settings.fanMax)]
    if (settings?.firstLayerFan != null) data.first_layer_fan_speed = [String(settings.firstLayerFan)]
    if (settings?.flowRatio != null) data.filament_flow_ratio = [String(settings.flowRatio)]
    if (settings?.pressureAdvance != null) data.pressure_advance = [String(settings.pressureAdvance)]
    if (settings?.retractionLength != null) data.retraction_length = [String(settings.retractionLength)]
    if (settings?.retractionSpeed != null) data.retraction_speed = [String(settings.retractionSpeed)]
    if (settings?.zHop != null) data.z_hop = [String(settings.zHop)]
    if (settings?.maxVolumetricSpeed != null) {
      if (material.maxVolumetricSpeed != null && settings.maxVolumetricSpeed > material.maxVolumetricSpeed) {
        throw new ProfileError('setting_out_of_range', `Максимальный объёмный поток ${settings.maxVolumetricSpeed} мм³/с превышает предел материала ${material.maxVolumetricSpeed} мм³/с.`)
      }
      data.filament_max_volumetric_speed = [String(settings.maxVolumetricSpeed)]
    }
    // Slow down small layers enough to cool: the validator requires PETG >= 10 s
    // per layer (PLA 6 s, others 8 s). Orca stops slowing at slow_down_min_speed
    // (vendor profiles use 10 mm/s), which left tiny layers at 2.8 s. Allow it to
    // slow down further and guarantee the target layer time is at least the limit.
    const minLayerSeconds = material.type === 'PETG' ? 10 : material.type === 'PLA' ? 6 : 8
    const currentLayerTime = Number(Array.isArray(data.slow_down_layer_time) ? data.slow_down_layer_time[0] : data.slow_down_layer_time) || 0
    const layerSeconds = Math.max(currentLayerTime, minLayerSeconds)
    data.slow_down_layer_time = [String(layerSeconds)]
    data.slow_down_min_speed = ['1']
    data.slow_down_for_layer_cooling = ['1']
    notes.push(`Мелкие слои замедляются автоматически: минимальное время слоя ${layerSeconds} с, скорость при замедлении — до 1 мм/с.`)
    data.filament_colour = [normalizeColor(materialColor || material.color)]
    delete data.inherits
    delete data.compatible_printers
    delete data.compatible_printers_condition
    delete data.different_settings_to_system
    return { data, notes, materialName: profileBase }
  }

  async writeProfiles(targetDir: string, printer: PrinterInfo, material: MaterialInfo, settings: PrintSettings, materialColor?: string | null, allowBaseFilament = false): Promise<PreparedProfiles> {
    return this.writeMaterialProfiles(targetDir, printer, material, settings, [materialColor || material.color], false, allowBaseFilament)
  }

  async writeMultiProfiles(targetDir: string, printer: PrinterInfo, material: MaterialInfo, settings: PrintSettings, colors: string[]): Promise<PreparedProfiles> {
    if (colors.length < 2) throw new ProfileError('multicolor_colors_missing', 'Для многокрасочной печати нужно минимум два цвета.')
    return this.writeMaterialProfiles(targetDir, printer, material, settings, colors, true)
  }

  /** Two filaments: the model's filament (index 0) and a second one used for supports (index 1). */
  async writeSupportProfiles(
    targetDir: string,
    printer: PrinterInfo,
    material: MaterialInfo,
    settings: PrintSettings,
    materialColor: string | null | undefined,
    support: { materialId: string; color: string }
  ): Promise<PreparedProfiles> {
    const machine = await this.buildCombinedSettings(printer.id, settings, { multiMaterial: true, vendorGcode: true })
    machine.data.support_filament = '1'
    machine.data.support_interface_filament = '1'
    await mkdir(targetDir, { recursive: true })
    const settingsPath = join(targetDir, 'machine-process.json')
    await writeFile(settingsPath, JSON.stringify(machine.data, null, 2), 'utf8')
    const notes = [...machine.notes]
    const modelFilament = await this.buildFilament(material.id, printer.id, materialColor || material.color, settings)
    const supportFilament = await this.buildFilament(support.materialId, printer.id, support.color, settings)
    const paths: string[] = []
    for (const [index, filament] of [modelFilament, supportFilament].entries()) {
      const label = `${filament.data.name} ${index + 1}`
      filament.data.name = label
      filament.data.filament_settings_id = [label]
      const path = join(targetDir, `filament-${index + 1}.json`)
      await writeFile(path, JSON.stringify(filament.data, null, 2), 'utf8')
      paths.push(path)
      notes.push(...filament.notes)
    }
    notes.push(`Поддержки печатаются вторым филаментом: ${supportFilament.materialName} (${support.color}).`)
    return {
      settingsPath,
      filamentPath: paths[0],
      filamentPaths: paths,
      notes,
      machineName: machine.machineName,
      processName: machine.processName,
      materialName: `${modelFilament.materialName} + ${supportFilament.materialName} (поддержки)`
    }
  }

  private async writeMaterialProfiles(targetDir: string, printer: PrinterInfo, material: MaterialInfo, settings: PrintSettings, colors: string[], multi: boolean, allowBaseFilament = false): Promise<PreparedProfiles> {
    const machine = await this.buildCombinedSettings(printer.id, settings, { multiMaterial: multi, vendorGcode: true })
    await mkdir(targetDir, { recursive: true })
    const settingsPath = join(targetDir, 'machine-process.json')
    await writeFile(settingsPath, JSON.stringify(machine.data, null, 2), 'utf8')

    const filamentPaths: string[] = []
    const notes = [...machine.notes]
    let firstMaterialName = ''
    for (let index = 0; index < colors.length; index += 1) {
      const filament = await this.buildFilament(material.id, printer.id, colors[index], settings, allowBaseFilament)
      if (!firstMaterialName) firstMaterialName = filament.materialName
      if (multi) {
        const label = `${filament.data.name} ${index + 1}`
        filament.data.name = label
        filament.data.filament_settings_id = [label]
      }
      const filename = multi ? `filament-${index + 1}.json` : 'filament.json'
      const path = join(targetDir, filename)
      await writeFile(path, JSON.stringify(filament.data, null, 2), 'utf8')
      filamentPaths.push(path)
      notes.push(...filament.notes)
    }
    return {
      settingsPath,
      filamentPath: filamentPaths[0],
      filamentPaths,
      notes: multi ? [...notes, `Многокрасочная печать: ${colors.length} филаментов (${colors.join(', ')}).`] : notes,
      machineName: machine.machineName,
      processName: machine.processName,
      materialName: multi ? `${firstMaterialName} ×${colors.length}` : firstMaterialName
    }
  }

  async status(printerId: string, materialId: string): Promise<{ printerReady: boolean; materialReady: boolean; notes: string[] }> {
    const printer = this.printerAvailability(printerId)
    const material = this.materialAvailability(materialId, printerId)
    return {
      printerReady: printer.ready,
      materialReady: material.ready,
      notes: [printer.note, material.note].filter(Boolean) as string[]
    }
  }
}

function ensureG92(value: unknown): string {
  const text = typeof value === 'string' ? value : ''
  return /G92\s+E0/.test(text) ? text : `${text}${text && !text.endsWith('\n') ? '\n' : ''}G92 E0`
}

function normalizeColor(value: string | null | undefined): string {
  const match = String(value || '').trim().match(/^#?([0-9a-fA-F]{6})$/)
  return match ? `#${match[1].toUpperCase()}` : '#9AA0A6'
}

function inferKind(path: string): Kind | null {
  const lower = path.toLowerCase().replace(/\\/g, '/')
  if (lower.includes('/machine/') || lower.includes('/printer/')) return 'machine'
  if (lower.includes('/process/')) return 'process'
  if (lower.includes('/filament/')) return 'filament'
  try {
    const data = JSON.parse(readFileSync(path, 'utf8'))
    const type = String(data.type || '').toLowerCase()
    if (type === 'machine' || type === 'printer') return 'machine'
    if (type === 'process') return 'process'
    if (type === 'filament') return 'filament'
  } catch {
    return null
  }
  return null
}

export function profileNames(printerId: string, materialId: string): { printer: string; material: string } {
  const printer = getPrinter(printerId)
  const material = getMaterial(materialId)
  const map = PRINTER_PROCESS_MAP[printerId]
  return {
    printer: printer.profileName,
    material: map ? `${material.profileName} ${map.materialSuffix}` : material.profileName
  }
}

export function directoryExists(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

export function resolveMaybe(base: string, ...parts: string[]): string {
  return resolve(dirname(base), ...parts)
}
