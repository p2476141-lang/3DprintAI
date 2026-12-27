import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { unzipSync, zipSync } from 'fflate'
import type { GcodeIssue, GcodeLayerInfo, GcodePreview, GcodeSmartAnalysis, GcodeValidation, MaterialInfo, PrinterInfo, PrintSettings, PurgeMatrix, SliceStats } from '../../shared/types'

const FEATURE_COLORS: Record<string, string> = {
  perimeter: '#2f7ef7',
  infill: '#79b8ff',
  support: '#a59cff',
  solid: '#4b9df8',
  bridge: '#33b5a9',
  skirt: '#c7d5e6',
  other: '#93a9c4'
}

const FEATURE_MAP: Record<string, keyof typeof FEATURE_COLORS> = {
  'Outer wall': 'perimeter',
  'Inner wall': 'perimeter',
  'Overhang wall': 'perimeter',
  'Sparse infill': 'infill',
  'Internal solid infill': 'solid',
  'Top surface': 'solid',
  'Bottom surface': 'solid',
  'Bridge': 'bridge',
  'Support': 'support',
  'Support interface': 'support',
  'Skirt': 'skirt',
  'Brim': 'skirt'
}

interface ParsedGcode {
  preview: GcodePreview
  facts: {
    lineCount: number
    moveCount: number
    extrusionMoves: number
    layerCount: number
    maxZ: number
    minX: number
    maxX: number
    minY: number
    maxY: number
    printMinX: number
    printMaxX: number
    printMinY: number
    printMaxY: number
    maxFeedrateMmS: number
    nozzleTemps: number[]
    bedTemps: number[]
    hasRelativeExtrusion: boolean
    hasG92PerLayer: boolean
    endCommands: string[]
    layerTimes: number[]
    layerZ: number[]
    maxFlowMm3S: number
    bridgeMoves: number
    supportMoves: number
    extrusionTime: number
  }
}

function hexToRgb(hex: string): [number, number, number] {
  const value = hex.replace('#', '')
  return [
    parseInt(value.slice(0, 2), 16) / 255,
    parseInt(value.slice(2, 4), 16) / 255,
    parseInt(value.slice(4, 6), 16) / 255
  ]
}

/** Read OrcaSlicer's flush-volumes matrix from the G-code header. */
export async function parsePurgeMatrix(path: string): Promise<PurgeMatrix | undefined> {
  const text = await readFile(path, 'utf8')
  const match = text.match(/^; flush_volumes_matrix = (.+)$/m)
  if (!match) return undefined
  const values = match[1].split(',').map((value) => Number(value.trim())).filter((value) => Number.isFinite(value))
  const size = Math.round(Math.sqrt(values.length))
  if (size < 2 || size * size !== values.length) return undefined
  const volumes: number[][] = []
  for (let row = 0; row < size; row += 1) volumes.push(values.slice(row * size, (row + 1) * size))
  return { size, volumes, totalMm3: Math.round(values.reduce((sum, value) => sum + value, 0)) }
}

/** Verify that a multi-material slice really contains AMS/tool-change commands. */
export async function inspectMultiColorGcode(path: string, expectedFilaments: number): Promise<{
  ok: boolean
  expectedFilaments: number
  filaments: number
  toolChanges: number
  amsChanges: number
  flushBlocks: number
  primeTower: boolean
}> {
  const text = await readFile(path, 'utf8')
  const header = text.slice(0, 200_000)
  const filamentMatch = header.match(/^; filament: (.+)$/m)
  const filaments = filamentMatch ? filamentMatch[1].split(',').length : 1
  const body = text.slice(header.length)
  const toolChanges = (body.match(/^T\d+\s*$/gm) ?? []).length
  const amsChanges = (body.match(/^M620\s/gm) ?? []).length
  const flushBlocks = (body.match(/^; FLUSH_START/gm) ?? []).length
  const primeTower = /^; WIPE_TOWER_START/m.test(body) || /^; Prime tower/m.test(body)
  return {
    ok: filaments >= expectedFilaments && toolChanges > 0 && amsChanges > 0 && flushBlocks > 0 && primeTower,
    expectedFilaments,
    filaments,
    toolChanges,
    amsChanges,
    flushBlocks,
    primeTower
  }
}

