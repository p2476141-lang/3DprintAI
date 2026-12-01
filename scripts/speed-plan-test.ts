import { planAdaptiveSpeeds } from '../src/main/services/speedPlanner'
import type { MaterialInfo, MeshAnalysis, PrintSettings } from '../src/shared/types'

const profile = { outerWall: 200, innerWall: 300, infill: 270, travel: 450, initialLayer: 50, bridge: 60, support: 150 }
const makeMaterial = (type: string, maxVolumetricSpeed: number): MaterialInfo => ({
  id: `test-${type.toLowerCase()}`, name: `Test ${type}`, type, color: '#888888', colorName: 'серый',
  densityGPerCm3: 1.24, nozzleMin: 190, nozzleMax: 270, nozzleRecommended: 230, bedTemp: 70,
  profileName: `Test ${type}`, profileReady: true, maxVolumetricSpeed, fanMax: 100
})
const petg = makeMaterial('PETG', 12)
const pla = makeMaterial('PLA', 21)
const abs = makeMaterial('ABS', 18)
const tpu = makeMaterial('TPU', 6)
const baseSettings: PrintSettings = {
  layerHeight: 0.2, infillPercent: 15, walls: 3, supports: 'tree', speedMmS: 60, speedMode: 'auto', brimWidth: 3, plateType: 'Textured PEI Plate'
}
const makeAnalysis = (overrides: Partial<MeshAnalysis> = {}): MeshAnalysis => ({
  analyzedAt: new Date().toISOString(), triangleCount: 1000, vertexCount: 600, dimensions: { x: 60, y: 40, z: 30 },
  volumeMm3: 20000, surfaceAreaMm2: 10000, watertight: true, boundaryEdges: 0, nonManifoldEdges: 0,
  degenerateTriangles: 0, shells: 1, overhangPercent: 0, overhangAreaMm2: 0, footprintMm2: 2400,
  printabilityScore: 90, issues: [], limitations: [], ...overrides
})

const cases = [
  { name: 'PLA simple', material: pla, analysis: makeAnalysis(), expect: (p: ReturnType<typeof planAdaptiveSpeeds>) => p.settings.outerWallSpeed! > 110 && p.strategy === 'fast' },
  { name: 'PETG overhangs', material: petg, analysis: makeAnalysis({ overhangPercent: 4, overhangAreaMm2: 900 }), expect: (p: ReturnType<typeof planAdaptiveSpeeds>) => p.settings.bridgeSpeed === 35 && p.strategy === 'quality' },
  { name: 'PETG thin tall', material: petg, analysis: makeAnalysis({ dimensions: { x: 20, y: 15, z: 90 }, overhangPercent: 1 }), expect: (p: ReturnType<typeof planAdaptiveSpeeds>) => p.settings.acceleration === 1500 && (p.settings.outerWallSpeed ?? 999) <= 90 },
  { name: 'PETG small part', material: petg, analysis: makeAnalysis({ volumeMm3: 5000, dimensions: { x: 25, y: 25, z: 20 } }), expect: (p: ReturnType<typeof planAdaptiveSpeeds>) => (p.settings.outerWallSpeed ?? 999) <= 100 },
  { name: 'ABS overhangs', material: abs, analysis: makeAnalysis({ overhangPercent: 4, overhangAreaMm2: 900 }), expect: (p: ReturnType<typeof planAdaptiveSpeeds>) => (p.settings.outerWallSpeed ?? 999) <= 110 && p.settings.fanMax === 30 },
  { name: 'TPU simple', material: tpu, analysis: makeAnalysis(), expect: (p: ReturnType<typeof planAdaptiveSpeeds>) => (p.settings.outerWallSpeed ?? 999) <= 60 && p.strategy === 'quality' }
]

const results = cases.map((testCase) => {
  const plan = planAdaptiveSpeeds({ profile, material: testCase.material, analysis: testCase.analysis, settings: baseSettings })
  const ok = testCase.expect(plan)
  if (!ok) throw new Error(`scenario failed: ${testCase.name}`)
  if (plan.sources.length < 2) throw new Error(`sources missing: ${testCase.name}`)
  return { name: testCase.name, strategy: plan.strategy, outer: plan.settings.outerWallSpeed, infill: plan.settings.infillSpeed, bridge: plan.settings.bridgeSpeed, support: plan.settings.supportSpeed, fan: plan.settings.fanMax }
})
console.table(results)
const lowFlow = planAdaptiveSpeeds({ profile, material: { ...petg, maxVolumetricSpeed: 6 }, analysis: makeAnalysis({ overhangPercent: 4, overhangAreaMm2: 900 }), settings: baseSettings })
if ((lowFlow.settings.infillSpeed ?? 0) >= (results[1].infill ?? 0)) throw new Error('lower volumetric flow did not lower infill speed')
const calibrated = planAdaptiveSpeeds({ profile, material: petg, analysis: makeAnalysis({ overhangPercent: 4, overhangAreaMm2: 900 }), settings: { ...baseSettings, maxVolumetricSpeed: 6 } })
if ((calibrated.settings.infillSpeed ?? 0) >= (results[1].infill ?? 0)) throw new Error('calibration max flow did not lower infill speed')
console.log(`low-flow infill=${lowFlow.settings.infillSpeed} vs normal=${results[1].infill}`)
console.log(`calibration infill=${calibrated.settings.infillSpeed}`)
console.log('adaptive-speed-scenarios=ok')
