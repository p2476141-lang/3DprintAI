import { readFile, writeFile } from 'node:fs/promises'

export interface FlowBlockStat {
  name: string
  modifierPercent: number
  moves: number
  extrusionBefore: number
  extrusionAfter: number
}

export interface FlowScaleResult {
  blocks: FlowBlockStat[]
  absoluteExtrusion: boolean
  scaledMoves: number
}

function modifierForObject(name: string): number | null {
  const match = /flowrate_(m?)(\d+)/i.exec(name)
  if (!match) return null
  const value = Number(match[2])
  if (!Number.isFinite(value)) return null
  return (match[1] ? -1 : 1) * value
}

/**
 * Orca's Flow Ratio calibration project prints one object per modifier and
 * emits `; printing object flowrate_<modifier>` markers. Scale extrusion inside
 * each object so the printed test really differs block by block.
 */
export async function scaleFlowGcode(inputPath: string, outputPath: string): Promise<FlowScaleResult> {
  const text = await readFile(inputPath, 'utf8')
  const lines = text.split(/\r?\n/)
  const stats = new Map<string, FlowBlockStat>()
  let current: FlowBlockStat | null = null
  let factor = 1
  let absoluteExtrusion = false
  let scaledMoves = 0
  const out: string[] = []

  for (const line of lines) {
    const trimmed = line.trim()
    const start = /^; printing object (flowrate_\S+)/i.exec(trimmed)
    if (start) {
      const name = start[1]
      const modifier = modifierForObject(name)
      if (modifier === null) {
        current = null
        factor = 1
      } else {
        current = stats.get(name) ?? { name, modifierPercent: modifier, moves: 0, extrusionBefore: 0, extrusionAfter: 0 }
        stats.set(name, current)
        factor = 1 + modifier / 100
      }
      out.push(line)
      continue
    }
    if (/^; stop printing object/i.test(trimmed)) {
      current = null
      factor = 1
      out.push(line)
      continue
    }
    if (/^M82\b/i.test(trimmed)) absoluteExtrusion = true
    if (current && /^(G0|G1|G2|G3)\b/i.test(trimmed)) {
      const hasXY = /\b[XY]-?\d/i.test(trimmed)
      const eMatch = /\bE(-?(?:\d+(?:\.\d*)?|\.\d+))/i.exec(trimmed)
      if (hasXY && eMatch) {
        const before = Number(eMatch[1])
        const after = before * factor
        current.moves++
        current.extrusionBefore += Math.abs(before)
        current.extrusionAfter += Math.abs(after)
        if (factor !== 1) {
          scaledMoves++
          out.push(line.replace(eMatch[0], `E${after.toFixed(5)}`))
        } else {
          out.push(line)
        }
        continue
      }
    }
    out.push(line)
  }

  await writeFile(outputPath, out.join('\n'), 'utf8')
  return {
    blocks: [...stats.values()].sort((left, right) => left.modifierPercent - right.modifierPercent),
    absoluteExtrusion,
    scaledMoves
  }
}
