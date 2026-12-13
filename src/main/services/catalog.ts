import type { MaterialInfo, PrinterInfo, PrintSettings } from '../../shared/types'

export const DEFAULT_PRINT_SETTINGS: PrintSettings = {
  layerHeight: 0.2,
  infillPercent: 15,
  walls: 3,
  supports: 'tree',
  supportAngle: 50,
  supportTopZDistance: 0.3,
  supportBottomZDistance: 0.3,
  supportInterfaceLayers: 3,
  supportInterfaceSpacing: 0.25,
  supportBasePatternSpacing: 3,
  speedMmS: 60,
  speedMode: 'auto',
  brimWidth: 0,
  plateType: 'Textured PEI Plate'
}

export const PRINTERS: PrinterInfo[] = [
  {
    id: 'bambu-a1',
    name: 'Bambu Lab A1',
    vendor: 'Bambu Lab',
    buildVolume: { x: 256, y: 256, z: 256 },
    nozzleDiameter: 0.4,
    extruderType: 'direct',
    maxSpeedMmS: 500,
    maxNozzleTemp: 300,
    image: 'printer',
    profileName: 'Bambu Lab A1 0.4 nozzle',
    profileReady: true
  },
  {
    id: 'creality-ender3-v3',
    name: 'Creality Ender-3 V3',
    vendor: 'Creality',
    buildVolume: { x: 220, y: 220, z: 250 },
    nozzleDiameter: 0.4,
    extruderType: 'direct',
    maxSpeedMmS: 500,
    maxNozzleTemp: 300,
    image: 'printer',
    profileName: 'Creality Ender-3 V3 0.4 nozzle',
    profileReady: true
  },
  {
    id: 'prusa-mk4',
    name: 'Prusa MK4',
    vendor: 'Prusa Research',
    buildVolume: { x: 250, y: 210, z: 220 },
    nozzleDiameter: 0.4,
    extruderType: 'direct',
    maxSpeedMmS: 500,
    maxNozzleTemp: 300,
    image: 'printer',
    profileName: 'Prusa MK4 0.4 nozzle',
    profileReady: true
  },
  {
    id: 'anycubic-kobra3',
    name: 'Anycubic Kobra 3',
    vendor: 'Anycubic',
    buildVolume: { x: 255, y: 255, z: 260 },
    nozzleDiameter: 0.4,
    extruderType: 'direct',
    maxSpeedMmS: 500,
    maxNozzleTemp: 300,
    image: 'printer',
    profileName: 'Anycubic Kobra 3 0.4 nozzle',
    profileReady: true
  },
  {
    id: 'qidi-x-max-3',
    name: 'QIDI X-Max 3',
    vendor: 'QIDI',
    buildVolume: { x: 325, y: 325, z: 315 },
    nozzleDiameter: 0.4,
    extruderType: 'direct',
    maxSpeedMmS: 500,
    maxNozzleTemp: 350,
    image: 'printer',
    profileName: 'Qidi X-Max 3 0.4 nozzle',
    profileReady: true
  },
  {
    id: 'qidi-q1-pro',
    name: 'QIDI Q1 Pro',
    vendor: 'QIDI',
    buildVolume: { x: 245, y: 245, z: 240 },
    nozzleDiameter: 0.4,
    extruderType: 'direct',
    maxSpeedMmS: 500,
    maxNozzleTemp: 350,
    image: 'printer',
    profileName: 'Qidi Q1 Pro 0.4 nozzle',
    profileReady: true
  },
  {
    id: 'bambu-a1-mini',
    name: 'Bambu Lab A1 mini',
    vendor: 'Bambu Lab',
    buildVolume: { x: 180, y: 180, z: 180 },
    nozzleDiameter: 0.4,
    extruderType: 'direct',
    maxSpeedMmS: 500,
    maxNozzleTemp: 300,
    image: 'printer',
    profileName: 'Bambu Lab A1 mini 0.4 nozzle',
    profileReady: true
  },
  {
    id: 'bambu-x1c',
    name: 'Bambu Lab X1 Carbon',
    vendor: 'Bambu Lab',
    buildVolume: { x: 256, y: 256, z: 256 },
    nozzleDiameter: 0.4,
    extruderType: 'direct',
    maxSpeedMmS: 500,
    maxNozzleTemp: 300,
    image: 'printer',
    profileName: 'Bambu Lab X1 Carbon 0.4 nozzle',
    profileReady: true
  }
]

