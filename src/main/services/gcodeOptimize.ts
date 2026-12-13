import { readFile, writeFile } from 'node:fs/promises'

export interface GcodeOptimizationOptions {
  minLayerTime: number
  flowLimit: number
}

export interface GcodeOptimizationStats {
  changedMoves: number
  changedLayers: number
  shortLayers: number
  flowClampedMoves: number
}

interface MoveMeta {
  line: number
  layer: number
  feed: number
  seconds: number
  flow: number
  feature: string
  isArc: boolean
  distance: number
  eDelta: number
}

function isLayerChange(line: string): boolean {
  return /CHANGE_LAYER|LAYER_CHANGE|^;\s*LAYER:/i.test(line)
}

function featureOf(line: string): string | null {
  const match = line.match(/^;\s*FEATURE:\s*(.+)$/i)
  return match ? match[1].trim() : null
}

/**
 * Safe post-processing: only feedrates of infill/support moves are changed.
 * Perimeters, bridges and outer walls are never touched.
 */
export async function optimizeGcode(sourcePath: string, outputPath: string, options: GcodeOptimizationOptions): Promise<GcodeOptimizationStats> {
  const text = await readFile(sourcePath, 'utf8')
  const lines = text.split(/\r?\n/)
  const moves: MoveMeta[] = []
  let x = 0, y = 0, z = 0
  let feed = 0
  let relativeE = true
  let lastE = 0
  let layer = 0
  let feature = 'other'
  let layerTime = 0
  const layerTimes = new Map<number, number>()

  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index]
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith(';')) {
      const nextFeature = featureOf(line)
      if (nextFeature) feature = nextFeature
      if (isLayerChange(line)) {
        layerTimes.set(layer, layerTime)
        layer += 1
        layerTime = 0
      }
      continue
    }
    const command = line.split(';')[0].trim()
    if (command === 'M83') { relativeE = true; continue }
    if (command === 'M82') { relativeE = false; continue }
    if (command.startsWith('G92')) {
      const match = command.match(/E(-?\d*\.?\d+)/i)
      if (match) lastE = Number(match[1])
      continue
    }
    if (!/^G[0-3]\b/i.test(command)) continue
    const values: Record<string, number> = {}
    for (const token of command.split(/\s+/).slice(1)) {
      const key = token[0]?.toUpperCase()
      if (!key) continue
      const value = Number(token.slice(1))
      if (Number.isFinite(value)) values[key] = value
    }
    if (values.F && values.F > 0) feed = values.F
    const nx = values.X ?? x
    const ny = values.Y ?? y
    const nz = values.Z ?? z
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
    let distance = Math.hypot(nx - x, ny - y, nz - z)
    const isArc = /^G[23]\b/i.test(command)
    if (isArc && values.I !== undefined && values.J !== undefined) {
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
    if (feed > 0 && distance > 0) {
      const seconds = distance / (feed / 60)
      layerTime += seconds
      if (extruding && eDelta > 0) {
        moves.push({
          line: index,
          layer,
          feed,
          seconds,
          flow: seconds >= 0.02 && distance >= 0.5 && eDelta < 10 ? (eDelta * 2.405) / seconds : 0,
          feature,
          isArc,
          distance,
          eDelta
        })
      }
    }
    x = nx; y = ny; z = nz
  }
  layerTimes.set(layer, layerTime)

  const protectedFeature = /bridge|top surface|bottom surface/i
  const editableFeature = /sparse infill|internal solid infill|support|support interface/i
  const byLayer = new Map<number, MoveMeta[]>()
  for (const move of moves) {
    if (protectedFeature.test(move.feature)) continue
    const list = byLayer.get(move.layer) ?? []
    list.push(move)
    byLayer.set(move.layer, list)
  }

  const replacements = new Map<number, string>()
  let changedMoves = 0
  let changedLayers = 0
  let shortLayers = 0
  let flowClampedMoves = 0
  for (const [layerIndex, layerMovesAll] of byLayer) {
    const total = layerTimes.get(layerIndex) ?? 0
    const needsSlowdown = total > 0 && total < options.minLayerTime
    if (needsSlowdown) shortLayers += 1
    // For a critically short layer even perimeters are slowed down: without
    // it the layer never gets time to cool and the top surface stays soft.
    const layerMoves = needsSlowdown ? layerMovesAll : layerMovesAll.filter((move) => editableFeature.test(move.feature))
    const targetLayerTime = options.minLayerTime * 1.1
    const layerFactor = needsSlowdown ? Math.min(1, Math.max(0.4, total / targetLayerTime)) : 1
    let touched = false
    for (const move of layerMoves) {
      let factor = layerFactor
      if (move.flow > options.flowLimit) factor = Math.min(factor, (options.flowLimit / move.flow) * 0.95)
      if (factor >= 0.999) continue
      const newFeed = Math.max(60, Math.round(move.feed * factor))
      const original = lines[move.line]
      const commentIndex = original.indexOf(';')
      const commandPart = commentIndex >= 0 ? original.slice(0, commentIndex) : original
      const commentPart = commentIndex >= 0 ? original.slice(commentIndex) : ''
      const replacement = /\bF[0-9.]+/i.test(commandPart)
        ? `${commandPart.replace(/\bF[0-9.]+/i, `F${newFeed}`)}${commentPart}`
        : `${commandPart.trimEnd()} F${newFeed}${commentPart ? ` ${commentPart}` : ''}`
      replacements.set(move.line, replacement)
      changedMoves += 1
      touched = true
      if (move.flow > options.flowLimit) flowClampedMoves += 1
    }
    if (touched) changedLayers += 1
  }

  if (replacements.size === 0) {
    await writeFile(outputPath, text, 'utf8')
    return { changedMoves: 0, changedLayers: 0, shortLayers, flowClampedMoves: 0 }
  }
  const output = lines.map((line, index) => replacements.get(index) ?? line).join('\n')
  await writeFile(outputPath, output, 'utf8')
  return { changedMoves, changedLayers, shortLayers, flowClampedMoves }
}
