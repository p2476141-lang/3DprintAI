import { readFile, writeFile } from 'node:fs/promises'

const DIGITS: Record<string, string> = {
  '0': 'ABCDEF', '1': 'BC', '2': 'ABGED', '3': 'ABGCD', '4': 'FGBC',
  '5': 'AFGCD', '6': 'AFGECD', '7': 'ABC', '8': 'ABCDEFG', '9': 'ABCDFG'
}

function boxesForText(text: string, centerX: number, centerY: number, z0: number, z1: number): Array<[number, number, number, number, number, number]> {
  const width = 2.4
  const height = 4
  const gap = 1.4
  const thickness = 0.8
  const total = text.length * (width + gap) - gap
  const startX = centerX - total / 2
  const bottom = centerY - height / 2
  const boxes: Array<[number, number, number, number, number, number]> = []
  const h = (x: number, y: number): void => { boxes.push([x, x + width, y - thickness / 2, y + thickness / 2, z0, z1]) }
  const v = (x: number, y: number): void => { boxes.push([x - thickness / 2, x + thickness / 2, y, y + height / 2, z0, z1]) }
  for (let index = 0; index < text.length; index += 1) {
    const x = startX + index * (width + gap)
    const segments = DIGITS[text[index]] ?? ''
    if (segments.includes('A')) h(x, bottom + height)
    if (segments.includes('B')) v(x + width, bottom + height / 2)
    if (segments.includes('C')) v(x + width, bottom)
    if (segments.includes('D')) h(x, bottom)
    if (segments.includes('E')) v(x, bottom)
    if (segments.includes('F')) v(x, bottom + height / 2)
    if (segments.includes('G')) h(x, bottom + height / 2)
  }
  return boxes
}

export async function appendLegendToStl(path: string, labels: string[], spacing = 7, centerX = 128, y = 20): Promise<void> {
  const data = await readFile(path)
  const count = data.readUInt32LE(80)
  const vertices: Array<[number, number, number]> = []
  for (let triangle = 0; triangle < count; triangle += 1) {
    const offset = 84 + triangle * 50
    for (let vertex = 0; vertex < 3; vertex += 1) {
      const base = offset + 12 + vertex * 12
      vertices.push([data.readFloatLE(base), data.readFloatLE(base + 4), data.readFloatLE(base + 8)])
    }
  }
  const startX = centerX - ((labels.length - 1) * spacing) / 2
  for (let index = 0; index < labels.length; index += 1) {
    for (const [x0, x1, y0, y1, z0, z1] of boxesForText(labels[index], startX + index * spacing, y, 0, 0.8)) {
      const points: Array<[number, number, number]> = [
        [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
        [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]
      ]
      const faces = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]]
      for (const [a, b, c] of faces) vertices.push(points[a], points[b], points[c])
    }
  }
  const triangles = vertices.length / 3
  const buffer = Buffer.alloc(84 + triangles * 50)
  buffer.write('3dprintAI zone legend', 0, 'ascii')
  buffer.writeUInt32LE(triangles, 80)
  let offset = 84
  for (let triangle = 0; triangle < triangles; triangle += 1) {
    const a = vertices[triangle * 3], b = vertices[triangle * 3 + 1], c = vertices[triangle * 3 + 2]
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
