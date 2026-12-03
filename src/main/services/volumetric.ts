import { readFile, writeFile } from 'node:fs/promises'

export interface VolumetricBand {
  value: number
  z: number
}

export async function applyVolumetricBands(
  inputPath: string,
  outputPath: string,
  start: number,
  step: number,
  bandHeight: number,
  bandCount: number,
  mm3PerMm: number
): Promise<VolumetricBand[]> {
  const lines = (await readFile(inputPath, 'utf8')).split(/\r?\n/)
  const out: string[] = []
  const bands: VolumetricBand[] = []
  let z = 0
  for (const line of lines) {
    const trimmed = line.trim()
    const zMatch = /^G[01]\b.*\bZ(-?(?:\d+(?:\.\d*)?|\.\d+))/i.exec(trimmed)
    if (zMatch) z = Number(zMatch[1])
    if (!/^G1\b/i.test(trimmed) || z < 0.2) { out.push(line); continue }
    const hasXY = /\b[XY]-?\d/i.test(trimmed)
    const hasE = /\bE-?(?:\d+(?:\.\d*)?|\.\d+)/i.test(trimmed)
    if (!hasXY || !hasE) { out.push(line); continue }
    const band = Math.max(0, Math.min(bandCount - 1, Math.floor(z / bandHeight)))
    const value = start + band * step
    const feed = Math.max(60, Math.round((value / mm3PerMm) * 60))
    if (!bands.some((item) => item.z === band)) bands.push({ value, z: band })
    out.push(/\bF\d+(?:\.\d+)?/i.test(line) ? line.replace(/\bF\d+(?:\.\d+)?/i, `F${feed}`) : `${line} F${feed}`)
  }
  await writeFile(outputPath, out.join('\n'), 'utf8')
  return bands
}
