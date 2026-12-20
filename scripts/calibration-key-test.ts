import { strict as assert } from 'node:assert'
import { calibrationKey } from '../src/main/services/devices'

// Calibration results are remembered per material + nozzle: another spool of the
// same material reuses them, another material or nozzle is a separate record.
assert.equal(calibrationKey('bbl-bambu-petg-basic', 0.4), 'bbl-bambu-petg-basic@0.40')
assert.equal(calibrationKey('bbl-bambu-petg-basic', 0.6), 'bbl-bambu-petg-basic@0.60')
assert.notEqual(calibrationKey('m', 0.4), calibrationKey('m', 0.6), 'nozzle must be part of the key')
assert.notEqual(calibrationKey('a', 0.4), calibrationKey('b', 0.4), 'material must be part of the key')
console.log('calibration-key=ok')
