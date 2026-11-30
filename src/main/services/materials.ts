import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { MaterialInfo, MaterialInput } from '../../shared/types'
import { getMaterial, MATERIALS, replaceMaterials } from './catalog'
import type { ProfileRepository } from './profiles'

const PRINTER_SUFFIXES = ['@BBL A1', '@BBL A1M', '@BBL X1C'] as const
const PROFILE_SUFFIX = / @(?:BBL (?:A1|A1M|X1C)|base)$/

const LEGACY: Array<{ base: string; id: string; color: string; colorName: string }> = [
  { base: 'Bambu PLA Basic', id: 'bambu-pla-basic-blue', color: '#2f7ef7', colorName: 'синий' },
  { base: 'Bambu PLA Matte', id: 'bambu-pla-matte-white', color: '#f2f2ec', colorName: 'белый' },
  { base: 'Bambu PETG HF', id: 'bambu-petg-hf-black', color: '#35383d', colorName: 'чёрный' },
  { base: 'Bambu ABS', id: 'bambu-abs-white', color: '#f4f4ef', colorName: 'белый' },
  { base: 'Bambu TPU 95A', id: 'bambu-tpu-95a-grey', color: '#8c9097', colorName: 'серый' }
]

interface PersistedCustom {
  id: string
  input: MaterialInput
  createdAt: string
  baseProfileName: string | null
}

interface CustomStore {
  schemaVersion: 1
  materials: PersistedCustom[]
}

interface TypeGuidance {
  enclosure: boolean
  dryingC: number
  dryingHours: number
  note: string
}

const TYPE_GUIDANCE: Record<string, TypeGuidance> = {
  PLA: { enclosure: false, dryingC: 55, dryingHours: 8, note: 'PLA чувствителен к перегреву и длительному нагреву; закрытая камера обычно не требуется.' },
  PETG: { enclosure: false, dryingC: 65, dryingHours: 8, note: 'PETG гигроскопичен; при нитях и пузырьках проверьте сушку.' },
  ABS: { enclosure: true, dryingC: 80, dryingHours: 8, note: 'ABS склонен к усадке и деформации; рекомендуется закрытая камера и защита от сквозняков.' },
  ASA: { enclosure: true, dryingC: 80, dryingHours: 8, note: 'ASA чувствителен к усадке и сквознякам; рекомендуется закрытая камера.' },
  TPU: { enclosure: false, dryingC: 65, dryingHours: 8, note: 'TPU гигроскопичен; используйте медленные скорости и проверьте подачу.' },
  PA: { enclosure: true, dryingC: 90, dryingHours: 12, note: 'PA сильно впитывает влагу; обязательна сушка и защита катушки.' },
  PC: { enclosure: true, dryingC: 80, dryingHours: 8, note: 'PC требует высоких температур и защиты от деформации.' },
  PVA: { enclosure: false, dryingC: 55, dryingHours: 8, note: 'PVA растворяется в воде и требует защиты от влаги при хранении.' },
  HIPS: { enclosure: true, dryingC: 70, dryingHours: 8, note: 'HIPS склонен к деформации; используйте камеру и подходящий адгезив.' },
  PPS: { enclosure: true, dryingC: 100, dryingHours: 12, note: 'PPS требует высоких температур и сушки.' },
  PPA: { enclosure: true, dryingC: 90, dryingHours: 12, note: 'PPA гигроскопичен; требуется сушка и высокая температура.' }
}

export class MaterialError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

export class MaterialRepository {
  private readonly storePath: string
  private legacyById = new Map(LEGACY.map((item) => [item.id, item]))
  private legacyByBase = new Map(LEGACY.map((item) => [item.base.toLowerCase(), item]))

  constructor(
    private readonly userDataRoot: string,
    private readonly profiles: ProfileRepository
  ) {
    this.storePath = join(userDataRoot, 'materials.json')
  }

  async initialize(): Promise<void> {
    const installed = await this.buildInstalledCatalog()
    const custom = await this.loadCustom()
    const staticMaterials = MATERIALS.slice()
    const combined = [...installed, ...custom, ...staticMaterials.filter((item) => !installed.some((entry) => entry.id === item.id) && !custom.some((entry) => entry.id === item.id))]
    if (combined.length > 0) replaceMaterials(combined)
    // Keep the original five only if no installed profile could be read, so a
    // missing slicer installation is visible instead of silently disappearing.
    else replaceMaterials(MATERIALS.slice())
  }

  list(): MaterialInfo[] {
    return MATERIALS
  }

