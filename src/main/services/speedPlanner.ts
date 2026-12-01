import type { MaterialInfo, MeshAnalysis, PrintSettings } from '../../shared/types'

export interface ProfileSpeeds {
  outerWall: number
  innerWall: number
  infill: number
  travel: number
  initialLayer: number
  bridge: number
}

export interface SpeedPlan {
  settings: Pick<PrintSettings, 'speedMmS' | 'outerWallSpeed' | 'innerWallSpeed' | 'infillSpeed' | 'travelSpeed' | 'initialLayerSpeed' | 'bridgeSpeed' | 'acceleration' | 'jerk' | 'fanMax'>
  strategy: 'quality' | 'balanced' | 'fast'
  notes: string[]
}

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value))

/**
 * Deterministic speed selection. The model provides geometry facts, the
 * profile provides the printer's intended speeds and the material/calibration
 * limits cap what the hotend can actually melt.
 */
export function planAdaptiveSpeeds(input: {
  profile: ProfileSpeeds
  material: MaterialInfo
  analysis: MeshAnalysis
  settings: PrintSettings
}): SpeedPlan {
  const { profile, material, analysis, settings } = input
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
  const qualityFirst = manyOverhangs || thinTall

  let outerWall = Math.min(profile.outerWall, flowSpeed * 0.8, 180)
  let innerWall = Math.min(profile.innerWall, flowSpeed * 1.1, 300)
  let infill = Math.min(profile.infill, flowSpeed * 1.25, 350)
  const travel = Math.min(500, Math.max(200, profile.travel))
  const initialLayer = Math.min(30, Math.max(15, profile.initialLayer))
  let bridge = Math.min(profile.bridge, 50)

  if (manyOverhangs) {
    outerWall = Math.min(outerWall, 110)
    innerWall = Math.min(innerWall, 160)
    infill = Math.min(infill, 180)
    bridge = Math.min(bridge, 35)
  }
  if (thinTall) {
    outerWall = Math.min(outerWall, 90)
    innerWall = Math.min(innerWall, 130)
    infill = Math.min(infill, 150)
  }
  if (smallPart) {
    outerWall = Math.min(outerWall, 100)
    infill = Math.min(infill, 160)
  }

  const strategy: SpeedPlan['strategy'] = qualityFirst ? 'quality' : layers > 350 ? 'balanced' : 'fast'
  const notes = [
    `профиль: внешняя ${profile.outerWall}, заполнение ${profile.infill} мм/с`,
    `поток ${maxFlow} мм³/с ограничивает скорость до ~${Math.round(flowSpeed)} мм/с`,
    `слоёв: ${layers}${overhangArea > 0 ? `, нависания: ${Math.round(overhangArea)} мм²` : ''}`,
    ...(manyOverhangs ? ['есть нависания/мосты — внешние стенки и мосты замедлены'] : []),
    ...(thinTall ? ['тонкая высокая деталь — снижены ускорения'] : []),
    ...(smallPart ? ['небольшая деталь — ограничена скорость для охлаждения'] : [])
  ]

  return {
    strategy,
    notes,
    settings: {
      speedMmS: Math.round((outerWall + innerWall + infill) / 3),
      outerWallSpeed: Math.round(outerWall),
      innerWallSpeed: Math.round(innerWall),
      infillSpeed: Math.round(infill),
      travelSpeed: Math.round(travel),
      initialLayerSpeed: Math.round(initialLayer),
      bridgeSpeed: Math.round(bridge),
      acceleration: thinTall ? 1500 : settings.acceleration,
      jerk: thinTall ? 6 : settings.jerk,
      fanMax: manyOverhangs ? 100 : settings.fanMax
    }
  }
}
