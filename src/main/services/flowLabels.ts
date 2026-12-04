import { readFile, writeFile } from 'node:fs/promises'

interface LabelPoint {
  name: string
  modifier: number
  x: number
  y: number
}

function modifierFromName(name: string): number | null {
  const match = /flowrate_(m?)(\d+)/i.exec(name)
  if (!match) return null
  return (match[1] ? -1 : 1) * Number(match[2])
}

function clusters(values: number[], gap: number): number[] {
  const sorted = [...new Set(values.map((value) => Math.round(value * 10) / 10))].sort((left, right) => left - right)
  const groups: number[][] = []
  for (const value of sorted) {
    const last = groups[groups.length - 1]
    if (!last || value - last[last.length - 1] > gap) groups.push([value])
    else last.push(value)
  }
  return groups.map((group) => group.reduce((sum, value) => sum + value, 0) / group.length)
}

const DIGITS: Record<string, string> = {
  '0': 'ABCDEF', '1': 'BC', '2': 'ABGED', '3': 'ABGCD', '4': 'FGBC',
  '5': 'AFGCD', '6': 'AFGECD', '7': 'ABC', '8': 'ABCDEFG', '9': 'ABCDFG'
}

function textLines(text: string, centerX: number, centerY: number): string[] {
  const width = 3.4
  const height = 5.5
  const gap = 1.6
  const total = text.length * (width + gap) - gap
  const x0 = centerX - total / 2
  const y0 = centerY - height / 2
  const out: string[] = []
  const line = (ax: number, ay: number, bx: number, by: number): void => {
    out.push(`G1 X${ax.toFixed(3)} Y${ay.toFixed(3)} F6000`)
    const length = Math.hypot(bx - ax, by - ay)
    out.push(`G1 X${bx.toFixed(3)} Y${by.toFixed(3)} E${(length * 0.06).toFixed(4)} F1800`)
  }
  for (let index = 0; index < text.length; index += 1) {
    const x = x0 + index * (width + gap)
    const character = text[index]
    if (character === '+') {
      line(x, y0 + height / 2, x + width, y0 + height / 2)
      line(x + width / 2, y0, x + width / 2, y0 + height)
    } else if (character === '-') {
      line(x, y0 + height / 2, x + width, y0 + height / 2)
    } else {
      const segments = DIGITS[character] ?? ''
      if (segments.includes('A')) line(x, y0 + height, x + width, y0 + height)
      if (segments.includes('B')) line(x + width, y0 + height / 2, x + width, y0 + height)
      if (segments.includes('C')) line(x + width, y0, x + width, y0 + height / 2)
      if (segments.includes('D')) line(x, y0, x + width, y0)
      if (segments.includes('E')) line(x, y0, x, y0 + height / 2)
      if (segments.includes('F')) line(x, y0 + height / 2, x, y0 + height)
      if (segments.includes('G')) line(x, y0 + height / 2, x + width, y0 + height / 2)
    }
  }
  return out
}

export async function applyFlowLabels(inputPath: string, outputPath: string): Promise<LabelPoint[]> {
  const lines = (await readFile(inputPath, 'utf8')).split(/\r?\n/)
  const points = new Map<string, Array<[number, number]>>()
  const first = new Map<string, [number, number]>()
  let active: string | null = null
  let z = 0
  let topZ = 0
  for (const line of lines) {
    const trimmed = line.trim()
    const start = /^; printing object (flowrate_\S+)/i.exec(trimmed)
    if (start) { active = start[1]; continue }
    if (/^; stop printing object/i.test(trimmed)) { active = null; continue }
    const zMatch = /^G[01]\b.*\bZ(-?(?:\d+(?:\.\d*)?|\.\d+))/i.exec(trimmed)
    if (zMatch) z = Number(zMatch[1])
    if (!active || !/^(G0|G1)\b/i.test(trimmed) || /; (brim|skirt|wipe)/i.test(trimmed)) continue
    const xMatch = /\bX(-?(?:\d+(?:\.\d*)?|\.\d+))/i.exec(trimmed)
    const yMatch = /\bY(-?(?:\d+(?:\.\d*)?|\.\d+))/i.exec(trimmed)
    if (!xMatch || !yMatch) continue
    const point: [number, number] = [Number(xMatch[1]), Number(yMatch[1])]
    const list = points.get(active) ?? []
    list.push(point)
    points.set(active, list)
    if (!first.has(active)) first.set(active, point)
    if (/\bE-?(?:\d|\.\d)/i.test(trimmed)) topZ = Math.max(topZ, z)
  }

  const all = [...points.values()].flat()
  const xs = clusters(all.map((point) => point[0]), 5)
  const ys = clusters(all.map((point) => point[1]), 5)
  const centers = xs.flatMap((x) => ys.map((y) => [x, y] as [number, number]))
  const labels: LabelPoint[] = []
  for (const [name, point] of first) {
    const modifier = modifierFromName(name)
    if (modifier === null) continue
    const center = centers.reduce((best, candidate) =>
      Math.hypot(candidate[0] - point[0], candidate[1] - point[1]) <
      Math.hypot(best[0] - point[0], best[1] - point[1]) ? candidate : best)
    labels.push({ name, modifier, x: center[0], y: center[1] })
  }

  const gcode: string[] = ['M83', 'G90', `G1 Z${(topZ + 0.2).toFixed(3)} F600`]
  for (const label of labels) {
    gcode.push('G1 E-.6 F1800')
    gcode.push(`G1 X${label.x.toFixed(3)} Y${label.y.toFixed(3)} F6000`)
    gcode.push('G1 E.6 F1800')
    const text = `${label.modifier > 0 ? '+' : ''}${label.modifier}`
    gcode.push(...textLines(text, label.x, label.y))
    gcode.push('G1 E-.6 F1800')
  }
  let insertAt = -1
  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index].trim()
    if (trimmed === 'M625' || trimmed.startsWith('M625 ')) insertAt = index
    else if (insertAt < 0 && (trimmed.startsWith('G392 S0 ;turn off nozzle clog detect') || trimmed.startsWith(';===== date:'))) insertAt = index
  }
  const out: string[] = []
  if (insertAt < 0) {
    out.push(...lines, ...gcode)
  } else {
    out.push(...lines.slice(0, insertAt), ...gcode, ...lines.slice(insertAt))
  }
  await writeFile(outputPath, out.join('\n'), 'utf8')
  return labels
}


