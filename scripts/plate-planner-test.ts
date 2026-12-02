import { strict as assert } from 'node:assert'
import { buildPlate3MF, packPlates, type PlateItem } from '../src/main/services/platePlanner'
import { parse3MFObjects } from '../src/main/services/threeMF'

function cube(size = 10): Float32Array {
  const h = size
  const faces = [
    [0, 0, 0, h, 0, 0, h, h, 0], [0, 0, 0, h, h, 0, 0, h, 0],
    [0, 0, h, h, h, h, h, 0, h], [0, 0, h, 0, h, h, h, h, h],
    [0, 0, 0, 0, h, h, 0, h, 0], [0, 0, 0, 0, 0, h, 0, h, h],
    [h, 0, 0, h, h, 0, h, h, h], [h, 0, 0, h, h, h, h, 0, h],
    [0, 0, 0, h, 0, h, h, 0, 0], [0, 0, 0, 0, 0, h, h, 0, h],
    [0, h, 0, h, h, h, h, h, 0], [0, h, 0, 0, h, h, h, h, h]
  ]
  return new Float32Array(faces.flat())
}

const items: PlateItem[] = [
  { id: 'a', name: 'A', width: 100, depth: 100, height: 20 },
  { id: 'b', name: 'B', width: 100, depth: 100, height: 20 },
  { id: 'c', name: 'C', width: 100, depth: 100, height: 20 }
]
const onePlate = packPlates(items, { bedWidth: 256, bedDepth: 256 })
assert.equal(onePlate.plates.length, 1, 'three 100 mm parts must fit one 256 mm plate')
assert.equal(onePlate.plates[0].placements.length, 3)
for (const placement of onePlate.plates[0].placements) {
  assert(placement.x >= 0 && placement.y >= 0, 'placement must stay on the plate')
  assert(placement.x + placement.width <= 256.001 && placement.y + placement.depth <= 256.001, 'placement must stay inside the plate')
}

const twoPlates = packPlates([
  { id: 'big1', name: 'Big 1', width: 200, depth: 200, height: 20 },
  { id: 'big2', name: 'Big 2', width: 200, depth: 200, height: 20 }
], { bedWidth: 256, bedDepth: 256 })
assert.equal(twoPlates.plates.length, 2, 'two 200 mm parts must use two plates')

function overlaps(a: { x: number; y: number; width: number; depth: number }, b: { x: number; y: number; width: number; depth: number }): boolean {
  return a.x < b.x + b.width - 0.001 && a.x + a.width > b.x + 0.001 && a.y < b.y + b.depth - 0.001 && a.y + a.depth > b.y + 0.001
}
for (const plate of onePlate.plates) {
  for (let i = 0; i < plate.placements.length; i++) {
    for (let j = i + 1; j < plate.placements.length; j++) {
      assert(!overlaps(plate.placements[i], plate.placements[j]), `parts ${i} and ${j} overlap on plate ${plate.index}`)
    }
  }
}

const real = packPlates([
  { id: 'a', name: 'A', width: 122.494, depth: 108.796, height: 129.788 },
  { id: 'b', name: 'B', width: 122.494, depth: 108.796, height: 129.788 },
  { id: 'c', name: 'C', width: 122.494, depth: 108.796, height: 129.788 },
  { id: 'd', name: 'D', width: 30, depth: 55, height: 15.1 }
], { bedWidth: 256, bedDepth: 256 })
for (const plate of real.plates) {
  for (let i = 0; i < plate.placements.length; i++) {
    for (let j = i + 1; j < plate.placements.length; j++) {
      assert(!overlaps(plate.placements[i], plate.placements[j]), `real parts ${i} and ${j} overlap`)
    }
  }
}
assert.equal(real.plates.length, 1, 'three big parts and one small must fit one 256 mm plate')

const oversized = packPlates([{ id: 'huge', name: 'Huge', width: 500, depth: 500, height: 20 }], { bedWidth: 256, bedDepth: 256 })
assert.equal(oversized.plates.length, 0, 'oversized part must not be packed')
assert.equal(oversized.skipped.length, 1, 'oversized part must be reported')