  require(id: string): MaterialInfo {
    const material = MATERIALS.find((item) => item.id === id)
    if (!material) throw new MaterialError('material_not_found', 'Выбранный материал не найден в каталоге.')
    return material
  }

  customMaterials(): MaterialInfo[] {
    return MATERIALS.filter((item) => item.source === 'custom')
  }

  byFilamentCode(code: string | null | undefined): MaterialInfo | null {
    const needle = String(code || '').trim().toUpperCase()
    if (!needle) return null
    return MATERIALS.find((item) =>
      item.source !== 'custom' &&
      item.filamentId != null &&
      String(item.filamentId).toUpperCase() === needle
    ) ?? null
  }

  async addCustom(input: MaterialInput): Promise<MaterialInfo> {
    const normalized = validateInput(input)
    const baseProfileName = this.baseProfileForType(normalized.type)
    const id = `custom-${randomUUID()}`
    const material: MaterialInfo = {
      id,
      name: normalized.name,
      type: normalized.type,
      color: normalized.color,
      colorName: normalized.colorName,
      densityGPerCm3: normalized.densityGPerCm3,
      nozzleMin: normalized.nozzleMin,
      nozzleMax: normalized.nozzleMax,
      nozzleRecommended: normalized.nozzleRecommended,
      bedTemp: normalized.bedTemp,
      bedTempMin: normalized.bedTempMin,
      bedTempMax: normalized.bedTempMax,
      maxVolumetricSpeed: normalized.maxVolumetricSpeed,
      fanMin: normalized.fanMin,
      fanMax: normalized.fanMax,
      chamberTemp: normalized.chamberTemp,
      dryingTemperatureC: normalized.dryingTemperatureC,
      dryingHours: normalized.dryingHours,
      enclosureRecommended: normalized.enclosureRecommended,
      notes: normalized.notes,
      manufacturer: normalized.manufacturer,
      brand: normalized.brand,
      source: 'custom',
      profileSource: 'Пользовательский профиль 3dprintAI',
      profileName: `Пользовательский ${normalized.name}`,
      baseProfileName: baseProfileName ?? undefined,
      profileReady: false,
      dataSource: baseProfileName
        ? `Параметры пользователя; базовый технический профиль ${baseProfileName}.`
        : 'Параметры пользователя; базовый профиль не найден — слайсинг заблокирован.',
      compatiblePrinters: undefined
    }
    MATERIALS.unshift(material)
    await this.persistCustom()
    return material
  }

  async updateCustom(id: string, input: MaterialInput): Promise<MaterialInfo> {
    const index = MATERIALS.findIndex((item) => item.id === id && item.source === 'custom')
    if (index < 0) throw new MaterialError('material_not_custom', 'Можно изменять только собственные материалы.')
    const normalized = validateInput(input)
    const old = MATERIALS[index]
    const baseProfileName = old.baseProfileName ?? this.baseProfileForType(normalized.type)
    const material: MaterialInfo = {
      ...old,
      ...normalized,
      id,
      source: 'custom',
      profileName: `Пользовательский ${normalized.name}`,
      baseProfileName: baseProfileName ?? undefined,
      profileReady: false,
      dataSource: baseProfileName
        ? `Параметры пользователя; базовый технический профиль ${baseProfileName}.`
        : 'Параметры пользователя; базовый профиль не найден — слайсинг заблокирован.'
    }
    MATERIALS[index] = material
    await this.persistCustom()
    return material
  }

  async deleteCustom(id: string): Promise<void> {
    const index = MATERIALS.findIndex((item) => item.id === id && item.source === 'custom')
    if (index < 0) throw new MaterialError('material_not_custom', 'Можно удалять только собственные материалы.')
    MATERIALS.splice(index, 1)
    await this.persistCustom()
  }

  private baseProfileForType(type: string): string | null {
    const candidates = MATERIALS.filter((item) =>
      item.source !== 'custom' &&
      item.type.toUpperCase() === type.toUpperCase() &&
      Boolean(item.profileName)
    )
    const preferred = candidates.find((item) => /^Generic\s/i.test(item.profileName)) ??
      candidates.find((item) => /^Bambu\s/i.test(item.profileName)) ??
      candidates[0]
    return preferred?.profileName ?? null
  }

