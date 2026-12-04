import { readFile, writeFile } from 'node:fs/promises'

const DIGITS: Record<string, string> = {
  '0': 'ABCDEF', '1': 'BC', '2': 'ABGED', '3': 'ABGCD', '4': 'FGBC',
  '5': 'AFGCD', '6': 'AFGECD', '7': 'ABC', '8': 'ABCDEFG', '9': 'ABCDFG'
}

function digitLines(text: string, centerX: number, centerY: number): string[] {
  const width = 2.4
  const height = 4
  const gap = 1.4
  const total = text.length * (width + gap) - gap
  const x0 = centerX - total / 2
  const y0 = centerY - height / 2
  const out: string[] = []
  const line = (ax: number, ay: number, bx: number, by: number): void => {
    out.push(`G1 X${ax.toFixed(3)} Y${ay.toFixed(3)} F6000`)
    out.push(`G1 X${bx.toFixed(3)} Y${by.toFixed(3)} E${(Math.hypot(bx - ax, by - ay) * 0.05).toFixed(4)} F1800`)
  }
  for (let index = 0; index < text.length; index += 1) {
    const x = x0 + index * (width + gap)
    const segments = DIGITS[text[index]] ?? ''
    if (segments.includes('A')) line(x, y0 + height, x + width, y0 + height)
    if (segments.includes('B')) line(x + width, y0 + height / 2, x + width, y0 + height)
    if (segments.includes('C')) line(x + width, y0, x + width, y0 + height / 2)
    if (segments.includes('D')) line(x, y0, x + width, y0)
    if (segments.includes('E')) line(x, y0, x, y0 + height / 2)
    if (segments.includes('F')) line(x, y0 + height / 2, x, y0 + height)
    if (segments.includes('G')) line(x, y0 + height / 2, x + width, y0 + height / 2)
  }
  return out
}

export async function applyZoneLegend(inputPath: string, outputPath: string, labels: string[], spacing = 7): Promise<void> {
  const lines = (await readFile(inputPath, 'utf8')).split(/\r?\n/)
  const startX = 128 - ((labels.length - 1) * spacing) / 2
  const y = 20
  const gcode: string[] = ['M83', 'G90', 'G1 Z0.2 F600']
  for (let index = 0; index < labels.length; index += 1) {
    gcode.push('G1 E-.6 F1800')
    gcode.push(`G1 X${(startX + index * spacing).toFixed(3)} Y${y} F6000`)
    gcode.push('G1 E.6 F1800')
    gcode.push(...digitLines(labels[index], startX + index * spacing, y))
    gcode.push('G1 E-.6 F1800')
  }
  const layer2 = lines.findIndex((line) => /^; layer num\/total_layer_count: 2\//.test(line.trim()))
  let insertAt = layer2 >= 0 ? layer2 : lines.length
  for (let index = insertAt - 1; index >= 0; index -= 1) {
    if (lines[index].trim() === 'M625') { insertAt = index; break }
  }
  const out = lines.slice(0, insertAt).concat(gcode, lines.slice(insertAt))
  await writeFile(outputPath, out.join('\n'), 'utf8')
}