/** Parse OrcaSlicer G-code into renderable line segments and validation facts. */
export async function parseGcode(path: string, maxSegments = 1_500_000, filamentColors?: string[], toolColorIndex?: number[]): Promise<ParsedGcode> {
  const text = await readFile(path, 'utf8')
  const lines = text.split(/\r?\n/)
  const positions: number[] = []
  const colors: number[] = []
  const layers: GcodeLayerInfo[] = []
  const featureTotals: Record<string, { segments: number; color: string }> = {}
  const filamentSegments: number[] = []
  let currentTool = 0
  let currentLayerVertices = 0
  let accumulatedVertices = 0
  let currentLayerZ = 0
  let currentLayerIndex = 0
  let currentFeature = 'other'
  let x = 0, y = 0, z = 0
  let relativeE = true
  let lastE = 0
  let hasG92PerLayer = false
  let segmentCount = 0
  let skipped = 0
  let moveCount = 0
  let extrusionMoves = 0
  let maxFeedrate = 0
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, maxZ = -Infinity
  let printMinX = Infinity, printMaxX = -Infinity, printMinY = Infinity, printMaxY = -Infinity, printMinZ = Infinity, printMaxZ = -Infinity
  const nozzleTemps: number[] = []
  const bedTemps: number[] = []
  let sawLayerChange = false
  let declaredLayerCount = 0
  let layerMarkerCount = 0
  let layerTime = 0
  let lastFeedrate = 0
  let maxFlowMm3S = 0
  let bridgeMoves = 0
  let supportMoves = 0
  let extrusionTime = 0
  const layerTimes: number[] = []
  const layerZ: number[] = []

  const finishLayer = (): void => {
    if (currentLayerVertices > 0) {
      accumulatedVertices += currentLayerVertices
      layers.push({ z: currentLayerZ, vertexCount: accumulatedVertices, index: currentLayerIndex++ })
      layerTimes.push(Number(layerTime.toFixed(3)))
      layerZ.push(currentLayerZ)
      currentLayerVertices = 0
      layerTime = 0
    }
  }

  const addSegment = (fromX: number, fromY: number, fromZ: number, toX: number, toY: number, toZ: number, feature: string): void => {
    if (currentLayerZ === 0 && toZ > 0) currentLayerZ = toZ
    if (segmentCount >= maxSegments) {
      skipped++
      return
    }
    const category = FEATURE_MAP[feature] ?? 'other'
    const useFilament = Boolean(filamentColors && filamentColors.length > 1)
    const hexColor = useFilament ? (filamentColors![currentTool] ?? filamentColors![0]) : FEATURE_COLORS[category]
    const [r, g, b] = hexToRgb(hexColor)
    if (useFilament) filamentSegments[currentTool] = (filamentSegments[currentTool] ?? 0) + 1
    positions.push(fromX, fromY, fromZ, toX, toY, toZ)
    colors.push(r, g, b, r, g, b)
    if (category !== 'other') {
      printMinX = Math.min(printMinX, fromX, toX)
      printMaxX = Math.max(printMaxX, fromX, toX)
      printMinY = Math.min(printMinY, fromY, toY)
      printMaxY = Math.max(printMaxY, fromY, toY)
      printMinZ = Math.min(printMinZ, fromZ, toZ)
      printMaxZ = Math.max(printMaxZ, fromZ, toZ)
    }
    currentLayerVertices += 2
    segmentCount++
    featureTotals[category] ??= { segments: 0, color: FEATURE_COLORS[category] }
    featureTotals[category].segments++
  }

  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith(';')) {
      const totalLayers = line.match(/^;\s*total layer number:\s*(\d+)/i)
      if (totalLayers) declaredLayerCount = Math.max(declaredLayerCount, Number(totalLayers[1]))
      const layerNumber = line.match(/^;\s*layer num\/total_layer_count:\s*(\d+)\/(\d+)/i)
      if (layerNumber) declaredLayerCount = Math.max(declaredLayerCount, Number(layerNumber[1]))
      const feature = line.match(/^;\s*FEATURE:\s*(.+)$/i)
      if (feature) currentFeature = feature[1].trim()
      if (/CHANGE_LAYER|LAYER_CHANGE/i.test(line)) {
        layerMarkerCount++
        if (sawLayerChange) finishLayer()
        sawLayerChange = true
        currentLayerZ = 0
      }
      const zHeight = line.match(/^;\s*Z_HEIGHT:\s*([-+0-9.]+)/i)
      if (zHeight) {
        currentLayerZ = Number(zHeight[1])
        if (!sawLayerChange) {
          sawLayerChange = true
        }
      }
      continue
    }
    const command = line.split(';')[0].trim()
    const toolCommand = command.match(/^T(\d+)$/i)
    if (toolCommand) {
      const tool = Number(toolCommand[1])
      // T1000/T255 are Bambu service commands, not filament indices.
      // For a slice with empty colour zones the G-code keeps the original extruder
      // numbers (T0, T2) while materialColors is the compressed list (2 entries).
      const colorIndex = toolColorIndex ? toolColorIndex[tool] : tool
      if (filamentColors && colorIndex !== undefined && colorIndex < filamentColors.length) currentTool = colorIndex
      continue
    }
    if (command === 'M83') { relativeE = true; continue }
    if (command === 'M82') { relativeE = false; continue }
    if (command.startsWith('G92')) {
      const eMatch = command.match(/E(-?\d*\.?\d+)/i)
      if (eMatch) lastE = Number(eMatch[1])
      if (sawLayerChange) hasG92PerLayer = true
      continue
    }
    const temp = command.match(/^M(?:104|109)\s+S([0-9.]+)/i)
    if (temp) { nozzleTemps.push(Number(temp[1])); continue }
    const macroNozzle = command.match(/EXTRUDER_TEMP=([0-9.]+)/i)
    if (macroNozzle) nozzleTemps.push(Number(macroNozzle[1]))
    const macroBed = command.match(/BED_TEMP=([0-9.]+)/i)
    if (macroBed) bedTemps.push(Number(macroBed[1]))
    const bed = command.match(/^M(?:140|190)\s+S([0-9.]+)/i)
    if (bed) { bedTemps.push(Number(bed[1])); continue }
    if (!/^G[0-3]\b/i.test(command)) continue
    moveCount++
    const tokens = command.split(/\s+/)
    const values: Record<string, number> = {}
    for (const token of tokens.slice(1)) {
      const key = token[0]?.toUpperCase()
      if (!key) continue
      const value = Number(token.slice(1))
      if (Number.isFinite(value)) values[key] = value
    }
    if (values.F && values.F > 0) maxFeedrate = Math.max(maxFeedrate, values.F / 60)
    const nx = values.X ?? x
    const ny = values.Y ?? y
    const nz = values.Z ?? z
    if (nz > maxZ) maxZ = nz
    if (nx < minX) minX = nx
    if (nx > maxX) maxX = nx
    if (ny < minY) minY = ny
    if (ny > maxY) maxY = ny
    const eValue = values.E
    const previousE = lastE
    let eDelta = 0
    let extruding = false
    if (eValue !== undefined) {
      if (relativeE) {
        extruding = eValue > 0
        eDelta = eValue
      } else {
        extruding = eValue > lastE + 1e-6
        eDelta = eValue - previousE
      }
      lastE = relativeE ? lastE : eValue
    }
    const feed = values.F && values.F > 0 ? values.F : lastFeedrate
    if (values.F && values.F > 0) lastFeedrate = values.F
    if (feed > 0) {
      let distance = Math.hypot(nx - x, ny - y, nz - z)
      if (/^G[23]\b/i.test(command) && values.I !== undefined && values.J !== undefined) {
        // G2/G3 can describe almost a full circle while the chord is short.
        // Use the real arc length, otherwise flow and layer time are wrong.
        const cx = x + values.I
        const cy = y + values.J
        const radius = Math.hypot(values.I, values.J)
        const startAngle = Math.atan2(y - cy, x - cx)
        const endAngle = Math.atan2(ny - cy, nx - cx)
        let delta = endAngle - startAngle
        if (/^G2\b/i.test(command)) {
          while (delta >= 0) delta -= Math.PI * 2
        } else {
          while (delta <= 0) delta += Math.PI * 2
        }
        distance = radius * Math.abs(delta)
      }
      const seconds = distance / (feed / 60)
      if (Number.isFinite(seconds) && seconds > 0) {
        layerTime += seconds
        if (extruding) {
          extrusionTime += seconds
          // Ignore retraction/wipe blips and absolute-E resets: they produce
          // huge instantaneous "flow" numbers that are not real extrusion.
          if (seconds >= 0.02 && distance >= 0.5 && eDelta > 0 && eDelta < 10) {
            const flow = (eDelta * 2.405) / seconds
            if (Number.isFinite(flow) && flow > maxFlowMm3S) maxFlowMm3S = flow
          }
          if (FEATURE_MAP[currentFeature] === 'bridge') bridgeMoves++
          if (FEATURE_MAP[currentFeature] === 'support') supportMoves++
        }
      }
    }
    if (extruding && (nx !== x || ny !== y)) {
      extrusionMoves++
      addSegment(x, y, z, nx, ny, nz, currentFeature)
    }
    x = nx; y = ny; z = nz
  }
  finishLayer()

  if (layers.length === 0) {
    layers.push({ z: maxZ === -Infinity ? 0 : maxZ, vertexCount: currentLayerVertices, index: 0 })
  }
  const bounds = {
    min: { x: minX === Infinity ? 0 : minX, y: minY === Infinity ? 0 : minY, z: 0 },
    max: { x: maxX === -Infinity ? 0 : maxX, y: maxY === -Infinity ? 0 : maxY, z: maxZ === -Infinity ? 0 : maxZ }
  }
  const printBounds = printMinX === Infinity
    ? bounds
    : {
        min: { x: printMinX, y: printMinY, z: Math.max(0, printMinZ) },
        max: { x: printMaxX, y: printMaxY, z: printMaxZ }
      }
  const endCommands = lines.slice(-1200).map((l) => l.trim()).filter((l) => /^(M104|M140|M84|M18|END_PRINT|PRINT_END|TURN_OFF_HEATERS|SET_HEATER_TEMPERATURE)\b/i.test(l)).slice(-8)
  return {
    preview: {
      sliceId: '',
      positions: new Float32Array(positions).buffer,
      colors: new Float32Array(colors).buffer,
      layers,
      segmentCount,
      bounds: printBounds,
      featureTotals,
      filamentColors: filamentColors && filamentColors.length > 1 ? filamentColors : undefined,
      filamentSegments: filamentColors && filamentColors.length > 1 ? filamentSegments : undefined,
      parserLimitations: skipped > 0 ? [`Показано не более ${maxSegments.toLocaleString('ru-RU')} сегментов; часть траекторий скрыта для стабильности просмотра.`] : []
    },
    facts: {
      lineCount: lines.length,
      moveCount,
      extrusionMoves,
      layerCount: declaredLayerCount || layerMarkerCount || layers.length,
      maxZ: bounds.max.z,
      minX: bounds.min.x,
      maxX: bounds.max.x,
      minY: bounds.min.y,
      maxY: bounds.max.y,
      printMinX: printBounds.min.x,
      printMaxX: printBounds.max.x,
      printMinY: printBounds.min.y,
      printMaxY: printBounds.max.y,
      maxFeedrateMmS: maxFeedrate,
      nozzleTemps,
      bedTemps,
      hasRelativeExtrusion: relativeE,
      hasG92PerLayer,
      endCommands,
      layerTimes,
      layerZ,
      maxFlowMm3S,
      bridgeMoves,
      supportMoves,
      extrusionTime
    }
  }
}

