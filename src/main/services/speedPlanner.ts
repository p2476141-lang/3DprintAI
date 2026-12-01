import type { MaterialInfo, MeshAnalysis, PrintSettings } from '../../shared/types'

export interface ProfileSpeeds {
  outerWall: number
  innerWall: number
  infill: number
  travel: number
  initialLayer: number
  bridge: number
  support: number
}

export interface SpeedSource {
  title: string
  url: string
}

export interface SpeedPlan {
  settings: Pick<PrintSettings, 'speedMmS' | 'outerWallSpeed' | 'innerWallSpeed' | 'infillSpeed' | 'supportSpeed' | 'supportInterfaceSpeed' | 'travelSpeed' | 'initialLayerSpeed' | 'bridgeSpeed' | 'acceleration' | 'jerk' | 'fanMax'>
  strategy: 'quality' | 'balanced' | 'fast'
  notes: string[]
  sources: SpeedSource[]
}

const SOURCES: Record<string, SpeedSource> = {
  filamentGuide: {
    title: 'Bambu Lab Wiki — Filament Guide: Printer, Nozzle, Build Plate and Parameters',
    url: 'https://wiki.bambulab.com/en/general/filament-guide-material-table'
  },
  orcaSettings: {
    title: 'OrcaSlicer Wiki — Print Settings (speed, supports, bridges)',
    url: 'https://github.com/OrcaSlicer/OrcaSlicer/wiki'
  }
}

interface MaterialGuidance {
  factor: number
  bridge: number
  overhangOuterCap: number
  supportFactor: number
  fanMax: number
  note: string
}

const MATERIAL_GUIDANCE: Record<string, MaterialGuidance> = {
  PLA: {
    factor: 1,
    bridge: 55,
    overhangOuterCap: 120,
    supportFactor: 0.65,
    fanMax: 100,
    note: 'PLA допускает высокие скорости и активное охлаждение; внешние стенки всё равно медленнее заполнения.'
  },
  PETG: {
    factor: 0.75,
    bridge: 35,
    overhangOuterCap: 110,
    supportFactor: 0.55,
    fanMax: 60,
    note: 'PETG чувствителен к потоку и налипанию: скорость ниже PLA, обдув умеренный, поддержки печатаются медленнее.'
  },
  ABS: {
    factor: 0.7,
    bridge: 40,
    overhangOuterCap: 100,
    supportFactor: 0.6,
    fanMax: 30,
    note: 'ABS требует закрытой камеры и ограниченного обдува; скорости ниже, иначе возможны расслоение и усадка.'
  },
  ASA: {
    factor: 0.7,
    bridge: 40,
    overhangOuterCap: 100,
    supportFactor: 0.6,
    fanMax: 30,
    note: 'ASA близок к ABS: закрытая камера, умеренные скорости и слабый обдув.'
  },
  TPU: {
    factor: 0.3,
    bridge: 20,
    overhangOuterCap: 60,
    supportFactor: 0.4,
    fanMax: 40,
    note: 'TPU печатается медленно из-за гибкости филамента; высокая скорость даёт недоэкструзию и петли.'
  },
  DEFAULT: {
    factor: 0.8,
    bridge: 40,
    overhangOuterCap: 100,
    supportFactor: 0.6,
    fanMax: 80,
    note: 'Для неизвестного материала взяты консервативные скорости; проверьте профиль производителя.'
  }
}

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value))

function guidanceFor(material: MaterialInfo): MaterialGuidance {
  const type = material.type.toUpperCase()
  const direct = MATERIAL_GUIDANCE[type]
  if (direct) return direct
  if (type.startsWith('PLA')) return MATERIAL_GUIDANCE.PLA
  if (type.startsWith('PETG')) return MATERIAL_GUIDANCE.PETG
  if (type.startsWith('ABS')) return MATERIAL_GUIDANCE.ABS
  if (type.startsWith('ASA')) return MATERIAL_GUIDANCE.ASA
  if (type.startsWith('TPU')) return MATERIAL_GUIDANCE.TPU
  return MATERIAL_GUIDANCE.DEFAULT
}

/**
 * Deterministic speed selection. The profile supplies the printer's intended
 * speeds, the material guide supplies conservative per-polymer limits and the
 * model analysis supplies overhang/bridge/size facts. Sources are returned so
 * the AI can explain a decision instead of inventing a reason.
 */
