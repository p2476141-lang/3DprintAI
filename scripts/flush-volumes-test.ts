import { strict as assert } from 'node:assert'
import { join } from 'node:path'
import { ProfileRepository } from '../src/main/services/profiles'

// Custom flush volumes + multiplier from the G-code dialog must reach the
// Orca profile that is written for a multicolour slice.
async function main(): Promise<void> {
  const repo = new ProfileRepository(join(process.cwd(), 'resources'))
  const settings = {
    layerHeight: 0.16, infillPercent: 15, walls: 3, supports: 'tree', speedMmS: 60,
    brimWidth: 0, plateType: 'Textured PEI Plate',
    flushVolumesMatrix: [0, 300, 602, 0], flushMultiplier: 1.2
  }
  const out = await repo.buildCombinedSettings('bambu-a1', settings as never, { multiMaterial: true, vendorGcode: true })
  assert.deepEqual(out.data.flush_volumes_matrix, ['0', '300', '602', '0'], 'matrix must be written to Orca settings')
  assert.deepEqual(out.data.flush_multiplier, ['1.2'], 'multiplier must be written to Orca settings')

  const without = await repo.buildCombinedSettings('bambu-a1', { ...settings, flushVolumesMatrix: undefined, flushMultiplier: undefined } as never, { multiMaterial: true, vendorGcode: true })
  assert.equal(without.data.flush_volumes_matrix, undefined, 'no override → Orca profile default stays untouched')
  console.log('flush-volumes=ok')
}
void main().catch((error) => { console.error(error); process.exit(1) })