export function parseSliceStats(raw: unknown): SliceStats | null {
  if (!raw || typeof raw !== 'object') return null
  const summary = (raw as any).summary
  if (!summary || typeof summary !== 'object') return null
  const num = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null
  const features: Record<string, { time: number; weight: number; volume: number }> = {}
  if (summary.features && typeof summary.features === 'object') {
    for (const [name, value] of Object.entries(summary.features)) {
      if (!value || typeof value !== 'object') continue
      const item = value as any
      features[name] = {
        time: num(item.time) ?? 0,
        weight: num(item.weight) ?? 0,
        volume: num(item.volume) ?? 0
      }
    }
  }
  return {
    timeSeconds: num(summary.time),
    weightGrams: num(summary.weight),
    filamentMeters: null,
    layerCount: num(summary.layer_count),
    volumeCm3: num(summary.volume) === null ? null : (num(summary.volume) as number) / 1000,
    features
  }
}

export async function validateGcode(path: string, printer: PrinterInfo, material: MaterialInfo, stats: SliceStats | null, settings?: PrintSettings): Promise<GcodeValidation> {
  let parsed: ParsedGcode
  try {
    parsed = await parseGcode(path, 250_000)
  } catch (error) {
    return {
      status: 'invalid',
      checkedAt: new Date().toISOString(),
      issues: [{ code: 'gcode_unreadable', severity: 'error', title: 'G-code не прочитан', description: error instanceof Error ? error.message : String(error) }],
      facts: {}
    }
  }
  const f = parsed.facts
  const issues: GcodeIssue[] = []
  if (f.extrusionMoves === 0) {
    issues.push({ code: 'no_extrusion', severity: 'error', title: 'Нет экструзийных перемещений', description: 'В G-code отсутствуют команды с подачей материала.' })
  }
  if (f.layerCount === 0) {
    issues.push({ code: 'no_layers', severity: 'error', title: 'Нет слоёв', description: 'Не удалось выделить ни одного слоя печати.' })
  }
  if (f.maxZ > printer.buildVolume.z + 0.6) {
    issues.push({ code: 'height_exceeds_volume', severity: 'error', title: 'Высота больше рабочей области', description: `G-code поднимается до ${f.maxZ.toFixed(2)} мм при лимите ${printer.buildVolume.z} мм.` })
  }
  // Only the printed extrusion area is checked: Bambu parks and purges outside
  // the nominal bed, and those travel moves must not block the start.
  if (f.printMinX < -1 || f.printMinY < -1 || f.printMaxX > printer.buildVolume.x + 1 || f.printMaxY > printer.buildVolume.y + 1) {
    issues.push({ code: 'xy_outside_bed', severity: 'warning', title: 'Траектория выходит за стол', description: `Печать X ${f.printMinX.toFixed(1)}…${f.printMaxX.toFixed(1)} мм, Y ${f.printMinY.toFixed(1)}…${f.printMaxY.toFixed(1)} мм при столе ${printer.buildVolume.x}×${printer.buildVolume.y} мм.` })
  }
  const maxNozzle = f.nozzleTemps.length ? Math.max(...f.nozzleTemps) : null
  const maxBed = f.bedTemps.length ? Math.max(...f.bedTemps) : null
  if (maxNozzle !== null && (maxNozzle > material.nozzleMax + 5 || maxNozzle < material.nozzleMin - 10)) {
    issues.push({ code: 'nozzle_temperature', severity: 'error', title: 'Температура сопла вне диапазона материала', description: `В G-code ${maxNozzle} °C; для ${material.name} заявлено ${material.nozzleMin}–${material.nozzleMax} °C.` })
  }
  if (maxBed !== null && Math.abs(maxBed - material.bedTemp) > 12) {
    issues.push({ code: 'bed_temperature', severity: 'warning', title: 'Температура стола отличается', description: `В G-code ${maxBed} °C; профиль материала предполагает около ${material.bedTemp} °C.` })
  }
  if (f.maxFeedrateMmS > printer.maxSpeedMmS * 1.25) {
    issues.push({ code: 'feedrate', severity: 'warning', title: 'Скорость выше паспортной', description: `Максимальная подача в G-code ${f.maxFeedrateMmS.toFixed(0)} мм/с, паспортная — ${printer.maxSpeedMmS} мм/с.` })
  }
  if (f.hasRelativeExtrusion && !f.hasG92PerLayer) {
    issues.push({ code: 'missing_g92', severity: 'warning', title: 'Нет сброса E на слоях', description: 'Используется относительная экструзия, но не найдено G92 E0 на смене слоя.' })
  }
  if (stats?.layerCount && f.layerCount && Math.abs(stats.layerCount - f.layerCount) > Math.max(3, stats.layerCount * 0.05)) {
    issues.push({ code: 'layer_count_mismatch', severity: 'warning', title: 'Число слоёв расходится', description: `В G-code ${f.layerCount} слоёв, в статистике OrcaSlicer — ${stats.layerCount}.` })
  }
  if (f.endCommands.length === 0) {
    issues.push({ code: 'no_end_commands', severity: 'warning', title: 'Не найдены завершающие команды', description: 'В конце файла не видно отключения нагрева или парковки.' })
  }
  const printedLayers = f.layerTimes.map((time, index) => ({ index, z: f.layerZ[index] ?? 0, timeSeconds: time })).filter((layer) => layer.timeSeconds > 0)
  const minLayerTime = printedLayers.length ? Math.min(...printedLayers.map((layer) => layer.timeSeconds)) : 0
  const coldLimit = material.type === 'PETG' ? 10 : material.type === 'PLA' ? 6 : 8
  const hotLimit = 240
  const coldLayers = printedLayers.filter((layer) => layer.timeSeconds < coldLimit).length
  const hotLayers = printedLayers.filter((layer) => layer.timeSeconds > hotLimit).length
  const flowLimit = material.type === 'PETG' ? 12 : material.type === 'PLA' ? 18 : 10
  const supportShare = f.extrusionMoves > 0 ? f.supportMoves / f.extrusionMoves : 0
  const recommendations: string[] = []
  if (coldLayers > 0) {
    recommendations.push(`${coldLayers} слоёв печатаются быстрее ${coldLimit} с. Добавьте минимальное время слоя или замедлите мелкие слои — иначе перегрев и наплывы.`)
    issues.push({ code: 'short_layer_time', severity: 'warning', title: 'Слишком быстрые мелкие слои', description: `Минимальное время слоя ${minLayerTime.toFixed(1)} с при рекомендуемом минимуме ${coldLimit} с для ${material.name}.` })
  }
  if (f.maxFlowMm3S > flowLimit * 1.05) {
    recommendations.push(`Пиковый поток ${f.maxFlowMm3S.toFixed(1)} мм³/с выше безопасного для ${material.name} (${flowLimit} мм³/с). Ограничьте максимальный объёмный поток.`)
    issues.push({ code: 'flow_limit', severity: 'warning', title: 'Поток выше предела материала', description: `Пиковый поток ${f.maxFlowMm3S.toFixed(1)} мм³/с, безопасный предел ${flowLimit} мм³/с.` })
  }
  if (supportShare > 0.25) {
    recommendations.push(`Поддержки занимают ${Math.round(supportShare * 100)}% экструзий. Проверьте ориентацию и зоны поддержек — это лишний пластик и следы.`)
    issues.push({ code: 'support_share', severity: 'info', title: 'Много поддержек', description: `Поддержки — ${Math.round(supportShare * 100)}% всех экструзийных перемещений.` })
  }
  if (f.bridgeMoves > 0 && f.maxFlowMm3S > flowLimit) {
    recommendations.push('На мостах снизьте скорость и проверьте bridge flow — иначе будет провис.')
  }
  // PETG stringing ("волосы"): the slow preset did not fix anything — the
  // photo after it had no stringing at all. The native A1 speeds (12 mm³/s,
  // 500 mm/s travel) are allowed; only clearly extreme values warn.
  let stringingRisk = 0
  if (settings && /PETG/i.test(material.type)) {
    const flowSetting = settings.maxVolumetricSpeed ?? 12
    if (flowSetting > 12) {
      stringingRisk += 1
      issues.push({ code: 'petg_flow_high', severity: 'warning', title: 'Поток PETG завышен', description: `Ограничение потока ${flowSetting} мм³/с. Для PETG держите до 12 мм³/с — выше сопло тянет нить и появляются наплывы.` })
      recommendations.push(`Поток ${flowSetting} мм³/с для PETG завышен: снизьте до 12 мм³/с.`)
    }
    if ((settings.travelSpeed ?? 0) > 500) {
      stringingRisk += 1
      issues.push({ code: 'petg_travel_fast', severity: 'warning', title: 'Быстрые холостые ходы', description: `Travel ${settings.travelSpeed} мм/с. Для PETG до 500 мм/с — выше сопло рвёт нить в паутину.` })
      recommendations.push(`Travel ${settings.travelSpeed} мм/с для PETG снизьте до 500 мм/с.`)
    }
    if ((settings.retractionLength ?? 0.8) < 1) {
      stringingRisk += 1
      issues.push({ code: 'petg_retraction_short', severity: 'warning', title: 'Короткий ретракт', description: `Ретракт ${settings.retractionLength ?? 0.8} мм. Для PETG нужно 1,2–1,5 мм, иначе остаются нити.` })
      recommendations.push('Увеличьте ретракт для PETG до 1,2–1,5 мм.')
    }
    if ((settings.nozzleTemp ?? 240) > 240) {
      stringingRisk += 1
      issues.push({ code: 'petg_temp_high', severity: 'info', title: 'Температура выше 240 °C', description: `Сопло ${settings.nozzleTemp} °C. Для PETG 235 °C даёт меньше потёков и паутины.` })
    }
  }
  const smartLayers = printedLayers.map((layer) => ({
    ...layer,
    risk: layer.timeSeconds < coldLimit ? 'cold' as const : layer.timeSeconds > hotLimit ? 'hot' as const : 'ok' as const
  }))
  const score = Math.max(0, Math.min(100, Math.round(100
    - Math.min(40, coldLayers * 6)
    - Math.min(30, Math.max(0, f.maxFlowMm3S - flowLimit) * 5)
    - Math.min(20, Math.max(0, supportShare - 0.4) * 50)
    - Math.min(20, stringingRisk * 5))))
  const smart: GcodeSmartAnalysis = {
    score,
    minLayerTime: Number(minLayerTime.toFixed(1)),
    maxFlowMm3S: Number(f.maxFlowMm3S.toFixed(1)),
    bridgeMoves: f.bridgeMoves,
    supportMoves: f.supportMoves,
    coldLayers,
    hotLayers,
    layers: smartLayers,
    recommendations
  }
  if (settings && settings.supports !== 'off') {
    if ((settings.supportTopZDistance ?? 0.2) < 0.15) {
      issues.push({ code: 'support_gap_small', severity: 'warning', title: 'Поддержки прилипнут', description: `Верхний зазор ${settings.supportTopZDistance ?? 0.2} мм. Для PETG рабочий диапазон 0,15–0,3 мм; меньше 0,15 — прилипнут.` })
    }
    if ((settings.supportInterfaceSpacing ?? 0.2) < 0.2) {
      issues.push({ code: 'support_interface_dense', severity: 'info', title: 'Плотный интерфейс поддержек', description: `Шаг интерфейса ${settings.supportInterfaceSpacing} мм: поверхность глаже, но отрывать труднее.` })
    }
    if (settings.supportPlacement === 'everywhere') {
      issues.push({ code: 'support_from_part', severity: 'warning', title: 'Поддержки растут от детали', description: 'Режим «везде» оставляет следы на самой детали. Для PETG лучше «только от стола».' })
    }
    if ((settings.supportAngle ?? 40) < 45) {
      issues.push({ code: 'support_angle_low', severity: 'info', title: 'Слишком низкий угол поддержек', description: `Угол ${settings.supportAngle}° добавляет лишние поддержки под пологие нависания.` })
    }
  }
  const status: GcodeValidation['status'] = issues.some((i) => i.severity === 'error') ? 'invalid' : issues.some((i) => i.severity === 'warning') ? 'warning' : 'valid'
  return {
    status,
    checkedAt: new Date().toISOString(),
    issues,
    smart,
    facts: {
      gcode_lines: f.lineCount,
      moves: f.moveCount,
      extrusion_moves: f.extrusionMoves,
      layers: f.layerCount,
      max_z_mm: Number(f.maxZ.toFixed(2)),
      x_range_mm: `${f.printMinX.toFixed(1)}…${f.printMaxX.toFixed(1)}`,
      y_range_mm: `${f.printMinY.toFixed(1)}…${f.printMaxY.toFixed(1)}`,
      max_feedrate_mm_s: Number(f.maxFeedrateMmS.toFixed(1)),
      max_nozzle_temp_c: maxNozzle,
      max_bed_temp_c: maxBed,
      relative_extrusion: f.hasRelativeExtrusion,
      g92_per_layer: f.hasG92PerLayer
    }
  }
}