  private async buildInstalledCatalog(): Promise<MaterialInfo[]> {
    const byBase = new Map<string, Array<{ name: string; path: string }>>()
    for (const profile of this.profiles.listProfiles('filament')) {
      const name = profile.name
      if (/^fdm_/i.test(name) || /template/i.test(name)) continue
      if (/\d\.\d\s+nozzle$/i.test(name)) continue
      if (!PROFILE_SUFFIX.test(name)) continue
      const base = name.replace(PROFILE_SUFFIX, '').trim()
      if (!base) continue
      if (!byBase.has(base)) byBase.set(base, [])
      byBase.get(base)!.push(profile)
    }

    const result: MaterialInfo[] = []
    for (const [base, variants] of byBase) {
      const chosen = chooseVariant(variants)
      if (!chosen) continue
      let data: Record<string, any>
      try {
        data = await this.profiles.resolve(chosen, 'filament')
      } catch {
        continue
      }
      const type = firstString(data.filament_type)
      if (!type) continue
      const density = firstNumber(data.filament_density) ?? 0
      const nozzleRecommended = firstNumber(data.nozzle_temperature)
      const nozzleMin = firstNumber(data.nozzle_temperature_range_low) ?? nozzleRecommended ?? 0
      const nozzleMax = firstNumber(data.nozzle_temperature_range_high) ?? nozzleRecommended ?? 0
      const bedTemp = firstNumber(data.textured_plate_temp) ??
        firstNumber(data.hot_plate_temp) ??
        firstNumber(data.bed_temperature) ??
        firstNumber(data.eng_plate_temp) ?? 0
      const vendor = firstString(data.filament_vendor) ?? manufacturerForBase(base)
      const legacy = this.legacyByBase.get(base.toLowerCase())
      const id = legacy?.id ?? `bbl-${slug(base)}`
      const color = legacy?.color ?? '#9aa0a6'
      const colorName = legacy?.colorName ?? 'не указан'
      const guidance = TYPE_GUIDANCE[type.toUpperCase()]
      const compatible = PRINTER_SUFFIXES
        .filter((suffix) => this.profiles.find(`${base} ${suffix}`, 'filament'))
        .map((suffix) => suffix === '@BBL A1' ? 'bambu-a1' : suffix === '@BBL A1M' ? 'bambu-a1-mini' : 'bambu-x1c')
      result.push({
        id,
        name: base,
        manufacturer: vendor,
        brand: vendor && base.toLowerCase().startsWith(vendor.toLowerCase())
          ? base.slice(vendor.length).trim()
          : base,
        type,
        color,
        colorName,
        densityGPerCm3: density,
        nozzleMin,
        nozzleMax,
        nozzleRecommended: nozzleRecommended ?? undefined,
        bedTemp,
        bedTempMin: bedTemp > 0 ? Math.max(0, bedTemp - 10) : undefined,
        bedTempMax: bedTemp > 0 ? bedTemp + 5 : undefined,
        maxVolumetricSpeed: firstNumber(data.filament_max_volumetric_speed) ?? undefined,
        fanMin: firstNumber(data.fan_min_speed) ?? undefined,
        fanMax: firstNumber(data.fan_max_speed) ?? undefined,
        chamberTemp: firstNumber(data.chamber_temperature) ?? undefined,
        enclosureRecommended: guidance?.enclosure,
        dryingTemperatureC: guidance?.dryingC,
        dryingHours: guidance?.dryingHours,
        notes: guidance?.note,
        source: 'installed',
        profileSource: 'Системный профиль Bambu Studio / OrcaSlicer',
        profileName: base,
        profileReady: false,
        compatiblePrinters: compatible,
        filamentId: firstString(data.filament_id),
        dataSource: `Технические поля из профиля ${chosen}; общие рекомендации по семейству ${type} требуют проверки TDS производителя.`
      })
    }
    const order = new Map(LEGACY.map((item, index) => [item.base, index]))
    result.sort((a, b) => {
      const ai = order.get(LEGACY.find((item) => item.id === a.id)?.base ?? '') ?? 99
      const bi = order.get(LEGACY.find((item) => item.id === b.id)?.base ?? '') ?? 99
      if (ai !== bi) return ai - bi
      if (a.manufacturer !== b.manufacturer) {
        if (a.manufacturer === 'Bambu Lab') return -1
        if (b.manufacturer === 'Bambu Lab') return 1
        return (a.manufacturer || '').localeCompare(b.manufacturer || '', 'ru')
      }
      return a.name.localeCompare(b.name, 'ru')
    })
    return result
  }