export const MATERIALS: MaterialInfo[] = [
  {
    id: 'bambu-pla-basic-blue',
    name: 'Bambu PLA Basic',
    type: 'PLA',
    color: '#2f7ef7',
    colorName: 'синий',
    densityGPerCm3: 1.24,
    nozzleMin: 190,
    nozzleMax: 230,
    bedTemp: 65,
    profileName: 'Bambu PLA Basic',
    profileReady: true
  },
  {
    id: 'bambu-pla-matte-white',
    name: 'Bambu PLA Matte',
    type: 'PLA',
    color: '#f2f2ec',
    colorName: 'белый',
    densityGPerCm3: 1.24,
    nozzleMin: 190,
    nozzleMax: 230,
    bedTemp: 65,
    profileName: 'Bambu PLA Matte',
    profileReady: true
  },
  {
    id: 'bambu-petg-hf-black',
    name: 'Bambu PETG HF',
    type: 'PETG',
    color: '#35383d',
    colorName: 'чёрный',
    densityGPerCm3: 1.27,
    nozzleMin: 230,
    nozzleMax: 260,
    bedTemp: 80,
    profileName: 'Bambu PETG HF',
    profileReady: true
  },
  {
    id: 'bambu-abs-white',
    name: 'Bambu ABS',
    type: 'ABS',
    color: '#f4f4ef',
    colorName: 'белый',
    densityGPerCm3: 1.04,
    nozzleMin: 240,
    nozzleMax: 270,
    bedTemp: 90,
    profileName: 'Bambu ABS',
    profileReady: true
  },
  {
    id: 'bambu-tpu-95a-grey',
    name: 'Bambu TPU 95A',
    type: 'TPU',
    color: '#8c9097',
    colorName: 'серый',
    densityGPerCm3: 1.22,
    nozzleMin: 220,
    nozzleMax: 250,
    bedTemp: 35,
    profileName: 'Bambu TPU 95A',
    profileReady: true
  },
  {
    id: 'creality-generic-pla',
    name: 'Creality Generic PLA',
    type: 'PLA',
    color: '#f2f2ec',
    colorName: 'белый',
    densityGPerCm3: 1.24,
    nozzleMin: 190,
    nozzleMax: 230,
    bedTemp: 60,
    profileName: 'Creality Generic PLA',
    profileReady: true
  },
  {
    id: 'prusa-generic-pla',
    name: 'Prusa Generic PLA',
    type: 'PLA',
    color: '#f2f2ec',
    colorName: 'белый',
    densityGPerCm3: 1.24,
    nozzleMin: 190,
    nozzleMax: 230,
    bedTemp: 60,
    profileName: 'Prusa Generic PLA',
    profileReady: true
  },
  {
    id: 'anycubic-pla',
    name: 'Anycubic PLA',
    type: 'PLA',
    color: '#f2f2ec',
    colorName: 'белый',
    densityGPerCm3: 1.24,
    nozzleMin: 190,
    nozzleMax: 230,
    bedTemp: 60,
    profileName: 'Anycubic PLA',
    profileReady: true
  },
  {
    id: 'anycubic-pla-plus',
    name: 'Anycubic PLA+',
    type: 'PLA',
    color: '#f2f2ec',
    colorName: 'белый',
    densityGPerCm3: 1.24,
    nozzleMin: 190,
    nozzleMax: 230,
    bedTemp: 60,
    profileName: 'Generic PLA',
    profileReady: true,
    manufacturer: 'Anycubic',
    brand: 'PLA+',
    source: 'preset',
    profileNote: 'Используется базовый профиль Generic PLA. Откалибруйте поток и температуру под катушку.'
  },
  {
    id: 'anycubic-pla-matte',
    name: 'Anycubic Matte PLA',
    type: 'PLA',
    color: '#e8e6df',
    colorName: 'матовый белый',
    densityGPerCm3: 1.24,
    nozzleMin: 190,
    nozzleMax: 230,
    bedTemp: 60,
    profileName: 'Generic PLA',
    profileReady: true,
    manufacturer: 'Anycubic',
    brand: 'Matte PLA',
    source: 'preset',
    profileNote: 'Матовая линейка: базовый профиль Generic PLA, поток лучше проверить калибровкой.'
  },
  {
    id: 'anycubic-pla-silk',
    name: 'Anycubic Silk PLA',
    type: 'PLA',
    color: '#e6d3a3',
    colorName: 'золотой',
    densityGPerCm3: 1.24,
    nozzleMin: 195,
    nozzleMax: 230,
    bedTemp: 60,
    profileName: 'Generic PLA',
    profileReady: true,
    manufacturer: 'Anycubic',
    brand: 'Silk PLA',
    source: 'preset',
    profileNote: 'Шёлковый PLA: базовый профиль Generic PLA, скорость лучше снизить на 10–20%.'
  },
  {
    id: 'anycubic-pla-high-speed',
    name: 'Anycubic High Speed PLA',
    type: 'PLA',
    color: '#f2f2ec',
    colorName: 'белый',
    densityGPerCm3: 1.24,
    nozzleMin: 190,
    nozzleMax: 230,
    bedTemp: 60,
    maxVolumetricSpeed: 20,
    profileName: 'Generic PLA',
    profileReady: true,
    manufacturer: 'Anycubic',
    brand: 'High Speed PLA',
    source: 'preset',
    profileNote: 'Быстрый PLA: базовый профиль Generic PLA с увеличенным объёмным потоком; проверьте калибровкой.'
  },
  {
    id: 'anycubic-petg',
    name: 'Anycubic PETG',
    type: 'PETG',
    color: '#d8d8d8',
    colorName: 'серый',
    densityGPerCm3: 1.27,
    nozzleMin: 230,
    nozzleMax: 250,
    bedTemp: 80,
    profileName: 'Generic PETG',
    profileReady: true,
    manufacturer: 'Anycubic',
    brand: 'PETG',
    source: 'preset',
    profileNote: 'Базовый профиль Generic PETG. PETG гигроскопичен: просушите катушку и откалибруйте поток.'
  },
  {
    id: 'anycubic-abs',
    name: 'Anycubic ABS',
    type: 'ABS',
    color: '#f4f4ef',
    colorName: 'белый',
    densityGPerCm3: 1.04,
    nozzleMin: 240,
    nozzleMax: 260,
    bedTemp: 90,
    profileName: 'Generic ABS',
    profileReady: true,
    manufacturer: 'Anycubic',
    brand: 'ABS',
    source: 'preset',
    profileNote: 'Базовый профиль Generic ABS. Нужны закрытая камера и защита от сквозняков.'
  },
  {
    id: 'anycubic-asa',
    name: 'Anycubic ASA',
    type: 'ASA',
    color: '#f4f4ef',
    colorName: 'белый',
    densityGPerCm3: 1.05,
    nozzleMin: 240,
    nozzleMax: 260,
    bedTemp: 90,
    profileName: 'Generic ASA',
    profileReady: true,
    manufacturer: 'Anycubic',
    brand: 'ASA',
    source: 'preset',
    profileNote: 'Базовый профиль Generic ASA. Рекомендуется закрытая камера.'
  },
  {
    id: 'anycubic-tpu-95a',
    name: 'Anycubic TPU 95A',
    type: 'TPU',
    color: '#8c9097',
    colorName: 'серый',
    densityGPerCm3: 1.2,
    nozzleMin: 220,
    nozzleMax: 250,
    bedTemp: 40,
    profileName: 'Generic TPU',
    profileReady: true,
    manufacturer: 'Anycubic',
    brand: 'TPU 95A',
    source: 'preset',
    profileNote: 'Базовый профиль Generic TPU. Печатайте медленно и проверьте подачу.'
  }
]