/**
 * After the extruder renumbering Orca starts the print with the lowest used
 * filament (the purple lettering) instead of the body. Rewrite the start-gcode
 * filament selection (M620 S<n>A / T<n> / M621 S<n>A before the first layer)
 * to the desired extruder index.
 */
function rewriteInitialExtruderText(text: string, targetIndex: number): { text: string; changed: boolean } {
  const lines = text.split('\n')
  const firstLayer = lines.findIndex((line) => line.startsWith('; Z_HEIGHT'))
  if (firstLayer < 0) return { text, changed: false }
  let changed = false
  for (let i = 0; i < firstLayer; i += 1) {
    const line = lines[i]
    const m620 = line.match(/^(M620 S)(\d+)(A.*)$/)
    const m621 = line.match(/^(M621 S)(\d+)(A.*)$/)
    const tool = line.match(/^T(\d+)\s*$/)
    if (m620 && Number(m620[2]) !== targetIndex) {
      lines[i] = `${m620[1]}${targetIndex}${m620[3]}`
      changed = true
    } else if (m621 && Number(m621[2]) !== targetIndex) {
      lines[i] = `${m621[1]}${targetIndex}${m621[3]}`
      changed = true
    } else if (tool && Number(tool[1]) !== targetIndex) {
      lines[i] = `T${targetIndex}`
      changed = true
    }
  }
  if (!changed) return { text, changed: false }
  return { text: lines.join('\n'), changed: true }
}

