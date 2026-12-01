import { planAdaptiveSpeeds } from '../src/main/services/speedPlanner'
import type { MaterialInfo, MeshAnalysis, PrintSettings } from '../src/shared/types'

const profile = { outerWall: 200, innerWall: 300, infill: 270, travel: 450, initialLayer: 50, bridge: 60 }
const material: MaterialInfo = {
  id: 'bambu-petg-basic', name: 'Bambu PETG Basic', type: 'PETG', color: '#888888', colorName: 'серый',
  densityGPerCm3: 1.27, nozzleMin: 220, nozzleMax: 260, nozzleRecommended: 245, bedTemp: 70,
  profileName: 'Bambu PETG Basic', profileReady: true, maxVolumetricSpeed: 12, fanMax: 80
}
const base: PrintSettings = {
  layerHeight: 0.2, infillPercent: 15, walls: 3, supports: 'tree', speedMmS: 60, speedMode: 'auto', brimWidth: 3, plateType: 'Textured PEI Plate'
}
const analysis: MeshAnalysis = {
  analyzedAt: new Date().toISOString(), triangleCount: 1000, vertexCount: 600, dimensions: { x: 120, y: 100, z: 130 },
  volumeMm3: 167000, surfaceAreaMm2: 50000, watertight: true, boundaryEdges: 0, nonManifoldEdges: 0,
  degenerateTriangles: 0, shells: 1, overhangPercent: 4, overhangAreaMm2: 900, footprintMm2: 12000,
  printabilityScore: 80, issues: [], limitations: []
}
const plan = planAdaptiveSpeeds({ profile, material, analysis, settings: base })
console.log(JSON.stringify(plan, null, 2))
if (!plan.settings.outerWallSpeed || plan.settings.outerWallSpeed <= 60) throw new Error('outer wall was not raised above the old 60 default')
if (!plan.settings.infillSpeed || plan.settings.infillSpeed <= 60) throw new Error('infill was not raised above the old 60 default')
if ((plan.settings.outerWallSpeed ?? 0) > 180) throw new Error('outer wall exceeds safe cap')
if (plan.settings.bridgeSpeed !== 35) throw new Error('overhang bridge speed was not reduced')
if (plan.strategy !== 'quality') throw new Error(`unexpected strategy: ${plan.strategy}`)
console.log('adaptive-speed=ok')