export function planAdaptiveSpeeds(input: {
  profile: ProfileSpeeds
  material: MaterialInfo
  analysis: MeshAnalysis
  settings: PrintSettings
}): SpeedPlan {
  const { profile, material, analysis, settings } = input
  const guidance = guidanceFor(material)
  const layerHeight = Math.max(0.04, settings.layerHeight || 0.2)
  const lineWidth = Math.max(0.2, settings.lineWidth ?? 0.42)
  const maxFlow = Math.max(2, settings.maxVolumetricSpeed ?? material.maxVolumetricSpeed ?? 12)
  const flowSpeed = maxFlow / (lineWidth * layerHeight)
  const overhangRatio = clamp((analysis.overhangPercent ?? 0) / 100, 0, 1)
  const overhangArea = Math.max(0, analysis.overhangAreaMm2 ?? 0)
  const dims = analysis.dimensions
  const layers = Math.max(1, Math.ceil(dims.z / layerHeight))
  const thinTall = Math.min(dims.x, dims.y) < 28 && dims.z > 60
  const manyOverhangs = overhangRatio > 0.035 || overhangArea > 500
  const smallPart = analysis.volumeMm3 < 8_000
  const supportsEnabled = settings.supports !== 'off'
  const qualityFirst = manyOverhangs || thinTall || material.type.toUpperCase() === 'TPU'

  let outerWall = Math.min(profile.outerWall * guidance.factor, flowSpeed * 0.8, 180)
  let innerWall = Math.min(profile.innerWall * guidance.factor, flowSpeed * 1.1, 300)
  let infill = Math.min(profile.infill * guidance.factor, flowSpeed * 1.25, 350)
  let bridge = Math.min(profile.bridge * guidance.factor, guidance.bridge)
  let support = supportsEnabled ? Math.min(profile.support * guidance.supportFactor, 120) : undefined
  let supportInterface = support != null ? Math.min(support, 80) : undefined
  const travel = Math.min(500, Math.max(200, profile.travel))
  const initialLayer = Math.min(30, Math.max(15, profile.initialLayer))

  if (manyOverhangs) {
    outerWall = Math.min(outerWall, guidance.overhangOuterCap)
    innerWall = Math.min(innerWall, 160)
    infill = Math.min(infill, 180)
    bridge = Math.min(bridge, 35)
    if (support != null) support = Math.min(support, 80)
    if (supportInterface != null) supportInterface = Math.min(supportInterface, 45)
  }
  if (thinTall) {
    outerWall = Math.min(outerWall, 90)
    innerWall = Math.min(innerWall, 130)
    infill = Math.min(infill, 150)
    if (support != null) support = Math.min(support, 70)
  }
  if (smallPart) {
    outerWall = Math.min(outerWall, 100)
    infill = Math.min(infill, 160)
  }

  const strategy: SpeedPlan['strategy'] = qualityFirst ? 'quality' : layers > 350 ? 'balanced' : 'fast'
  const notes = [
    `${material.type}: ${guidance.note}`,
    `профиль: внешняя ${profile.outerWall}, заполнение ${profile.infill} мм/с; материал ограничивает множителем ${guidance.factor}`,
    `поток ${maxFlow} мм³/с ограничивает скорость до ~${Math.round(flowSpeed)} мм/с`,
    `слоёв: ${layers}${overhangArea > 0 ? `, нависания: ${Math.round(overhangArea)} мм²` : ''}`,
    ...(manyOverhangs ? ['есть нависания/мосты — внешние стенки и мосты замедлены'] : []),
    ...(thinTall ? ['тонкая высокая деталь — снижены ускорения'] : []),
    ...(smallPart ? ['небольшая деталь — ограничена скорость для охлаждения'] : []),
    ...(supportsEnabled ? [`поддержки включены — базовая ${Math.round(support ?? 0)} мм/с, интерфейс ${Math.round(supportInterface ?? 0)} мм/с`] : [])
  ]

  return {
    strategy,
    notes,
    sources: [SOURCES.filamentGuide, SOURCES.orcaSettings],
    settings: {
      speedMmS: Math.round((outerWall + innerWall + infill) / 3),
      outerWallSpeed: Math.round(outerWall),
      innerWallSpeed: Math.round(innerWall),
      infillSpeed: Math.round(infill),
      supportSpeed: support == null ? undefined : Math.round(support),
      supportInterfaceSpeed: supportInterface == null ? undefined : Math.round(supportInterface),
      travelSpeed: Math.round(travel),
      initialLayerSpeed: Math.round(initialLayer),
      bridgeSpeed: Math.round(bridge),
      acceleration: thinTall ? 1500 : settings.acceleration,
      jerk: thinTall ? 6 : settings.jerk,
      fanMax: manyOverhangs ? guidance.fanMax : Math.min(guidance.fanMax, settings.fanMax ?? guidance.fanMax)
    }
  }
}