export async function rewriteGcodeInitialExtruder(path: string, targetIndex: number): Promise<boolean> {
  const text = await readFile(path, 'utf8')
  const result = rewriteInitialExtruderText(text, targetIndex)
  if (!result.changed) return false
  await writeFile(path, result.text)
  return true
}

/**
 * The multicolour job is uploaded as the sliced 3MF (not the bare .gcode), so
 * the same start-extruder rewrite must also be applied to the G-code embedded
 * in the 3MF, together with its md5 sidecar.
 */
export async function rewriteThreeMFGcodeInitialExtruder(threeMfPath: string, targetIndex: number): Promise<boolean> {
  const buffer = await readFile(threeMfPath)
  const entries = unzipSync(new Uint8Array(buffer))
  const gcodeName = Object.keys(entries).find((name) => name.toLowerCase().endsWith('.gcode'))
  if (!gcodeName) return false
  const result = rewriteInitialExtruderText(new TextDecoder().decode(entries[gcodeName]), targetIndex)
  if (!result.changed) return false
  const bytes = new TextEncoder().encode(result.text)
  entries[gcodeName] = bytes
  const md5Name = Object.keys(entries).find((name) => name.toLowerCase().endsWith('.gcode.md5'))
  if (md5Name) {
    const md5 = createHash('md5').update(Buffer.from(bytes)).digest('hex').toUpperCase()
    entries[md5Name] = new TextEncoder().encode(md5)
  }
  await writeFile(threeMfPath, Buffer.from(zipSync(entries, { level: 6 })))
  return true
}