const rotated = packPlates([{ id: 'rot', name: 'Rotated', width: 150, depth: 80, height: 20 }], { bedWidth: 100, bedDepth: 256 })
assert.equal(rotated.plates.length, 1)
assert.equal(rotated.plates[0].placements[0].rotation, 90, 'part must rotate to fit a narrow bed')
const rotatedBuffer = buildPlate3MF([{ id: 'rot', name: 'Rotated', positions: cube(10) }], rotated.plates[0])
const rotatedParsed = parse3MFObjects(rotatedBuffer)
assert.equal(rotatedParsed.length, 1)
let rx = 0
let ry = 0
for (let i = 0; i < rotatedParsed[0].positions.length; i += 3) {
  rx = Math.max(rx, rotatedParsed[0].positions[i])
  ry = Math.max(ry, rotatedParsed[0].positions[i + 1])
}
assert(rx <= 100.001 && ry <= 256.001, 'rotated object must stay on the bed')

// Exact placement check for a 90° rotation: width and depth must swap and
// the rotated bounding box must start exactly at the placement corner.
function boxPositions(width: number, depth: number, height: number): Float32Array {
  const x = width
  const y = depth
  const z = height
  return new Float32Array([
    0, 0, 0, x, 0, 0, x, y, 0, 0, 0, 0, x, y, 0, 0, y, 0,
    0, 0, z, x, y, z, x, 0, z, 0, 0, z, 0, y, z, x, y, z,
    0, 0, 0, 0, y, z, 0, y, 0, 0, 0, 0, 0, 0, z, 0, y, z,
    x, 0, 0, x, y, 0, x, y, z, x, 0, 0, x, y, z, x, 0, z,
    0, 0, 0, x, 0, z, x, 0, 0, 0, 0, 0, 0, 0, z, x, 0, z,
    0, y, 0, x, y, z, x, y, 0, 0, y, 0, 0, y, z, x, y, z
  ])
}
const narrow = packPlates([{ id: 'n', name: 'N', width: 220, depth: 100, height: 10 }], { bedWidth: 200, bedDepth: 260 })
assert.equal(narrow.plates.length, 1)
assert.equal(narrow.plates[0].placements[0].rotation, 90)
const narrowBuffer = buildPlate3MF([{ id: 'n', name: 'N', positions: boxPositions(220, 100, 10) }], narrow.plates[0])
const narrowParsed = parse3MFObjects(narrowBuffer)[0].positions
let minX = Infinity
let minY = Infinity
let maxX = -Infinity
let maxY = -Infinity
for (let i = 0; i < narrowParsed.length; i += 3) {
  minX = Math.min(minX, narrowParsed[i])
  maxX = Math.max(maxX, narrowParsed[i])
  minY = Math.min(minY, narrowParsed[i + 1])
  maxY = Math.max(maxY, narrowParsed[i + 1])
}
const expected = narrow.plates[0].placements[0]
assert(Math.abs(minX - expected.x) < 0.05 && Math.abs(minY - expected.y) < 0.05, `rotated bbox must start at ${expected.x},${expected.y}; got ${minX},${minY}`)
assert(Math.abs((maxX - minX) - expected.width) < 0.05, 'rotated width must match placement width')
assert(Math.abs((maxY - minY) - expected.depth) < 0.05, 'rotated depth must match placement depth')


const plate = onePlate.plates[0]
const buffer = buildPlate3MF([
  { id: 'a', name: 'A', positions: cube() },
  { id: 'b', name: 'B', positions: cube() },
  { id: 'c', name: 'C', positions: cube() }
], plate)
const parsed = parse3MFObjects(buffer)
assert.equal(parsed.length, 3, '3MF must contain all three objects')
assert(parsed.every((object) => object.positions.length > 0), '3MF objects must have geometry')
console.log('plate-planner=ok')
