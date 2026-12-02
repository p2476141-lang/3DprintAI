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