// Keys that OrcaSlicer writes per filament in the G-code CONFIG_BLOCK (arrays
// with one entry per filament). For a single-colour slice they hold one value;
// to address filament index N we replicate them to N+1 entries.
const PER_FILAMENT_CONFIG_KEYS = new Set([
  'activate_air_filtration', 'activate_chamber_temp_control', 'additional_cooling_fan_speed', 'additional_fan_full_speed_layer',
  'bridge_acceleration', 'chamber_temperature', 'close_additional_fan_first_x_layers', 'close_fan_the_first_x_layers',
  'complete_print_exhaust_fan_speed', 'cool_plate_temp', 'cool_plate_temp_initial_layer', 'default_jerk', 'default_junction_deviation',
  'dont_slow_down_outer_wall', 'during_print_exhaust_fan_speed', 'enable_overhang_bridge_fan', 'enable_pressure_advance',
  'eng_plate_temp', 'eng_plate_temp_initial_layer', 'fan_cooling_layer_time', 'fan_max_speed', 'fan_min_speed',
  'filament_adaptive_volumetric_speed', 'filament_adhesiveness_category', 'filament_change_length', 'filament_change_length_nc',
  'filament_cooling_before_tower', 'filament_cost', 'filament_density', 'filament_dev_chamber_drying_bed_temperature',
  'filament_dev_chamber_drying_time', 'filament_dev_drying_cooling_temperature', 'filament_diameter', 'filament_flow_ratio',
  'filament_flush_temp', 'filament_flush_volumetric_speed', 'filament_is_mixed', 'filament_is_support',
  'filament_long_retractions_when_cut', 'filament_map', 'filament_map_2', 'filament_max_volumetric_speed',
  'filament_minimal_purge_on_wipe_tower', 'filament_mixed_gradient', 'filament_mixed_gradient_per_part', 'filament_nozzle_map',
  'filament_pre_cooling_temperature', 'filament_pre_cooling_temperature_nc', 'filament_preheat_temperature_delta',
  'filament_prime_volume', 'filament_prime_volume_nc', 'filament_printable', 'filament_ramming_travel_time',
  'filament_ramming_travel_time_nc', 'filament_ramming_volumetric_speed', 'filament_ramming_volumetric_speed_nc',
  'filament_retract_length_nc', 'filament_retraction_distances_when_cut', 'filament_retraction_length', 'filament_self_index',
  'filament_shrink', 'filament_soluble', 'filament_tower_interface_pre_extrusion_dist', 'filament_tower_interface_pre_extrusion_length',
  'filament_tower_interface_print_temp', 'filament_tower_interface_purge_volume', 'filament_tower_ironing_area',
  'filament_volume_map', 'filament_wipe', 'filament_wipe_distance', 'filament_z_hop_types', 'first_x_layer_fan_speed',
  'full_fan_speed_layer', 'hot_plate_temp', 'hot_plate_temp_initial_layer', 'hotend_cooling_rate', 'hotend_heating_rate',
  'infill_jerk', 'initial_layer_jerk', 'initial_layer_travel_acceleration', 'initial_layer_travel_jerk', 'initial_layer_travel_speed',
  'inner_wall_jerk', 'internal_bridge_speed', 'internal_solid_infill_acceleration', 'ironing_fan_speed', 'long_retractions_when_cut',
  'long_retractions_when_ec', 'nozzle_flush_dataset', 'nozzle_temperature', 'nozzle_temperature_initial_layer',
  'nozzle_temperature_range_high', 'nozzle_temperature_range_low', 'outer_wall_jerk', 'overhang_fan_speed',
  'overhang_fan_threshold', 'pressure_advance', 'reduce_fan_stop_start_freq', 'required_nozzle_HRC', 'retraction_distances_when_cut',
  'retraction_distances_when_ec', 'retraction_length', 'retraction_speed', 'slow_down_for_layer_cooling', 'slow_down_layer_time',
  'slowdown_for_curled_perimeters', 'small_support_perimeter_speed', 'small_support_perimeter_threshold',
  'supertack_plate_temp', 'supertack_plate_temp_initial_layer', 'temperature_vitrification', 'textured_cool_plate_temp',
  'textured_cool_plate_temp_initial_layer', 'textured_plate_temp', 'textured_plate_temp_initial_layer',
  'top_solid_infill_flow_ratio', 'top_surface_jerk', 'travel_acceleration', 'travel_jerk', 'z_hop'
])

