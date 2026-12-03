import { readFile, writeFile } from 'node:fs/promises'

export async function writeVolumetricTower(path: string, centerX: number, centerY: number, height = 40): Promise<void> {
  const bands = 8
  const bandHeight = height / bands
  const vertices: Array<[number, number, number]> = []
  const faces: Array<[number, number, number]> = []
  for (let band = 0; band < bands; band += 1) {
    const half = (20 + band * 2) / 2
    const x0 = centerX - half, x1 = centerX + half
    const y0 = centerY - half, y1 = centerY + half
    const z0 = band * bandHeight, z1 = (band + 1) * bandHeight
    const base = vertices.length
    vertices.push(
      [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
      [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]
    )
    const local: Array<[number, number, number]> = [
      [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7],
      [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5],
      [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]
    ]
    for (const [ia, ib, ic] of local) faces.push([base + ia, base + ib, base + ic])
  }
  const buffer = Buffer.alloc(84 + faces.length * 50)
  buffer.write('3dprintAI volumetric tower', 0, 'ascii')
  buffer.writeUInt32LE(faces.length, 80)
  let offset = 84
  for (const [ia, ib, ic] of faces) {
    const a = vertices[ia], b = vertices[ib], c = vertices[ic]
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2]
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2]
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    const length = Math.hypot(nx, ny, nz) || 1
    buffer.writeFloatLE(nx / length, offset); buffer.writeFloatLE(ny / length, offset + 4); buffer.writeFloatLE(nz / length, offset + 8)
    offset += 12
    for (const point of [a, b, c]) {
      buffer.writeFloatLE(point[0], offset); buffer.writeFloatLE(point[1], offset + 4); buffer.writeFloatLE(point[2], offset + 8)
      offset += 12
    }
    buffer.writeUInt16LE(0, offset)
    offset += 2
  }
  await writeFile(path, buffer)
}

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
