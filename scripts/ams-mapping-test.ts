import { strict as assert } from 'node:assert'
import { printJobFilePath, resolveAmsMapping } from '../src/main/services/jobs'
import type { PrinterDevice, SliceRecord } from '../src/shared/types'

// Two-colour slice made from a Bambu Studio 3MF. Its colours (#FEFEFE, #175223)
// do not exactly match the AMS telemetry (#FFFFFF, #000000) — so auto matching
// fails and the user must be able to assign the slots manually.
const device = {
  slots: [
    { index: 0, source: 'ams', status: 'loaded', materialId: 'petg', color: '#FFFFFF' },
    { index: 1, source: 'ams', status: 'loaded', materialId: 'petg', color: '#000000' },
    { index: 2, source: 'ams', status: 'empty', materialId: null, color: null },
    { index: 4, source: 'external', status: 'loaded', materialId: 'petg', color: '#FFFFFF' }
  ]
} as unknown as PrinterDevice

const slice = {
  materialId: 'petg',
  materialColors: ['#FEFEFE', '#175223']
} as unknown as SliceRecord

const auto = resolveAmsMapping(device, slice)
assert.equal(auto.mapping, null, 'exact colour auto-match must fail for #FEFEFE/#175223')
assert.deepEqual(auto.missing, ['#FEFEFE', '#175223'])

const manual = resolveAmsMapping(device, { ...slice, amsMappingOverride: [0, 1] })
assert.deepEqual(manual.mapping, [0, 1], 'manual colour→AMS slot mapping must be honoured')
assert.deepEqual(manual.missing, [])

const broken = resolveAmsMapping(device, { ...slice, amsMappingOverride: [0, 2] })
assert.equal(broken.mapping, null, 'an empty AMS slot must not be accepted')
assert.deepEqual(broken.missing, ['#175223'])

const external = resolveAmsMapping(device, { ...slice, amsMappingOverride: [0, 4] })
assert.equal(external.mapping, null, 'the external spool is not an AMS slot for multicolour mapping')

const single = { materialId: 'petg' } as unknown as SliceRecord
assert.deepEqual(resolveAmsMapping(device, single, '#FFFFFF').mapping, [0], 'single-colour auto-match must still work')

// The A1 rejects a bare multicolour .gcode with HMS 0500-4003 — multicolour
// slices must be uploaded as the sliced 3MF project, regardless of the option.
const colorSlice = { materialColors: ['#FFFFFF', '#000000'], settings: { printGcodeOnly: true }, gcodePath: 'g.gcode', threeMfPath: 'p.3mf' } as unknown as SliceRecord
assert.equal(printJobFilePath(colorSlice), 'p.3mf', 'multicolour must use the 3MF project even with printGcodeOnly')
const monoSlice = { materialColors: ['#FFFFFF'], settings: { printGcodeOnly: true }, gcodePath: 'g.gcode', threeMfPath: 'p.3mf' } as unknown as SliceRecord
assert.equal(printJobFilePath(monoSlice), 'g.gcode', 'single colour still honours printGcodeOnly')
const mono3mf = { ...monoSlice, settings: { printGcodeOnly: false } } as unknown as SliceRecord
assert.equal(printJobFilePath(mono3mf), 'p.3mf')
console.log('ams-mapping=ok')