const SEMICOLON_FILAMENT_KEYS = new Set([
  'default_filament_colour', 'extruder_colour', 'filament_colour', 'filament_extruder_variant', 'filament_ids',
  'filament_mixed_components', 'filament_mixed_gradient_curve', 'filament_mixed_gradient_range', 'filament_mixed_sublayer_ratios',
  'filament_multi_colour', 'filament_settings_id', 'filament_type', 'filament_vendor', 'volumetric_speed_coefficients'
])
for (const key of SEMICOLON_FILAMENT_KEYS) PER_FILAMENT_CONFIG_KEYS.add(key)

/**
 * Single-colour slices reference filament index 0 (T0 / M620 S0A) regardless of
 * the AMS slot the user picked. Rewrite those references to the chosen slot
 * index and replicate the per-filament CONFIG_BLOCK arrays to that index.
 */
function rewriteSingleFilamentText(text: string, targetIndex: number): { text: string; changed: boolean } {
  const lines = text.split('\n')
  let inConfig = false
  let changed = false
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (line.includes('CONFIG_BLOCK_START')) { inConfig = true; continue }
    if (line.includes('CONFIG_BLOCK_END')) { inConfig = false; continue }
    if (inConfig) {
      const m = /^; ([A-Za-z0-9_]+) = (.*)$/.exec(line)
      if (m && PER_FILAMENT_CONFIG_KEYS.has(m[1]) && m[2].length > 0 && !m[2].includes(',') && !m[2].includes(';')) {
        const sep = SEMICOLON_FILAMENT_KEYS.has(m[1]) ? ';' : ','
        lines[i] = `; ${m[1]} = ${Array.from({ length: targetIndex + 1 }, () => m[2]).join(sep)}`
        changed = true
      }
      continue
    }
    if (line.startsWith('; filament: ')) {
      const next = `; filament: ${targetIndex + 1}`
      if (line !== next) { lines[i] = next; changed = true }
      continue
    }
    const tool = /^(\s*)T(\d+)\s*$/.exec(line)
    if (tool) {
      if (Number(tool[2]) !== targetIndex) { lines[i] = `${tool[1]}T${targetIndex}`; changed = true }
      continue
    }
    const m620 = /^(M620 S)(\d+)(A.*)$/.exec(line)
    if (m620 && Number(m620[2]) !== targetIndex) { lines[i] = `${m620[1]}${targetIndex}${m620[3]}`; changed = true; continue }
    const m621 = /^(M621 S)(\d+)(A.*)$/.exec(line)
    if (m621 && Number(m621[2]) !== targetIndex) { lines[i] = `${m621[1]}${targetIndex}${m621[3]}`; changed = true }
  }
  if (!changed) return { text, changed: false }
  return { text: lines.join('\n'), changed: true }
}

