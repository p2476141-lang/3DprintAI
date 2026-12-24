import { strict as assert } from 'node:assert'
import { adaptEmbeddedProfile } from '../src/main/services/profileAdaptation'
import type { EmbeddedModelSettings, PrintSettings } from '../src/shared/types'

// Our calibrated PETG settings: these values must survive the adaptation.
const our: PrintSettings = {
  layerHeight: 0.16,
  infillPercent: 15,
  walls: 3,
  supports: 'tree',
  speedMmS: 60,
  brimWidth: 0,
  plateType: 'Textured PEI Plate',
  supportIroning: true,
  nozzleTemp: 240,
  bedTemp: 70,
  flowRatio: 0.95,
  pressureAdvance: 0.02,
  retractionLength: 1.2,
  maxVolumetricSpeed: 12,
  outerWallSpeed: 120,
  innerWallSpeed: 180,
  acceleration: 6000,
  bridgeSpeed: 30,
  bridgeFlow: 1.1,
  speedMode: 'auto'
}

const embedded = {
  printerModel: 'Bambu Lab A1 0.4 nozzle',
  buildVolume: { x: 256, y: 256, z: 256 },
  nozzleDiameter: 0.4,
  filamentType: 'PLA',
  profile: {
    layerHeight: 0.16,
    walls: 3,
    topLayers: 6,
    bottomLayers: 4,
    infillPercent: 15,
    supports: 'off',
    brimWidth: 5,
    brimGap: 0.1,
    supportIroning: false,
    supportInterfaceLayers: 2,
    supportInterfaceSpacing: 0.5,
    nozzleTemp: 220,
    bedTemp: 65,
    flowRatio: 0.98,
    retractionLength: 0.8,
    maxVolumetricSpeed: 21,
    outerWallSpeed: 60,
    innerWallSpeed: 150,
    acceleration: 4000,
    bridgeSpeed: 50,
    bridgeFlow: 1
  }
} as unknown as EmbeddedModelSettings

const adapted = adaptEmbeddedProfile(our, embedded, { name: 'Bambu PETG Basic', type: 'PETG' })
assert.ok(adapted, 'adaptation must produce a result when geometry settings differ')
assert.equal(adapted!.settings.brimWidth, 5, 'author brim must be adopted')
assert.equal(adapted!.settings.supports, 'off', 'author support choice must be adopted')
assert.equal(adapted!.settings.supportIroning, false, 'author support ironing must be adopted')
assert.equal(adapted!.settings.topLayers, 6, 'author top shell layers must be adopted')
assert.equal(adapted!.settings.supportInterfaceLayers, 2, 'author support interface layers must be adopted')
assert.equal(adapted!.settings.nozzleTemp, 240, 'our PETG temperature must win over the author PLA 220')
assert.equal(adapted!.settings.bedTemp, 70, 'our bed temperature must win')
assert.equal(adapted!.settings.flowRatio, 0.95, 'our flow calibration must win')
assert.equal(adapted!.settings.retractionLength, 1.2, 'our retraction must win')
assert.equal(adapted!.settings.maxVolumetricSpeed, 12, 'our max volumetric speed must win')
assert.equal(adapted!.settings.outerWallSpeed, 60, "author's outer wall speed must be adopted")
assert.equal(adapted!.settings.innerWallSpeed, 150, "author's inner wall speed must be adopted")
assert.equal(adapted!.settings.acceleration, 4000, "author's acceleration must be adopted")
assert.equal(adapted!.settings.bridgeSpeed, 30, 'our PETG bridge speed must not be replaced by the author PLA one')
assert.equal(adapted!.settings.bridgeFlow, 1.1, 'our PETG bridge flow must not be replaced by the author PLA one')
assert.equal(adapted!.settings.speedMode, 'manual', 'adopted speeds must switch the speed mode to manual')
assert.ok(adapted!.changes.some((c) => c.includes('кайма')), 'changes must mention brim')
assert.ok(adapted!.changes[0].includes('(PLA)'), 'changes must mention the author filament type')

const again = adaptEmbeddedProfile(adapted!.settings, embedded, { name: 'Bambu PETG Basic', type: 'PETG' })
assert.equal(again, null, 'a second slice with the same settings must not change anything')

const fast = adaptEmbeddedProfile(our, { ...embedded, profile: { ...embedded.profile, outerWallSpeed: 300 } }, { name: 'Bambu PETG Basic', type: 'PETG' })
assert.equal(fast!.settings.outerWallSpeed, 160, 'author speed must be capped to our max volumetric flow with a safety margin (12*0.9 / (0.42*0.16) = 160)')
console.log('profile-adaptation=ok')