  private async loadCustom(): Promise<MaterialInfo[]> {
    let raw: string
    try {
      raw = await readFile(this.storePath, 'utf8')
    } catch {
      return []
    }
    let store: CustomStore
    try {
      store = JSON.parse(raw)
    } catch {
      return []
    }
    if (!store || store.schemaVersion !== 1 || !Array.isArray(store.materials)) return []
    const result: MaterialInfo[] = []
    for (const item of store.materials) {
      if (!item?.input || !item.id) continue
      try {
        const normalized = validateInput(item.input)
        result.push({
          id: item.id,
          name: normalized.name,
          type: normalized.type,
          color: normalized.color,
          colorName: normalized.colorName,
          densityGPerCm3: normalized.densityGPerCm3,
          nozzleMin: normalized.nozzleMin,
          nozzleMax: normalized.nozzleMax,
          nozzleRecommended: normalized.nozzleRecommended,
          bedTemp: normalized.bedTemp,
          bedTempMin: normalized.bedTempMin,
          bedTempMax: normalized.bedTempMax,
          maxVolumetricSpeed: normalized.maxVolumetricSpeed,
          fanMin: normalized.fanMin,
          fanMax: normalized.fanMax,
          chamberTemp: normalized.chamberTemp,
          dryingTemperatureC: normalized.dryingTemperatureC,
          dryingHours: normalized.dryingHours,
          enclosureRecommended: normalized.enclosureRecommended,
          notes: normalized.notes,
          manufacturer: normalized.manufacturer,
          brand: normalized.brand,
          source: 'custom',
          profileSource: 'Пользовательский профиль 3dprintAI',
          profileName: `Пользовательский ${normalized.name}`,
          baseProfileName: item.baseProfileName ?? this.baseProfileForType(normalized.type) ?? undefined,
          profileReady: false,
          dataSource: item.baseProfileName
            ? `Параметры пользователя; базовый технический профиль ${item.baseProfileName}.`
            : 'Параметры пользователя; базовый профиль не найден — слайсинг заблокирован.'
        })
      } catch {
        // Ignore an invalid saved item rather than presenting invented data.
      }
    }
    return result
  }

  private async persistCustom(): Promise<void> {
    const materials: PersistedCustom[] = MATERIALS
      .filter((item) => item.source === 'custom')
      .map((item) => ({
        id: item.id,
        createdAt: new Date().toISOString(),
        baseProfileName: item.baseProfileName ?? null,
        input: {
          name: item.name,
          manufacturer: item.manufacturer || '',
          brand: item.brand || '',
          type: item.type,
          color: item.color,
          colorName: item.colorName,
          densityGPerCm3: item.densityGPerCm3,
          nozzleMin: item.nozzleMin,
          nozzleRecommended: item.nozzleRecommended ?? item.nozzleMax,
          nozzleMax: item.nozzleMax,
          bedTemp: item.bedTemp,
          bedTempMin: item.bedTempMin,
          bedTempMax: item.bedTempMax,
          maxVolumetricSpeed: item.maxVolumetricSpeed,
          fanMin: item.fanMin,
          fanMax: item.fanMax,
          chamberTemp: item.chamberTemp,
          dryingTemperatureC: item.dryingTemperatureC,
          dryingHours: item.dryingHours,
          enclosureRecommended: item.enclosureRecommended,
          notes: item.notes
        }
      }))
    const store: CustomStore = { schemaVersion: 1, materials }
    await mkdir(dirname(this.storePath), { recursive: true })
    const temp = `${this.storePath}.${Date.now()}.tmp`
    await writeFile(temp, JSON.stringify(store, null, 2), 'utf8')
    const { rename } = await import('node:fs/promises')
    await rename(temp, this.storePath)
  }
}

function chooseVariant(variants: Array<{ name: string; path: string }>): string | null {
  for (const suffix of PRINTER_SUFFIXES) {
    const found = variants.find((item) => item.name.endsWith(` ${suffix}`))
    if (found) return found.name
  }
  return variants.find((item) => item.name.endsWith(' @base'))?.name ?? variants[0]?.name ?? null
}

function firstString(value: unknown): string | null {
  if (Array.isArray(value)) {
    const first = value.find((item) => typeof item === 'string' && item.trim())
    return first ? String(first).trim() : null
  }
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function firstNumber(value: unknown): number | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const parsed = Number(item)
      if (Number.isFinite(parsed)) return parsed
    }
    return null
  }
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function manufacturerForBase(base: string): string {
  if (/^Bambu\b/i.test(base)) return 'Bambu Lab'
  if (/^Generic\b/i.test(base)) return 'Generic'
  const vendors: Array<[RegExp, string]> = [
    [/^eSUN\b/i, 'eSUN'],
    [/^Overture\b/i, 'Overture'],
    [/^PolyLite\b/i, 'Polymaker'],
    [/^PolyTerra\b/i, 'Polymaker'],
    [/^Prusament\b/i, 'Prusa Polymers'],
    [/^Sunlu\b/i, 'SUNLU']
  ]
  for (const [pattern, vendor] of vendors) if (pattern.test(base)) return vendor
  return base.split(/\s+/)[0] || 'Generic'
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || randomUUID()
}