export async function rewriteGcodeSingleFilamentIndex(path: string, targetIndex: number): Promise<boolean> {
  const text = await readFile(path, 'utf8')
  const result = rewriteSingleFilamentText(text, targetIndex)
  if (!result.changed) return false
  await writeFile(path, result.text)
  return true
}

export async function rewriteThreeMFGcodeSingleFilamentIndex(threeMfPath: string, targetIndex: number): Promise<boolean> {
  const buffer = await readFile(threeMfPath)
  const entries = unzipSync(new Uint8Array(buffer))
  const gcodeName = Object.keys(entries).find((name) => name.toLowerCase().endsWith('.gcode'))
  if (!gcodeName) return false
  const result = rewriteSingleFilamentText(new TextDecoder().decode(entries[gcodeName]), targetIndex)
  if (!result.changed) return false
  const bytes = new TextEncoder().encode(result.text)
  entries[gcodeName] = bytes
  const md5Name = Object.keys(entries).find((name) => name.toLowerCase().endsWith('.gcode.md5'))
  if (md5Name) entries[md5Name] = new TextEncoder().encode(createHash('md5').update(Buffer.from(bytes)).digest('hex').toUpperCase())
  await writeFile(threeMfPath, Buffer.from(zipSync(entries, { level: 6 })))
  return true
}
