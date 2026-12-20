import { strict as assert } from 'node:assert'
import { amsSlotIndexFromLabel } from '../src/main/services/devices'

// Telemetry from the A1 names AMS slots "AMS 1 Tray N" (1-based).
// A broken regex used to put every AMS filament into slot 0: Tray 2 was
// displayed as the first slot and multi-colour mapping used the wrong index.
assert.equal(amsSlotIndexFromLabel('AMS 1 Tray 2'), 1, 'Tray 2 must map to slot index 1')
assert.equal(amsSlotIndexFromLabel('AMS 1 Tray 1'), 0, 'Tray 1 must map to slot index 0')
assert.equal(amsSlotIndexFromLabel('AMS 1 Tray 4'), 3, 'Tray 4 must map to slot index 3')
assert.equal(amsSlotIndexFromLabel('Tray 3'), 2, 'Tray N without AMS prefix must work too')
assert.equal(amsSlotIndexFromLabel('External spool'), null, 'External spool is not an AMS slot')
assert.equal(amsSlotIndexFromLabel(''), null, 'Empty label must not guess a slot')
console.log('ams-slot=ok')
