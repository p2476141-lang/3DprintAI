import type { EmbeddedModelSettings, PrintSettings } from '../../shared/types'

/**
 * Fields that depend on the filament, nozzle and calibration. The author's 3MF
 * profile was made for another filament (often PLA), so our calibrated values
 * always win for these keys.
 */
const MATERIAL_KEYS = new Set<keyof PrintSettings>([
  'nozzleTemp', 'bedTemp', 'flowRatio', 'pressureAdvance', 'retractionLength', 'retractionSpeed',
  'zHop', 'maxVolumetricSpeed', 'fanMin', 'fanMax', 'firstLayerFan', 'nozzleDiameter',
  'extruderType', 'plateType', 'flushVolumesMatrix', 'flushMultiplier'
])

const LABELS: Partial<Record<keyof PrintSettings, string>> = {
  layerHeight: 'слой',
  initialLayerHeight: 'первый слой',
  walls: 'стен',
  topLayers: 'верхних слоёв',
  bottomLayers: 'нижних слоёв',
  infillPercent: 'заполнение, %',
  infillPattern: 'узор заполнения',
  lineWidth: 'ширина линии',
  supports: 'поддержки',
  supportPlacement: 'размещение поддержек',
  supportAngle: 'угол поддержек',
  supportTopZDistance: 'зазор сверху поддержек',
  supportBottomZDistance: 'зазор снизу поддержек',
  supportInterfaceLayers: 'слоёв интерфейса',
  supportInterfaceSpacing: 'шаг интерфейса',
  supportInterfacePattern: 'узор интерфейса',
  supportObjectXyDistance: 'отступ поддержек XY',
  supportBasePatternSpacing: 'шаг основания поддержек',
  supportIroning: 'проглаживание интерфейса',
  brimWidth: 'кайма, мм',
  brimGap: 'зазор каймы, мм',
  bridgeFlow: 'поток моста',
  bridgeSpeed: 'скорость мостов',
  outerWallSpeed: 'скорость внешней стенки',
  innerWallSpeed: 'скорость внутренней стенки',
  infillSpeed: 'скорость заполнения',
  supportSpeed: 'скорость поддержек',
  supportInterfaceSpeed: 'скорость интерфейса поддержек',
  travelSpeed: 'скорость перемещений',
  initialLayerSpeed: 'скорость первого слоя',
  acceleration: 'ускорение',
  jerk: 'jerk',
  skirtLoops: 'контуров skirt',
  raftLayers: 'слоёв raft'
}

/** Speeds/acceleration also come from the author's profile. */
const SPEED_KEYS = new Set<keyof PrintSettings>([
  'outerWallSpeed', 'innerWallSpeed', 'infillSpeed', 'supportSpeed', 'supportInterfaceSpeed',
  'travelSpeed', 'initialLayerSpeed', 'bridgeSpeed', 'acceleration'
])

/** Ranges accepted by ProjectService.updatePrintSettings. */
const RANGES: Partial<Record<keyof PrintSettings, [number, number]>> = {
  layerHeight: [0.04, 0.6],
  initialLayerHeight: [0.04, 1],
  walls: [1, 8],
  topLayers: [0, 10],
  bottomLayers: [0, 10],
  infillPercent: [0, 100],
  lineWidth: [0.2, 1.2],
  supportAngle: [0, 90],
  supportTopZDistance: [0, 2],
  supportBottomZDistance: [0, 5],
  supportInterfaceLayers: [0, 5],
  supportInterfaceSpacing: [0.1, 5],
  supportObjectXyDistance: [0.05, 5],
  supportBasePatternSpacing: [0.2, 10],
  bridgeFlow: [0.5, 1.5],
  brimWidth: [0, 20],
  brimGap: [0, 5],
  bridgeSpeed: [5, 200],
  outerWallSpeed: [5, 500],
  innerWallSpeed: [5, 500],
  infillSpeed: [5, 500],
  supportSpeed: [5, 500],
  supportInterfaceSpeed: [5, 500],
  travelSpeed: [5, 500],
  initialLayerSpeed: [5, 500],
  acceleration: [100, 20000],
  jerk: [1, 50],
  skirtLoops: [0, 10],
  raftLayers: [0, 10]
}

function describe(value: unknown): string {
  if (value === undefined || value === null) return '—'
  if (value === true) return 'вкл'
  if (value === false) return 'выкл'
  if (value === 'off') return 'выкл'
  if (value === 'normal') return 'обычные'
  if (value === 'everywhere') return 'везде'
  if (value === 'buildplate') return 'от стола'
  return String(value)
}

export interface EmbeddedAdaptation {
  settings: PrintSettings
  changes: string[]
}

/**
 * Take the geometry-related settings from the author's 3MF profile (brim,
 * supports, layer height, walls, infill…) but keep our filament values:
 * temperature, flow, pressure advance, retraction and max volumetric speed.
 */
export function adaptEmbeddedProfile(
  current: PrintSettings,
  embedded: EmbeddedModelSettings | undefined,
  material: { name: string; type: string }
): EmbeddedAdaptation | null {
  const profile = embedded?.profile
  if (!profile) return null
  const settings: PrintSettings = { ...current }
  const changes: string[] = []
  const applied: Array<keyof PrintSettings> = []
  for (const key of Object.keys(profile) as Array<keyof PrintSettings>) {
    if (MATERIAL_KEYS.has(key)) continue
    const value = profile[key]
    if (value === undefined) continue
    const range = RANGES[key]
    if (range && (typeof value !== 'number' || value < range[0] || value > range[1])) continue
    if (current[key] === value) continue
    ;(settings as unknown as Record<string, unknown>)[key] = value
    applied.push(key)
    changes.push(`${LABELS[key] ?? key}: ${describe(current[key])} → ${describe(value)}`)
  }
  if (applied.length === 0) return null
  if (applied.some((key) => SPEED_KEYS.has(key))) settings.speedMode = 'manual'
  const authorType = embedded?.filamentType ? ` (${embedded.filamentType})` : ''
  const values = [
    settings.nozzleTemp != null ? `${settings.nozzleTemp} °C` : null,
    settings.flowRatio != null ? `поток ${settings.flowRatio}` : null,
    settings.maxVolumetricSpeed != null ? `макс. поток ${settings.maxVolumetricSpeed} мм³/с` : null,
    settings.retractionLength != null ? `ретракт ${settings.retractionLength} мм` : null
  ].filter(Boolean).join(', ')
  changes.unshift(`Профиль автора${authorType} адаптирован под ${material.name}: ${values}.`)
  return { settings, changes }
}