export function getPrinter(id: string): PrinterInfo {
  return PRINTERS.find((p) => p.id === id) ?? PRINTERS[0]
}

export function getMaterial(id: string): MaterialInfo {
  return MATERIALS.find((m) => m.id === id) ?? MATERIALS[0]
}

/** Replace the catalog in place so existing imports see the installed/custom set. */
export function replaceMaterials(next: MaterialInfo[]): void {
  MATERIALS.splice(0, MATERIALS.length, ...next)
}

export interface PrinterProcessMapEntry {
  process: string
  materialSuffix: string
}

export const PRINTER_PROCESS_MAP: Record<string, PrinterProcessMapEntry> = {
  'creality-ender3-v3': { process: '0.20mm Standard @Creality Ender-3 V3', materialSuffix: '@Ender-3V3-all' },
  'prusa-mk4': { process: '0.20mm Standard @MK4', materialSuffix: '@MK4' },
  'anycubic-kobra3': { process: '0.20mm Standard @Anycubic Kobra 3 0.4 nozzle', materialSuffix: '@Anycubic Kobra 3 0.4 nozzle' },
  'qidi-x-max-3': { process: '0.20mm Standard @Qidi XMax3', materialSuffix: '@Qidi X-Max 3 0.4 nozzle' },
  'qidi-q1-pro': { process: '0.20mm Standard @Qidi Q1 Pro', materialSuffix: '@Qidi Q1 Pro 0.4 nozzle' },
  'bambu-a1': { process: '0.20mm Standard @BBL A1', materialSuffix: '@BBL A1' },
  'bambu-a1-mini': { process: '0.20mm Standard @BBL A1M', materialSuffix: '@BBL A1M' },
  'bambu-x1c': { process: '0.20mm Standard @BBL X1C', materialSuffix: '@BBL X1C' }
}