function validateInput(input: MaterialInput): MaterialInput {
  const name = String(input.name || '').trim().slice(0, 120)
  const manufacturer = String(input.manufacturer || '').trim().slice(0, 80)
  const brand = String(input.brand || '').trim().slice(0, 80)
  const type = String(input.type || '').trim().toUpperCase().slice(0, 40)
  if (!name) throw new MaterialError('material_name_required', 'Укажите название материала.')
  if (!manufacturer) throw new MaterialError('material_manufacturer_required', 'Укажите производителя материала.')
  if (!brand) throw new MaterialError('material_brand_required', 'Укажите марку/линейку материала.')
  if (!/^[A-Z][A-Z0-9+._-]{1,20}$/.test(type)) throw new MaterialError('material_type_invalid', 'Укажите тип полимера, например PLA, PETG, ABS, ASA, TPU, PA, PC.')
  const color = normalizeColor(input.color)
  const colorName = String(input.colorName || '').trim().slice(0, 40) || 'не указан'
  const density = finite(input.densityGPerCm3, 'Плотность', 0.5, 3)
  const nozzleMin = integer(input.nozzleMin, 'Минимальная температура сопла', 120, 400)
  const nozzleRecommended = integer(input.nozzleRecommended, 'Рекомендуемая температура сопла', 120, 400)
  const nozzleMax = integer(input.nozzleMax, 'Максимальная температура сопла', 120, 400)
  if (!(nozzleMin <= nozzleRecommended && nozzleRecommended <= nozzleMax)) {
    throw new MaterialError('material_nozzle_range', 'Температуры сопла должны возрастать: минимум ≤ рекомендуемая ≤ максимум.')
  }
  const bedTemp = integer(input.bedTemp, 'Температура стола', 0, 160)
  const bedTempMin = input.bedTempMin == null ? Math.max(0, bedTemp - 10) : integer(input.bedTempMin, 'Минимальная температура стола', 0, 160)
  const bedTempMax = input.bedTempMax == null ? bedTemp + 5 : integer(input.bedTempMax, 'Максимальная температура стола', 0, 160)
  if (bedTempMin > bedTempMax) throw new MaterialError('material_bed_range', 'Диапазон температуры стола задан неверно.')
  const maxVolumetricSpeed = input.maxVolumetricSpeed == null ? undefined : number(input.maxVolumetricSpeed, 'Максимальный объёмный расход', 0.1, 100)
  const fanMin = input.fanMin == null ? undefined : integer(input.fanMin, 'Минимальный обдув', 0, 100)
  const fanMax = input.fanMax == null ? undefined : integer(input.fanMax, 'Максимальный обдув', 0, 100)
  if (fanMin != null && fanMax != null && fanMin > fanMax) throw new MaterialError('material_fan_range', 'Минимальный обдув не может быть больше максимального.')
  const chamberTemp = input.chamberTemp == null ? undefined : integer(input.chamberTemp, 'Температура камеры', 0, 100)
  const dryingTemperatureC = input.dryingTemperatureC == null ? undefined : integer(input.dryingTemperatureC, 'Температура сушки', 30, 120)
  const dryingHours = input.dryingHours == null ? undefined : number(input.dryingHours, 'Время сушки', 0.5, 48)
  return {
    name,
    manufacturer,
    brand,
    type,
    color,
    colorName,
    densityGPerCm3: density,
    nozzleMin,
    nozzleRecommended,
    nozzleMax,
    bedTemp,
    bedTempMin,
    bedTempMax,
    maxVolumetricSpeed,
    fanMin,
    fanMax,
    chamberTemp,
    dryingTemperatureC,
    dryingHours,
    enclosureRecommended: Boolean(input.enclosureRecommended),
    notes: String(input.notes || '').trim().slice(0, 2000)
  }
}

function finite(value: unknown, label: string, min: number, max: number): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) throw new MaterialError('material_value_invalid', `${label}: допустимое значение ${min}–${max}.`)
  return Math.round(parsed * 1000) / 1000
}

function number(value: unknown, label: string, min: number, max: number): number {
  return finite(value, label, min, max)
}

function integer(value: unknown, label: string, min: number, max: number): number {
  const parsed = finite(value, label, min, max)
  return Math.round(parsed)
}

function normalizeColor(value: unknown): string {
  const match = String(value || '').trim().match(/^#?([0-9a-fA-F]{6})$/)
  if (!match) throw new MaterialError('material_color_invalid', 'Цвет должен быть в формате #RRGGBB.')
  return `#${match[1].toUpperCase()}`
}