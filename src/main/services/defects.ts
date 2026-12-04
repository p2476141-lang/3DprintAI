import type { DefectFixChange, DefectFixPlan, DefectKind, MaterialInfo, PrinterInfo, PrintSettings, VisionReport } from '../../shared/types'

const CALIBRATION_URL = 'https://github.com/OrcaSlicer/OrcaSlicer/wiki/Calibration'
const FLOW_URL = 'https://github.com/OrcaSlicer/OrcaSlicer/wiki/Flow-Rate'
const PRESSURE_ADVANCE_URL = 'https://github.com/OrcaSlicer/OrcaSlicer/wiki/Pressure-Advance'

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function numberOr(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function addChange(changes: DefectFixChange[], settings: PrintSettings, key: keyof PrintSettings, to: number | string | boolean, reason: string): void {
  const from = settings[key]
  if (from === undefined || from === null || from === '') return
  if (from === to) return
  changes.push({ key, from: from as DefectFixChange['from'], to, reason })
}

function buildPlan(
  kind: DefectKind,
  label: string,
  confidence: DefectFixPlan['confidence'],
  settings: PrintSettings,
  material: MaterialInfo,
  printer: PrinterInfo,
  notes: string[] = []
): DefectFixPlan {
  const changes: DefectFixChange[] = []
  const directDrive = !/ender|cr-\d|bowden|artillery/i.test(`${printer.id} ${printer.name}`)
  const nozzleMin = numberOr(material.nozzleMin, 190)
  const nozzleMax = numberOr(material.nozzleMax, 240)
  const bedMin = numberOr(material.bedTempMin, 50)
  const bedMax = numberOr(material.bedTempMax, 70)
  let calibration: DefectFixPlan['calibration'] = null

  switch (kind) {
    case 'stringing': {
      const currentRetraction = numberOr(settings.retractionLength, 0)
      const targetRetraction = directDrive
        ? (currentRetraction >= 0.6 && currentRetraction <= 1.2 ? currentRetraction : 0.8)
        : (currentRetraction >= 3 && currentRetraction <= 7 ? currentRetraction : 4.5)
      addChange(changes, settings, 'retractionLength', round(targetRetraction), directDrive
        ? 'Для прямого экструдера A1 длина ретракта 0.6–1.2 мм; 4 мм избыточна и даёт недоподачу.'
        : 'Для Bowden-экструдера нужна большая длина ретракта, чем для прямого.')
      const currentSpeed = numberOr(settings.retractionSpeed, 0)
      if (currentSpeed < 35 || currentSpeed > 60) {
        addChange(changes, settings, 'retractionSpeed', directDrive ? 45 : 55, 'Скорость ретракта в рабочих пределах; слишком высокая рвёт подачу.')
      }
      const currentTemp = numberOr(settings.nozzleTemp, material.nozzleRecommended ?? nozzleMin)
      if (currentTemp - 5 >= nozzleMin) {
        addChange(changes, settings, 'nozzleTemp', round(currentTemp - 5), 'Снижение температуры уменьшает текучесть пластика; не ниже минимума материала.')
      }
      if (numberOr(settings.travelSpeed, 0) < 200) {
        addChange(changes, settings, 'travelSpeed', 250, 'Более быстрый холостой ход сокращает время истечения сопла.')
      }
      calibration = {
        test: 'Retraction test + temperature tower',
        reason: 'Stringing зависит от ретракта и температуры; подбирать их нужно тестом, а не на глаз.',
        url: CALIBRATION_URL
      }
      break
    }
    case 'warping': {
      const bed = numberOr(settings.bedTemp, material.bedTemp ?? bedMin)
      if (bed + 5 <= bedMax) {
        addChange(changes, settings, 'bedTemp', round(bed + 5), 'Чуть более тёплый стол улучшает адгезию первого слоя.')
      }
      if (numberOr(settings.initialLayerSpeed, 0) > 25) {
        addChange(changes, settings, 'initialLayerSpeed', 25, 'Медленный первый слой улучшает прилипание и уменьшает отрыв углов.')
      }
      if (numberOr(settings.brimWidth, 0) < 5) {
        addChange(changes, settings, 'brimWidth', 5, 'Кайма увеличивает площадь контакта с столом.')
      }
      calibration = {
        test: 'First layer + bed leveling',
        reason: 'Warping часто лечится уровнем стола, первым слоем и температурой стола, а не настройками экструзии.',
        url: CALIBRATION_URL
      }
      break
    }
    case 'layer_shift': {
      if (numberOr(settings.acceleration, 0) > 1000) {
        addChange(changes, settings, 'acceleration', Math.max(500, Math.round(numberOr(settings.acceleration, 2000) * 0.8)), 'Снижение ускорения уменьшает нагрузку на ремни и каретку.')
      }
      if (numberOr(settings.jerk, 0) > 5) {
        addChange(changes, settings, 'jerk', Math.max(4, Math.round(numberOr(settings.jerk, 8) * 0.8)), 'Меньший jerk снижает рывки на углах.')
      }
      calibration = {
        test: 'Belt tension and mechanical check',
        reason: 'Сдвиг слоёв — механическая проблема: ремни, винты, люфт каретки. Настройками слайсера её не доказать и не вылечить полностью.',
        url: CALIBRATION_URL
      }
      notes.push('Сдвиг слоёв нельзя гарантированно исправить только профилем. Нужна проверка ремней и механики.')
      break
    }
    case 'under_extrusion': {
      const flow = numberOr(settings.flowRatio, 1)
      if (flow < 1.08) addChange(changes, settings, 'flowRatio', round(clamp(flow * 1.03, 0.9, 1.08), 3), 'Небольшое увеличение потока компенсирует недоподачу; выше 1.08 без калибровки не поднимаем.')
      const temp = numberOr(settings.nozzleTemp, material.nozzleRecommended ?? nozzleMin)
      if (temp + 5 <= nozzleMax) addChange(changes, settings, 'nozzleTemp', round(temp + 5), 'Повышение температуры в пределах материала улучшает текучесть.')
      calibration = {
        test: 'Flow Rate calibration',
        reason: 'Недоподача лечится калибровкой потока по OrcaCube/Flow Rate, а не догадкой.',
        url: FLOW_URL
      }
      break
    }
    case 'over_extrusion': {
      const flow = numberOr(settings.flowRatio, 1)
      if (flow > 0.92) addChange(changes, settings, 'flowRatio', round(clamp(flow * 0.97, 0.9, 1.2), 3), 'Уменьшение потока убирает наплывы и бугры.')
      const temp = numberOr(settings.nozzleTemp, material.nozzleRecommended ?? nozzleMin)
      if (temp - 5 >= nozzleMin) addChange(changes, settings, 'nozzleTemp', round(temp - 5), 'Снижение температуры уменьшает избыточное растекание.')
      calibration = {
        test: 'Flow Rate calibration',
        reason: 'Переподача проверяется калибровкой потока и сушкой филамента.',
        url: FLOW_URL
      }
      break
    }
    case 'poor_bridging': {
      const bridge = numberOr(settings.bridgeSpeed, 40)
      addChange(changes, settings, 'bridgeSpeed', Math.max(10, round(bridge * 0.75)), 'Мосты печатаются медленнее, чтобы нить успевала застывать.')
      const bridgeFlow = numberOr(settings.bridgeFlow, 1)
      addChange(changes, settings, 'bridgeFlow', round(clamp(bridgeFlow * 1.05, 0.8, 1.2), 3), 'Небольшое увеличение потока моста компенсирует провис.')
      addChange(changes, settings, 'fanMax', 100, 'Максимальный обдув помогает мостам застывать в воздухе.')
      calibration = {
        test: 'Bridge test',
        reason: 'Качество мостов зависит от скорости, потока и обдува; проверяется отдельным bridge-тестом.',
        url: CALIBRATION_URL
      }
      break
    }
    case 'layer_adhesion': {
      const temp = numberOr(settings.nozzleTemp, material.nozzleRecommended ?? nozzleMin)
      if (temp + 5 <= nozzleMax) addChange(changes, settings, 'nozzleTemp', round(temp + 5), 'Повышение температуры в пределах материала улучшает межслойное соединение.')
      if (numberOr(settings.fanMax, 0) > 80) addChange(changes, settings, 'fanMax', 80, 'Меньший обдув уменьшает охлаждение слоя и расслоение.')
      calibration = {
        test: 'Temperature tower',
        reason: 'Температурная башня покажет, при какой температуре слои соединяются без деформаций.',
        url: CALIBRATION_URL
      }
      break
    }
    default:
      return {
        kind: 'unknown',
        label: 'Дефект не распознан уверенно',
        confidence: 'low',
        changes: [],
        patches: {},
        calibration: null,
        notes: ['По фото нет достаточных оснований менять настройки. Нужны дополнительные ракурсы или тестовая печать.']
      }
  }

  const patches: Partial<PrintSettings> = {}
  for (const change of changes) (patches as Record<string, unknown>)[change.key] = change.to
  if (changes.some((change) => ['speedMmS', 'outerWallSpeed', 'innerWallSpeed', 'infillSpeed', 'travelSpeed', 'initialLayerSpeed', 'bridgeSpeed', 'acceleration', 'jerk'].includes(String(change.key)))) {
    patches.speedMode = 'manual'
  }

  return {
    kind,
    label,
    confidence,
    changes,
    patches,
    calibration,
    notes
  }
}

export function planDefectFix(report: VisionReport, settings: PrintSettings, material: MaterialInfo, printer: PrinterInfo): DefectFixPlan {
  const text = [
    report.summary,
    ...report.findings.flatMap((finding) => [finding.title, finding.visibleEvidence, ...finding.probableCauses]),
    ...report.assumptions,
    ...report.recommendations
  ].join(' ').toLowerCase()

  const confirmed = report.findings.some((finding) => finding.confirmed)
  const confidence: DefectFixPlan['confidence'] = confirmed ? 'high' : report.findings.length > 0 ? 'medium' : 'low'

  if (/(мост|bridge|провис)/i.test(text)) return buildPlan('poor_bridging', 'Плохие мосты', confidence, settings, material, printer)
  if (/(string|ните|паутин|волос|ooz)/i.test(text)) return buildPlan('stringing', 'Stringing / нити', confidence, settings, material, printer)
  if (/(warp|отсло|откле|деформ|загиб|угол|адгез)/i.test(text)) return buildPlan('warping', 'Warping / отрыв от стола', confidence, settings, material, printer)
  if (/(shift|сдвиг|смещен|смещён|слои.?сдвин)/i.test(text)) return buildPlan('layer_shift', 'Layer shift / сдвиг слоёв', confidence, settings, material, printer)
  if (/(недоподач|under.?extrusion|пропуск|неполн|пустот)/i.test(text)) return buildPlan('under_extrusion', 'Недоподача', confidence, settings, material, printer)
  if (/(переподач|over.?extrusion|наплыв|blob|бугор|избыточ)/i.test(text)) return buildPlan('over_extrusion', 'Переподача', confidence, settings, material, printer)
  if (/(мост|bridge|провис)/i.test(text)) return buildPlan('poor_bridging', 'Плохие мосты', confidence, settings, material, printer)
  if (/(рассло|межслой|adhesion|слои.?соедин)/i.test(text)) return buildPlan('layer_adhesion', 'Межслойное соединение', confidence, settings, material, printer)
  return buildPlan('unknown', 'Дефект не распознан уверенно', 'low', settings, material, printer)
}

const TOOL_KEYS: Partial<Record<keyof PrintSettings, string>> = {
  layerHeight: 'layer_height_mm',
  initialLayerHeight: 'initial_layer_height_mm',
  infillPercent: 'infill_percent',
  walls: 'walls',
  topLayers: 'top_layers',
  bottomLayers: 'bottom_layers',
  lineWidth: 'line_width_mm',
  infillPattern: 'infill_pattern',
  supports: 'supports',
  supportPlacement: 'support_placement',
  supportAngle: 'support_angle_deg',
  supportTopZDistance: 'support_top_z_mm',
  supportBottomZDistance: 'support_bottom_z_mm',
  supportInterfaceLayers: 'support_interface_layers',
  supportInterfaceSpacing: 'support_interface_spacing_mm',
  supportBasePatternSpacing: 'support_base_spacing_mm',
  bridgeSpeed: 'bridge_speed_mm_s',
  bridgeFlow: 'bridge_flow_ratio',
  flowRatio: 'flow_ratio',
  pressureAdvance: 'pressure_advance',
  retractionLength: 'retraction_length_mm',
  retractionSpeed: 'retraction_speed_mm_s',
  zHop: 'z_hop_mm',
  maxVolumetricSpeed: 'max_volumetric_speed_mm3_s',
  nozzleTemp: 'nozzle_temp_c',
  bedTemp: 'bed_temp_c',
  fanMin: 'fan_min_percent',
  fanMax: 'fan_max_percent',
  firstLayerFan: 'first_layer_fan_percent',
  outerWallSpeed: 'outer_wall_speed_mm_s',
  innerWallSpeed: 'inner_wall_speed_mm_s',
  infillSpeed: 'infill_speed_mm_s',
  travelSpeed: 'travel_speed_mm_s',
  initialLayerSpeed: 'initial_layer_speed_mm_s',
  acceleration: 'acceleration_mm_s2',
  jerk: 'jerk_mm_s',
  brimWidth: 'brim_mm',
  brimGap: 'brim_gap_mm',
  skirtLoops: 'skirt_loops',
  raftLayers: 'raft_layers',
  plateType: 'plate_type'
}

export function defectToolArgs(plan: DefectFixPlan): Record<string, number | string | boolean> {
  const args: Record<string, number | string | boolean> = {}
  for (const change of plan.changes) {
    const key = TOOL_KEYS[change.key]
    if (key) args[key] = change.to
  }
  return args
}