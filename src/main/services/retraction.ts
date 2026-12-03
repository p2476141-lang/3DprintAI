import { readFile, writeFile } from 'node:fs/promises'

export interface RetractionBand {
  length: number
  z: number
}

export async function applyRetractionBands(
  inputPath: string,
  outputPath: string,
  start: number,
  step: number,
  bandHeight: number,
  bandCount: number
): Promise<RetractionBand[]> {
  const lines = (await readFile(inputPath, 'utf8')).split(/\r?\n/)
  const out: string[] = []
  let z = 0
  let lastRetract: number | null = null
  const bands: RetractionBand[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    const zMatch = /^G[01]\b.*\bZ(-?(?:\d+(?:\.\d*)?|\.\d+))/i.exec(trimmed)
    if (zMatch) z = Number(zMatch[1])
    if (!/^G1\b/i.test(trimmed)) { out.push(line); continue }
    const eMatch = /\bE(-?(?:\d+(?:\.\d*)?|\.\d+))/i.exec(trimmed)
    if (!eMatch) { out.push(line); continue }
    const hasXY = /\b[XY]-?\d/i.test(trimmed)
    const value = Number(eMatch[1])
    if (hasXY) { out.push(line); lastRetract = null; continue }
    if (z < 0.2) { out.push(line); continue }
    const band = Math.max(0, Math.min(bandCount - 1, Math.floor(z / bandHeight)))
    const target = start + band * step
    if (value < 0) {
      lastRetract = target
      const replacement = `E${(-target).toFixed(3)}`
      out.push(line.replace(eMatch[0], replacement))
      if (!bands.some((item) => item.z === band)) bands.push({ length: target, z: band })
    } else if (lastRetract !== null && value > 0) {
      out.push(line.replace(eMatch[0], `E${lastRetract.toFixed(3)}`))
      lastRetract = null
    } else {
      out.push(line)
    }
  }
  await writeFile(outputPath, out.join('\n'), 'utf8')
  return bands
}
