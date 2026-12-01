import { printSettingsFingerprint, samePrintSettings } from '../src/main/services/deviceSettings'
import type { PrintSettings } from '../src/shared/types'

const device: PrintSettings = {
  layerHeight: 0.2, infillPercent: 15, walls: 3, supports: 'tree', speedMmS: 60,
  brimWidth: 3, plateType: 'Textured PEI Plate', nozzleDiameter: 0.4,
  supportInterfaceLayers: 2, supportInterfaceSpacing: 0.15, flowRatio: 0.95,
  nozzleTemp: 245, bedTemp: 70, outerWallSpeed: 35, infillSpeed: 50
}
const slice: PrintSettings = {
  ...device, speedMmS: 163, outerWallSpeed: 124, infillSpeed: 193,
  innerWallSpeed: 170, supportSpeed: 80, supportInterfaceSpeed: 45,
  travelSpeed: 500, initialLayerSpeed: 30, bridgeSpeed: 50, speedMode: 'auto'
}
if (!samePrintSettings(device, slice)) {
  console.error(printSettingsFingerprint(device))
  console.error(printSettingsFingerprint(slice))
  throw new Error('auto-derived speed fields must not break device/slice binding')
}
const manual: PrintSettings = { ...device, speedMode: 'manual', outerWallSpeed: 60 }
if (samePrintSettings(manual, { ...slice, speedMode: 'manual' })) throw new Error('manual speed changes must still be detected')
console.log('settings-fingerprint=ok')
