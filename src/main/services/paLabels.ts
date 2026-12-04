import { readFile, writeFile } from 'node:fs/promises'

interface PaLabel {
  value: number
  x: number
  y: number
}

const DIGITS: Record<string, string> = {
  '0': 'ABCDEF', '1': 'BC', '2': 'ABGED', '3': 'ABGCD', '4': 'FGBC',
  '5': 'AFGCD', '6': 'AFGECD', '7': 'ABC', '8': 'ABCDEFG', '9': 'ABCDFG'
}

function rotatedText(text: string, centerX: number, centerY: number): string[] {
  const width = 2.2
  const height = 3.6
  const gap = 1.2
  const total = text.length * (width + gap) - gap
  const out: string[] = []
  const point = (lx: number, ly: number): [number, number] => [centerX + (ly - height / 2), centerY + (lx - total / 2)]
  const line = (ax: number, ay: number, bx: number, by: number): void => {
    const [gx1, gy1] = point(ax, ay)
    const [gx2, gy2] = point(bx, by)
    out.push(`G1 X${gx1.toFixed(3)} Y${gy1.toFixed(3)} F6000`)
    const length = Math.hypot(gx2 - gx1, gy2 - gy1)
    out.push(`G1 X${gx2.toFixed(3)} Y${gy2.toFixed(3)} E${(length * 0.04).toFixed(4)} F1800`)
  }
  for (let index = 0; index < text.length; index += 1) {
    const x = index * (width + gap)
    const segments = DIGITS[text[index]] ?? ''
    if (segments.includes('A')) line(x, height, x + width, height)
    if (segments.includes('B')) line(x + width, height / 2, x + width, height)
    if (segments.includes('C')) line(x + width, 0, x + width, height / 2)
    if (segments.includes('D')) line(x, 0, x + width, 0)
    if (segments.includes('E')) line(x, 0, x, height / 2)
    if (segments.includes('F')) line(x, height / 2, x, height)
    if (segments.includes('G')) line(x, height / 2, x + width, height / 2)
  }
  return out
}

export async function applyPressureAdvanceLabels(inputPath: string, outputPath: string): Promise<PaLabel[]> {
  const lines = (await readFile(inputPath, 'utf8')).split(/\r?\n/)
  const labels = new Map<number, PaLabel>()
  let pending: number | null = null
  let x = 0
  let y = 0
  for (const line of lines) {
    const trimmed = line.trim()
    const kMatch = /M900 K(\d+(?:\.\d+)?)/.exec(trimmed)
    if (kMatch) {
      const value = Number(kMatch[1])
      pending = value > 0 && value <= 0.2 ? value : null
      continue
    }
    if (pending === null || !/^(G1|G0)\b/i.test(trimmed)) continue
    const xMatch = /\bX(-?(?:\d+(?:\.\d*)?|\.\d+))/i.exec(trimmed)
    const yMatch = /\bY(-?(?:\d+(?:\.\d*)?|\.\d+))/i.exec(trimmed)
    if (xMatch) x = Number(xMatch[1])
    if (yMatch) y = Number(yMatch[1])
    if (xMatch && yMatch && /\bE-?(?:\d|\.\d)/i.test(trimmed)) {
      if (!labels.has(pending)) labels.set(pending, { value: pending, x, y })
      pending = null
    }
  }

  const gcode: string[] = ['M83', 'G90', 'G1 Z0.2 F600']
  for (const label of [...labels.values()].sort((left, right) => left.value - right.value)) {
    gcode.push('G1 E-.4 F1800')
    gcode.push(`G1 X${label.x.toFixed(3)} Y${(label.y - 8).toFixed(3)} F6000`)
    gcode.push('G1 E.4 F1800')
    gcode.push(...rotatedText(String(Math.round(label.value * 1000)), label.x, label.y - 8))
    gcode.push('G1 E-.4 F1800')
  }

  const layer2 = lines.findIndex((line) => /^; layer num\/total_layer_count: 2\//.test(line.trim()))
  let insertAt = layer2 >= 0 ? layer2 : lines.length
  for (let index = insertAt - 1; index >= 0; index -= 1) {
    if (lines[index].trim() === 'M625') { insertAt = index; break }
  }
  const out = lines.slice(0, insertAt).concat(gcode, lines.slice(insertAt))
  await writeFile(outputPath, out.join('\n'), 'utf8')
  return [...labels.values()].sort((left, right) => left.value - right.value)
}
