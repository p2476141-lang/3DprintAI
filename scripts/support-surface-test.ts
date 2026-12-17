import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ProfileRepository } from '../src/main/services/profiles'

/**
 * Regression test for the PETG "surface over supports" recipe.
 * These values were verified by real prints on a Bambu Lab A1 with PETG:
 *  - top Z 0.2 mm, 4 interface layers, concentric, support ironing on
 *  - bridge 30 mm/s, bridge flow 1.1, support XY distance 0.25 mm
 *  - native A1 speeds (12 mm3/s limit), manual speed mode
 * The knowledge article must stay in sync with the prompt rules.
 */
async function main(): Promise<void> {
  const repo = new ProfileRepository(join(process.cwd(), 'resources'))
  const petg = await repo.smartSettings('bambu-a1', 'bambu-petg-hf-black', { layerHeight: 0.2 } as never)
  assert.equal(petg.supportTopZDistance, 0.2, 'PETG top Z must be 0.2')
  assert.equal(petg.supportInterfaceLayers, 4, 'PETG support interface must have 4 layers')
  assert.equal(petg.supportInterfacePattern, 'concentric', 'PETG interface pattern must be concentric')
  assert.equal(petg.supportIroning, true, 'PETG support ironing must be on')
  assert.equal(petg.supportObjectXyDistance, 0.25, 'PETG support XY distance must be 0.25')
  assert.equal(petg.bridgeSpeed, 30, 'PETG bridge speed must be 30')
  assert.equal(petg.bridgeFlow, 1.1, 'PETG bridge flow must be 1.1')
  assert.equal(petg.maxVolumetricSpeed, 12, 'PETG flow limit must stay at the native 12 mm3/s')
  assert.equal(petg.speedMode, 'manual', 'smart preset must stay in manual speed mode')

  const combined = await repo.buildCombinedSettings('bambu-a1', { ...petg } as never, { vendorGcode: false })
  const data = combined.data as Record<string, unknown>
  assert.equal(data.support_top_z_distance, '0.2')
  assert.equal(data.support_interface_top_layers, '4')
  assert.equal(data.support_interface_pattern, 'concentric')
  assert.equal(data.support_ironing, '1')
  assert.equal(data.support_object_xy_distance, '0.25')
  assert.equal(data.bridge_flow, '1.1')
  assert.equal(data.bridge_speed, '30')

  const catalog = JSON.parse(readFileSync(join(process.cwd(), 'resources', 'knowledge', 'catalog.json'), 'utf8')) as {
    articles: Array<{ id: string; tags: string[]; source: { url: string } }>
  }
  const article = catalog.articles.find((item) => item.id === 'support-surface-over-interface')
  assert.ok(article, 'knowledge article about support surface is missing')
  assert.ok(article!.tags.includes('support ironing'), 'knowledge article tags must mention support ironing')
  assert.ok(/^https:\/\//.test(article!.source.url), 'knowledge article source must be an https link')

  console.log('support-surface=ok')
}

void main().catch((error) => {
  console.error(error)
  process.exit(1)
})
