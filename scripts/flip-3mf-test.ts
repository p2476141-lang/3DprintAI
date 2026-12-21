import { strict as assert } from 'node:assert'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { applyAffineTo3MF } from '../src/main/services/threeMF'

// Minimal 3MF with one build item translated to (10, 20, 0).
const xml = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">',
  '<resources><object id="1" type="model"><mesh><vertices><vertex x="0" y="0" z="0"/></vertices>',
  '<triangles><triangle v1="0" v2="0" v3="0"/></triangles></mesh></object></resources>',
  '<build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 10 20 0" printable="1"/></build>',
  '</model>'
].join('')
const archive = zipSync({ '3D/3dmodel.model': strToU8(xml) })

// 180° flip around X through y=20, z=1: y' = 40 - y, z' = 2 - z.
const flipped = applyAffineTo3MF(Buffer.from(archive), [1, 0, 0, 0, -1, 0, 0, 0, -1, 0, 40, 2])
const text = strFromU8(unzipSync(new Uint8Array(flipped))['3D/3dmodel.model'])
const matrix = /transform="([^"]*)"/.exec(text)![1].split(/\s+/).map(Number)
assert.deepEqual(matrix, [1, 0, 0, 0, -1, 0, 0, 0, -1, 10, 20, 2], 'build matrix must be composed with the flip')
console.log('flip-3mf=ok')
