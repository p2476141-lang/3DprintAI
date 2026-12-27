import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { Socket } from 'node:net'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type {
  DeviceDiscoveryResult,
  DeviceFilament,
  DeviceManualInput,
  DiscoveredDevice,
  PrinterDevice,
  PrinterSlot,
  PrinterTelemetry,
  PrintSettings
} from '../../shared/types'
import { DEFAULT_PRINT_SETTINGS, MATERIALS, PRINTERS } from './catalog'
import type { ProfileRepository } from './profiles'
import { BambuLanClient, BambuProtocolError, discoverBambuPrinters, sanitizeBambuRemoteName } from './bambuProtocol'

const execFileAsync = promisify(execFile)

export interface SecureStore {
  available: () => boolean
  encrypt: (value: string) => string
  decrypt: (value: string) => string
}

interface StoredDevice {
  id: string
  name: string
  profileId: string | null
  manufacturer: string
  model: string
  serial: string | null
  host: string | null
  source: 'profile' | 'auto' | 'manual' | 'usb'
  accessCodeEncrypted: string | null
  defaultMaterialId: string | null
  materialSource: 'auto' | 'manual' | 'profile' | null
  nozzleDiameter: number
  settings: PrintSettings
  slots?: PrinterSlot[]
  /** Manual corrections for AMS slots (telemetry values stay intact until reset). */
  amsSlotOverrides?: PrinterSlot[]
  /** Per material + nozzle calibration results: key "materialId@nozzle" → settings subset. */
  calibrations?: Record<string, Partial<PrintSettings>>
  virtual?: boolean
  amsType?: 'ams_lite' | 'ams' | null
  createdAt: string
  lastSeenAt: string | null
}

interface DeviceStore {
  schemaVersion: 2
  devices: StoredDevice[]
}

interface DeviceRuntime {
  client: BambuLanClient | null
  telemetry: PrinterTelemetry | null
  filaments: DeviceFilament[]
  connection: PrinterDevice['connection']
  message: string | null
}

export class DeviceError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

export class DeviceManager {
  private storePath: string
  private devices: StoredDevice[] = []
  private runtime = new Map<string, DeviceRuntime>()
  private ephemeralCodes = new Map<string, string>()
  private lastDiscovery: DeviceDiscoveryResult | null = null
  private listeners: Array<(devices: PrinterDevice[]) => void> = []
  private reconnectTimers = new Map<string, NodeJS.Timeout>()
  private reconnectAttempts = new Map<string, number>()

  constructor(
    userDataRoot: string,
    private readonly secure: SecureStore,
    private readonly profiles: ProfileRepository,
    private readonly resolveMaterial?: (filamentCode: string) => string | null,
    private readonly defaultSettings?: () => PrintSettings
  ) {
    this.storePath = join(userDataRoot, 'devices.json')
  }

  private settingsDefaults(): PrintSettings {
    const base = this.defaultSettings?.() ?? DEFAULT_PRINT_SETTINGS
    return { ...DEFAULT_PRINT_SETTINGS, ...base, nozzleDiameter: base.nozzleDiameter ?? 0.4 }
  }

  async initialize(): Promise<PrinterDevice[]> {
    await this.load()

    // Older builds seeded one placeholder device per supported profile.
    // Those entries look like real printers in the UI, so remove them.
    const beforeCleanup = this.devices.length
    this.devices = this.devices.filter((device) => !(device.source === 'profile' && !device.host && !device.serial && !device.accessCodeEncrypted))
    if (this.devices.length !== beforeCleanup) await this.persist()

    // Tests still need deterministic printer tiles; production starts clean.
    if (this.devices.length === 0 && process.env.DSH_3DPRINT_SEED_PROFILE_DEVICES === '1') {
      for (const printer of PRINTERS) {
        this.devices.push({
          id: printer.id,
          name: printer.name,
          profileId: printer.id,
          manufacturer: printer.vendor,
          model: printer.name,
          serial: null,
          host: null,
          source: 'profile',
          accessCodeEncrypted: null,
          defaultMaterialId: null,
          materialSource: null,
          nozzleDiameter: printer.nozzleDiameter,
          settings: { ...this.settingsDefaults(), nozzleDiameter: printer.nozzleDiameter, extruderType: printer.extruderType ?? 'direct' },
          slots: process.env.DSH_3DPRINT_SEED_AMS_SLOTS === '1' && printer.id === 'bambu-a1'
            ? ['#FFFFFF', '#E53935', '#1E88E5', '#FDD835'].map((color, index) => ({
                id: `seed-ams-${index + 1}`,
                index,
                label: `AMS ${index + 1}`,
                materialId: 'bambu-pla-basic-blue',
                type: 'PLA',
                color,
                colorName: `Цвет ${index + 1}`,
                remainingPercent: 100,
                status: 'loaded' as const,
                source: 'ams' as const
              }))
            : undefined,
          createdAt: new Date().toISOString(),
          lastSeenAt: null
        })
      }
      await this.persist()
    }
    let migrated = false
    for (const device of this.devices) {
      const profile = device.profileId ? PRINTERS.find((item) => item.id === device.profileId) : null
      const fallbackNozzle = Number(device.settings?.nozzleDiameter ?? profile?.nozzleDiameter ?? 0.4)
      if (!Number.isFinite(device.nozzleDiameter) || ![0.2, 0.4, 0.6, 0.8].includes(device.nozzleDiameter)) {
        device.nozzleDiameter = [0.2, 0.4, 0.6, 0.8].includes(fallbackNozzle) ? fallbackNozzle : 0.4
        migrated = true
      }
      if (!device.settings || typeof device.settings !== 'object') {
        device.settings = { ...this.settingsDefaults(), nozzleDiameter: device.nozzleDiameter }
        migrated = true
      } else if (device.settings.nozzleDiameter !== device.nozzleDiameter) {
        device.settings = { ...device.settings, nozzleDiameter: device.nozzleDiameter }
        migrated = true
      }
      if (!device.settings.extruderType) {
        device.settings = { ...device.settings, extruderType: profile?.extruderType ?? 'direct' }
        migrated = true
      }
    }
    if (migrated) await this.persist()
    for (const device of this.devices) {
      const hasCode = Boolean(device.accessCodeEncrypted)
      this.runtime.set(device.id, {
        client: null,
        telemetry: null,
        filaments: [],
        connection: device.source === 'profile' ? 'offline' : (hasCode && device.host && device.serial ? 'offline' : 'auth_required'),
        message: device.source === 'profile' ? 'Профиль принтера, устройство ещё не подключено.' : (hasCode ? null : 'Введите код доступа с экрана принтера.')
      })
    }
    return this.list()
  }

  onChange(listener: (devices: PrinterDevice[]) => void): () => void {
    this.listeners.push(listener)
    return () => {
      this.listeners = this.listeners.filter((item) => item !== listener)
    }
  }

  private emitChange(): void {
    const list = this.list()
    for (const listener of this.listeners) {
      try { listener(list) } catch { /* a UI listener must not break the manager */ }
    }
  }

  list(): PrinterDevice[] {
    const order = (device: PrinterDevice): number => {
      if (device.connection === 'online') return 0
      if (device.source !== 'profile') return 1
      if (device.connection === 'auth_required') return 2
      return 3
    }
    return this.devices
      .map((device) => this.publicDevice(device))
      .sort((left, right) => order(left) - order(right) || left.name.localeCompare(right.name, 'ru'))
  }

  get(deviceId: string): PrinterDevice {
    const device = this.devices.find((item) => item.id === deviceId)
    if (!device) throw new DeviceError('device_not_found', 'Принтер не найден в списке устройств.')
    return this.publicDevice(device)
  }

  private stored(deviceId: string): StoredDevice {
    const device = this.devices.find((item) => item.id === deviceId)
    if (!device) throw new DeviceError('device_not_found', 'Принтер не найден в списке устройств.')
    return device
  }

  private runtimeFor(deviceId: string): DeviceRuntime {
    let runtime = this.runtime.get(deviceId)
    if (!runtime) {
      runtime = { client: null, telemetry: null, filaments: [], connection: 'offline', message: null }
      this.runtime.set(deviceId, runtime)
    }
    return runtime
  }

  private publicDevice(device: StoredDevice): PrinterDevice {
    const runtime = this.runtimeFor(device.id)
    const profile = device.profileId ? PRINTERS.find((item) => item.id === device.profileId) : null
    const availability = device.profileId ? this.profiles.printerAvailability(device.profileId) : null
    const notes: string[] = []
    if (!device.profileId) notes.push('Профиль слайсинга для этой модели не поддерживается приложением.')
    if (device.profileId && availability && !availability.ready) notes.push(availability.note || 'Профиль слайсинга недоступен.')
    if (!device.serial) notes.push('Серийный номер устройства неизвестен — LAN-подключение невозможно.')
    if (!device.host) notes.push('IP-адрес устройства неизвестен — подключитесь по сети или добавьте вручную.')
    if (!device.accessCodeEncrypted && !this.ephemeralCodes.has(device.id)) notes.push('Не сохранён код доступа Bambu для LAN-режима.')
    if (device.source === 'profile') notes.push('Это профиль принтера, а не обнаруженное физическое устройство.')
    if (runtime.connection === 'online') notes.push('Камера и RFID-статус доступны только если их передаёт прошивка; приложение не изобретает эти данные.')
    return {
      id: device.id,
      name: device.name,
      profileId: device.profileId,
      manufacturer: device.manufacturer,
      model: device.model,
      serial: device.serial,
      host: device.host,
      source: device.source,
      connection: runtime.connection,
      connectionMessage: runtime.message,
      hasAccessCode: Boolean(device.accessCodeEncrypted || this.ephemeralCodes.has(device.id)),
      capabilities: {
        mqtt: Boolean(device.profileId),
        ftps: Boolean(device.profileId),
        camera: false,
        ams: Boolean(device.virtual) || runtime.filaments.some((filament) => filament.source === 'ams'),
        status: Boolean(device.profileId),
        jobControl: Boolean(device.profileId && runtime.connection === 'online'),
        notes
      },
      telemetry: runtime.telemetry,
      filaments: runtime.filaments,
      slots: this.slotsFor(device, runtime),
      virtual: Boolean(device.virtual),
      amsType: device.amsType ?? (device.virtual ? 'ams_lite' : null),
      defaultMaterialId: device.defaultMaterialId,
      materialSource: device.materialSource ?? null,
      nozzleDiameter: device.nozzleDiameter,
      settings: { ...device.settings, nozzleDiameter: device.nozzleDiameter },
      lastSeenAt: device.lastSeenAt
    }
  }

  private slotsFor(device: StoredDevice, runtime: DeviceRuntime): PrinterSlot[] {
    if (device.virtual && Array.isArray(device.slots)) {
      return device.slots.map((slot, index) => ({ ...slot, index, id: slot.id || `virtual-slot-${index + 1}` }))
    }
    if (Array.isArray(device.slots) && device.slots.length > 0 && runtime.filaments.length === 0) {
      return device.slots.map((slot, index) => ({ ...slot, index, id: slot.id || `stored-slot-${index + 1}` }))
    }
    const ams = runtime.filaments.filter((filament) => filament.source === 'ams')
    const external = runtime.filaments.filter((filament) => filament.source !== 'ams')
    const toSlot = (filament: DeviceFilament, index: number, fallbackLabel: string): PrinterSlot => {
      const type = filament.type?.trim() || null
      const materialId = filament.rawCode ? this.resolveMaterial?.(filament.rawCode) ?? null : null
      const status: PrinterSlot['status'] = type || filament.rawCode
        ? (materialId ? 'loaded' : 'unknown')
        : 'unknown'
      return {
        id: filament.id,
        index,
        label: filament.slot || fallbackLabel,
        materialId,
        type,
        color: filament.color,
        colorName: filament.colorName,
        remainingPercent: filament.remainingPercent,
        status,
        source: filament.source === 'ams' ? 'ams' : 'external',
        rawCode: filament.rawCode ?? null
      }
    }
    if (ams.length > 0) {
      const slots: PrinterSlot[] = Array.from({ length: 4 }, (_, index) => ({
        id: `ams-slot-${index + 1}`,
        index,
        label: `AMS Lite · слот ${index + 1}`,
        materialId: null,
        type: null,
        color: null,
        colorName: null,
        remainingPercent: null,
        status: 'empty',
        source: 'ams',
        rawCode: null
      }))
      for (const filament of ams) {
        const slotIndex = amsSlotIndexFromLabel(filament.slot ?? '') ?? 0
        slots[slotIndex] = toSlot(filament, slotIndex, `AMS Lite · слот ${slotIndex + 1}`)
      }
      const externalSlot = external.map((filament, index) => toSlot(filament, 4 + index, `Внешняя катушка ${index + 1}`))
      return this.applyAmsOverrides(device, this.applyExternalOverrides(device, [...slots, ...externalSlot]))
    }
    return this.applyExternalOverrides(device, external.map((filament, index) => toSlot(filament, index, `Слот ${index + 1}`)))
  }

  private applyExternalOverrides(device: StoredDevice, slots: PrinterSlot[]): PrinterSlot[] {
    const overrides = (device.slots ?? []).filter((slot) => slot.source === 'external')
    if (overrides.length === 0) return slots
    const result = slots.map((slot) => {
      if (slot.source !== 'external') return slot
      const override = overrides.find((item) => item.index === slot.index || item.id === slot.id)
      if (!override) return slot
      return {
        ...slot,
        materialId: override.materialId ?? slot.materialId,
        type: override.type ?? slot.type,
        color: override.color ?? slot.color,
        colorName: override.colorName ?? slot.colorName,
        status: override.status ?? slot.status
      }
    })
    for (const override of overrides) {
      if (!result.some((slot) => slot.source === 'external' && (slot.index === override.index || slot.id === override.id))) {
        result.push({ ...override, source: 'external' })
      }
    }
    return result
  }

  /** Apply the user's manual AMS corrections on top of live telemetry. */
  private applyAmsOverrides(device: StoredDevice, slots: PrinterSlot[]): PrinterSlot[] {
    const overrides = device.amsSlotOverrides ?? []
    if (overrides.length === 0) return slots
    return slots.map((slot) => {
      if (slot.source !== 'ams') return slot
      const override = overrides.find((item) => item.index === slot.index)
      if (!override) return slot
      return {
        ...slot,
        materialId: override.materialId ?? null,
        type: override.type ?? null,
        color: override.color ?? slot.color,
        colorName: override.colorName ?? null,
        status: override.status === 'loaded' ? 'loaded' : override.status === 'empty' ? 'empty' : 'unknown'
      }
    })
  }

  async addVirtualAmsDevice(): Promise<PrinterDevice> {
    const profile = PRINTERS.find((item) => item.id === 'bambu-a1')
    if (!profile) throw new DeviceError('printer_profile_unsupported', 'Профиль Bambu Lab A1 не найден.')
    const existing = this.devices.find((item) => item.virtual)
    if (existing) return this.get(existing.id)
    const samples = MATERIALS.filter((material) => material.type !== 'Custom').slice(0, 4)
    const slots: PrinterSlot[] = Array.from({ length: 4 }, (_, index) => {
      const material = samples[index]
      return {
        id: `virtual-ams-slot-${index + 1}`,
        index,
        label: `AMS Lite · слот ${index + 1}`,
        materialId: material?.id ?? null,
        type: material?.type ?? null,
        color: material?.color ?? null,
        colorName: material?.colorName ?? null,
        remainingPercent: index === 3 ? null : 82 - index * 14,
        status: material ? 'loaded' : 'empty',
        source: 'manual',
        rawCode: material?.filamentId ?? null
      }
    })
    const id = `virtual-ams-${randomUUID()}`
    const device: StoredDevice = {
      id,
      name: 'Виртуальный A1 · AMS Lite',
      profileId: profile.id,
      manufacturer: profile.vendor,
      model: profile.name,
      serial: 'VIRTUAL-AMS-LITE',
      host: null,
      source: 'manual',
      accessCodeEncrypted: null,
      defaultMaterialId: slots[0].materialId,
      materialSource: 'manual',
      nozzleDiameter: profile.nozzleDiameter,
      settings: { ...this.settingsDefaults(), nozzleDiameter: profile.nozzleDiameter, extruderType: profile.extruderType ?? 'direct' },
      slots,
      virtual: true,
      amsType: 'ams_lite',
      createdAt: new Date().toISOString(),
      lastSeenAt: null
    }
    this.devices.push(device)
    this.runtime.set(id, {
      client: null,
      telemetry: null,
      filaments: [],
      connection: 'offline',
      message: 'Виртуальный AMS Lite для проверки интерфейса и сопоставления. Физическая печать запрещена.'
    })
    await this.persist()
    this.emitChange()
    return this.get(id)
  }

  async updateDeviceSlots(deviceId: string, slots: PrinterSlot[]): Promise<PrinterDevice> {
    const device = this.stored(deviceId)
    if (!device.virtual) throw new DeviceError('virtual_required', 'Ручное назначение слотов доступно только для виртуального AMS-устройства.')
    device.slots = slots.slice(0, 8).map((slot, index) => ({
      id: String(slot.id || `virtual-slot-${index + 1}`),
      index,
      label: String(slot.label || `AMS Lite · слот ${index + 1}`).slice(0, 80),
      materialId: slot.materialId || null,
      type: slot.type || null,
      color: slot.color || null,
      colorName: slot.colorName || null,
      remainingPercent: slot.remainingPercent ?? null,
      status: slot.status === 'empty' ? 'empty' : slot.materialId ? 'loaded' : 'unknown',
      source: slot.source === 'ams' ? 'ams' : 'manual',
      rawCode: slot.rawCode ?? null
    }))
    await this.persist()
    this.emitChange()
    return this.get(deviceId)
  }

  async updateExternalSlots(deviceId: string, slots: PrinterSlot[]): Promise<PrinterDevice> {
    const device = this.stored(deviceId)
    if (device.virtual) throw new DeviceError('external_only', 'Для виртуального AMS используйте updateDeviceSlots.')
    const external = slots
      .filter((slot) => slot.source === 'external')
      .slice(0, 4)
      .map((slot, index) => ({
        id: String(slot.id || `external-slot-${index + 1}`),
        index: slot.index ?? index,
        label: String(slot.label || `Внешняя катушка ${index + 1}`).slice(0, 80),
        materialId: slot.materialId || null,
        type: slot.type || null,
        color: slot.color || null,
        colorName: slot.colorName || null,
        remainingPercent: slot.remainingPercent ?? null,
        status: slot.materialId || slot.type ? 'loaded' as const : 'empty' as const,
        source: 'external' as const,
        rawCode: slot.rawCode ?? null
      }))
    const preserved = (device.slots ?? []).filter((slot) => slot.source !== 'external')
    device.slots = [...preserved, ...external]
    await this.persist()
    this.emitChange()
    return this.get(deviceId)
  }

  /**
   * Save manual corrections for AMS slots (material / colour) on top of the
   * printer telemetry. An empty array resets the overrides back to telemetry.
   */
  async updateAmsSlotOverrides(deviceId: string, slots: PrinterSlot[]): Promise<PrinterDevice> {
    const device = this.stored(deviceId)
    if (device.virtual) throw new DeviceError('virtual_ams_manual', 'Для виртуального AMS используйте updateDeviceSlots.')
    const overrides = slots
      .filter((slot) => slot.source === 'ams')
      .slice(0, 4)
      .map((slot) => ({
        id: String(slot.id || `ams-slot-${Number(slot.index) + 1}`),
        index: Number.isFinite(Number(slot.index)) ? Math.max(0, Math.min(3, Number(slot.index))) : 0,
        label: String(slot.label || '').slice(0, 80),
        materialId: slot.materialId || null,
        type: slot.type || null,
        color: slot.color || null,
        colorName: slot.colorName || null,
        remainingPercent: slot.remainingPercent ?? null,
        status: slot.status === 'loaded' ? 'loaded' as const : slot.status === 'empty' ? 'empty' as const : 'unknown' as const,
        source: 'ams' as const,
        rawCode: slot.rawCode ?? null
      }))
    if (overrides.length === 0) delete device.amsSlotOverrides
    else {
      // The dialog sends only the slots the user changed — keep the earlier overrides.
      const merged = new Map((device.amsSlotOverrides ?? []).map((item) => [item.index, item]))
      for (const override of overrides) merged.set(override.index, override)
      device.amsSlotOverrides = [...merged.values()].sort((left, right) => left.index - right.index)
    }
    await this.persist()
    this.emitChange()
    // The printer keeps its own AMS colour data (RFID / old values). Send the
    // colours the user set in the app to the printer (the same
    // ams_filament_setting command Bambu Studio sends) — otherwise the firmware
    // may ignore the AMS mapping because the slot colour doesn't match.
    const client = this.client(deviceId)
    if (client && overrides.length > 0) {
      for (const override of overrides) {
        if (!override.color || override.status !== 'loaded') continue
        const match = /^#?([0-9a-f]{6})$/i.exec(override.color.trim())
        if (!match) continue
        const material = override.materialId ? MATERIALS.find((item) => item.id === override.materialId) : undefined
        try {
          await client.setAmsFilamentSetting({
            amsId: Math.floor(override.index / 4),
            slotId: override.index % 4,
            trayInfoIdx: override.rawCode || 'GFG00',
            trayType: override.type || material?.type || 'PETG',
            trayColor: `${match[1]}FF`.toUpperCase(),
            nozzleTempMin: material?.nozzleMin ?? 190,
            nozzleTempMax: material?.nozzleMax ?? 250
          })
        } catch {
          // Printer offline: the override is saved and stays local; nothing else to do here.
        }
      }
    }
    return this.get(deviceId)
  }

  /**
   * Calibration results are remembered per printer, material and nozzle
   * diameter: a different spool of the same material reuses them, another
   * material or nozzle keeps its own record.
   */
  async recordMaterialCalibration(deviceId: string, materialId: string, nozzleDiameter: number, patch: Partial<PrintSettings>): Promise<void> {
    const device = this.stored(deviceId)
    const key = calibrationKey(materialId, nozzleDiameter)
    device.calibrations = {
      ...(device.calibrations ?? {}),
      [key]: { ...(device.calibrations?.[key] ?? {}), ...patch }
    }
    await this.persist()
    this.emitChange()
  }

  materialCalibration(deviceId: string, materialId: string, nozzleDiameter: number): Partial<PrintSettings> | null {
    const device = this.devices.find((item) => item.id === deviceId)
    return device?.calibrations?.[calibrationKey(materialId, nozzleDiameter)] ?? null
  }

  private async load(): Promise<void> {
    try {
      const store = JSON.parse(await readFile(this.storePath, 'utf8')) as DeviceStore
      if ((Number((store as any)?.schemaVersion) === 1 || Number((store as any)?.schemaVersion) === 2) && Array.isArray(store.devices)) {
        this.devices = store.devices.filter((item) => item && typeof item.id === 'string')
      }
    } catch {
      this.devices = []
    }
  }

  private persistQueue: Promise<void> = Promise.resolve()

  private persist(): Promise<void> {
    // Serialise writes: concurrent updateDevice() calls used to race on
    // devices.json → Windows rename() failed with EPERM.
    const run = this.persistQueue.then(() => this.writeStore())
    this.persistQueue = run.catch(() => undefined)
    return run
  }

  private async writeStore(): Promise<void> {
    const store: DeviceStore = { schemaVersion: 2, devices: this.devices }
    await mkdir(dirname(this.storePath), { recursive: true })
    const temp = `${this.storePath}.${Date.now()}.tmp`
    await writeFile(temp, JSON.stringify(store, null, 2), 'utf8')
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(temp, this.storePath)
        return
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        // Windows: antivirus/indexer can briefly lock the destination file.
        if (attempt >= 5 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw error
        await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)))
      }
    }
  }

  private async setAccessCode(device: StoredDevice, code: string): Promise<void> {
    const clean = String(code || '').trim()
    if (!clean) {
      device.accessCodeEncrypted = null
      this.ephemeralCodes.delete(device.id)
      return
    }
    if (clean.length < 4 || clean.length > 64 || /[\r\n]/.test(clean)) {
      throw new DeviceError('access_code_invalid', 'Код доступа должен быть одной строкой длиной 4–64 символа.')
    }
    if (this.secure.available()) {
      device.accessCodeEncrypted = this.secure.encrypt(clean)
      this.ephemeralCodes.delete(device.id)
    } else {
      device.accessCodeEncrypted = null
      this.ephemeralCodes.set(device.id, clean)
    }
  }

  accessCode(deviceId: string): string | null {
    const device = this.stored(deviceId)
    const ephemeral = this.ephemeralCodes.get(deviceId)
    if (ephemeral) return ephemeral
    if (!device.accessCodeEncrypted) return null
    try {
      return this.secure.decrypt(device.accessCodeEncrypted)
    } catch {
      return null
    }
  }

  async updateDevice(deviceId: string, patch: { name?: string; defaultMaterialId?: string | null; accessCode?: string; nozzleDiameter?: number; settings?: Partial<PrintSettings> }): Promise<PrinterDevice> {
    const device = this.stored(deviceId)
    if (patch.name !== undefined) {
      const name = patch.name.trim().slice(0, 80)
      if (!name) throw new DeviceError('device_name_invalid', 'Имя принтера не может быть пустым.')
      device.name = name
    }
    if (patch.defaultMaterialId !== undefined) {
      device.defaultMaterialId = patch.defaultMaterialId || null
      device.materialSource = device.defaultMaterialId ? 'manual' : null
    }
    if (patch.accessCode !== undefined) {
      await this.setAccessCode(device, patch.accessCode)
      const runtime = this.runtimeFor(deviceId)
      if (runtime.connection === 'auth_required') {
        runtime.connection = 'offline'
        runtime.message = 'Код доступа сохранён. Подключитесь к принтеру.'
      }
    }
    if (patch.nozzleDiameter !== undefined || patch.settings !== undefined) {
      const nozzle = Number(patch.nozzleDiameter ?? patch.settings?.nozzleDiameter ?? device.nozzleDiameter)
      if (![0.2, 0.4, 0.6, 0.8].includes(nozzle)) throw new DeviceError('nozzle_invalid', 'Сопло должно быть 0.2, 0.4, 0.6 или 0.8 мм.')
      device.nozzleDiameter = nozzle
      device.settings = this.normalizeSettings(device.settings, { ...(patch.settings ?? {}), nozzleDiameter: nozzle })
    }
    await this.persist()
    this.emitChange()
    return this.get(deviceId)
  }

  private normalizeSettings(base: PrintSettings, patch: Partial<PrintSettings>): PrintSettings {
    const next: PrintSettings = { ...base, ...patch, nozzleDiameter: Number(patch.nozzleDiameter ?? base.nozzleDiameter ?? 0.4) }
    const range = (key: keyof PrintSettings, min: number, max: number, label: string): void => {
      const value = Number(next[key])
      if (!Number.isFinite(value) || value < min || value > max) throw new DeviceError('settings_invalid', `${label} должно быть от ${min} до ${max}.`)
      ;(next as any)[key] = value
    }
    if (![0.2, 0.4, 0.6, 0.8].includes(next.nozzleDiameter ?? 0)) throw new DeviceError('nozzle_invalid', 'Сопло должно быть 0.2, 0.4, 0.6 или 0.8 мм.')
    range('layerHeight', 0.04, 0.6, 'Высота слоя')
    if (next.initialLayerHeight != null) range('initialLayerHeight', 0.04, 1, 'Высота первого слоя')
    range('infillPercent', 0, 100, 'Заполнение')
    range('walls', 1, 8, 'Количество стенок')
    range('speedMmS', 10, 500, 'Скорость')
    range('brimWidth', 0, 20, 'Кайма')
    if (next.nozzleTemp != null) range('nozzleTemp', 150, 350, 'Температура сопла')
    if (next.bedTemp != null) range('bedTemp', 0, 120, 'Температура стола')
    if (next.flowRatio != null) range('flowRatio', 0.5, 1.5, 'Flow Ratio')
    if (next.pressureAdvance != null) range('pressureAdvance', 0, 2, 'Pressure Advance')
    if (next.maxVolumetricSpeed != null) range('maxVolumetricSpeed', 1, 100, 'Максимальный объёмный поток')
    if (next.retractionLength != null) range('retractionLength', 0, 15, 'Длина ретракта')
    if (next.flushMultiplier != null && (!Number.isFinite(next.flushMultiplier) || next.flushMultiplier < 0 || next.flushMultiplier > 3)) {
      throw new DeviceError('settings_invalid', 'Множитель очистки должен быть от 0 до 3.')
    }
    if (next.flushVolumesMatrix != null) {
      const matrix = next.flushVolumesMatrix
      const n = Array.isArray(matrix) ? Math.round(Math.sqrt(matrix.length)) : 0
      if (!Array.isArray(matrix) || n < 2 || n * n !== matrix.length || matrix.some((value) => typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 2000)) {
        throw new DeviceError('settings_invalid', 'Матрица объёмов очистки должна быть квадратной таблицей чисел от 0 до 2000 мм³.')
      }
    }
    if (!['off', 'tree', 'normal'].includes(next.supports)) throw new DeviceError('settings_invalid', 'Неизвестный режим поддержек.')
    return next
  }

  async addManual(input: DeviceManualInput): Promise<PrinterDevice> {
    const profile = PRINTERS.find((item) => item.id === input.profileId)
    if (!profile) throw new DeviceError('printer_profile_unsupported', 'Выбранный профиль принтера не поддерживается.')
    const host = normalizeHost(input.host)
    if (!host) throw new DeviceError('host_invalid', 'Укажите IPv4-адрес принтера в локальной сети.')
    if (!isPrivateIpv4(host)) throw new DeviceError('host_not_local', 'Bambu LAN поддерживает только локальные IPv4-адреса (10.x, 172.16–31.x, 192.168.x). Публичные адреса не используются.')
    const serial = String(input.serial || '').trim()
    if (!/^[A-Za-z0-9._-]{1,128}$/.test(serial)) throw new DeviceError('serial_invalid', 'Серийный номер содержит недопустимые символы.')
    const name = String(input.name || profile.name).trim().slice(0, 80)
    if (!name) throw new DeviceError('device_name_invalid', 'Укажите имя принтера.')
    if (this.devices.some((item) => item.serial === serial)) throw new DeviceError('device_duplicate', 'Принтер с таким серийным номером уже добавлен.')
    const id = `device-${randomUUID()}`
    const device: StoredDevice = {
      id,
      name,
      profileId: profile.id,
      manufacturer: profile.vendor,
      model: profile.name,
      serial,
      host,
      source: 'manual',
      accessCodeEncrypted: null,
      defaultMaterialId: null,
      materialSource: null,
      nozzleDiameter: 0.4,
      settings: { ...this.settingsDefaults(), nozzleDiameter: 0.4 },
      createdAt: new Date().toISOString(),
      lastSeenAt: null
    }
    await this.setAccessCode(device, input.accessCode)
    this.devices.push(device)
    this.runtime.set(id, {
      client: null,
      telemetry: null,
      filaments: [],
      connection: device.accessCodeEncrypted || this.ephemeralCodes.has(id) ? 'offline' : 'auth_required',
      message: 'Устройство добавлено вручную.'
    })
    await this.persist()
    this.emitChange()
    return this.get(id)
  }

  async addDiscovered(input: { candidateId: string; name?: string; accessCode: string }): Promise<PrinterDevice> {
    const candidates = this.lastDiscovery?.devices ?? []
    const candidate = candidates.find((item) => item.candidateId === input.candidateId)
    if (!candidate) throw new DeviceError('candidate_not_found', 'Устройство не найдено в результате последнего сканирования. Повторите поиск.')
    let device = this.devices.find((item) => item.serial && item.serial === candidate.serial) ||
      this.devices.find((item) => item.host && item.host === candidate.host && item.source !== 'profile')
    if (!device) {
      if (!candidate.host || !candidate.serial) throw new DeviceError('candidate_incomplete', 'SSDP не сообщил IP или серийный номер. Добавьте принтер вручную.')
      device = {
        id: `device-${randomUUID()}`,
        name: String(input.name || candidate.name || candidate.model).slice(0, 80),
        profileId: candidate.profileId,
        manufacturer: candidate.manufacturer,
        model: candidate.model,
        serial: candidate.serial,
        host: candidate.host,
        source: 'auto',
        accessCodeEncrypted: null,
        defaultMaterialId: null,
        materialSource: null,
      nozzleDiameter: 0.4,
      settings: { ...this.settingsDefaults(), nozzleDiameter: 0.4 },
        createdAt: new Date().toISOString(),
        lastSeenAt: new Date().toISOString()
      }
      this.devices.push(device)
      this.runtime.set(device.id, {
        client: null, telemetry: null, filaments: [], connection: 'auth_required', message: 'Обнаружен по SSDP.'
      })
    }
    if (!device) throw new DeviceError('candidate_incomplete', 'Не удалось подготовить устройство.')
    if (input.name && input.name.trim()) device.name = input.name.trim().slice(0, 80)
    if (candidate.host) device.host = candidate.host
    if (candidate.serial) device.serial = candidate.serial
    if (candidate.profileId) device.profileId = candidate.profileId
    device.source = device.source === 'profile' ? 'auto' : device.source
    await this.setAccessCode(device, input.accessCode)
    await this.persist()
    this.emitChange()
    return this.get(device.id)
  }

  async remove(deviceId: string): Promise<void> {
    const device = this.stored(deviceId)
    if (this.devices.length <= 1) throw new DeviceError('last_device', 'Нельзя удалить единственное устройство.')
    await this.disconnect(deviceId).catch(() => undefined)
    this.devices = this.devices.filter((item) => item.id !== device.id)
    this.runtime.delete(deviceId)
    this.ephemeralCodes.delete(deviceId)
    await this.persist()
    this.emitChange()
  }

  async discover(timeoutMs = 5000): Promise<DeviceDiscoveryResult> {
    let scan = await discoverBambuPrinters(timeoutMs)
    // Startup discovery is intentionally automatic; a user click during that
    // window must wait for the real result instead of showing a fake empty
    // "already running" scan.
    for (let attempt = 0; attempt < 20 && scan.status === 'discovery_in_progress'; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 500))
      scan = await discoverBambuPrinters(1000)
      if (scan.status !== 'discovery_in_progress') break
    }
    const discovered: DiscoveredDevice[] = []
    for (const found of scan.devices) {
      let device = found.serial
        ? this.devices.find((item) => item.serial === found.serial)
        : this.devices.find((item) => item.host === found.host)
      if (!device && found.profileId) {
        const emptyProfile = this.devices.find((item) => item.profileId === found.profileId && !item.serial && item.source === 'profile')
        if (emptyProfile) {
          device = emptyProfile
          device.source = 'auto'
        }
      }
      if (!device) {
        device = {
          id: `device-${randomUUID()}`,
          name: found.name || found.model,
          profileId: found.profileId,
          manufacturer: found.manufacturer,
          model: found.model,
          serial: found.serial,
          host: found.host,
          source: 'auto',
          accessCodeEncrypted: null,
          defaultMaterialId: null,
          materialSource: null,
      nozzleDiameter: 0.4,
      settings: { ...this.settingsDefaults(), nozzleDiameter: 0.4 },
          createdAt: new Date().toISOString(),
          lastSeenAt: new Date().toISOString()
        }
        this.devices.push(device)
        this.runtime.set(device.id, {
          client: null, telemetry: null, filaments: [],
          connection: device.accessCodeEncrypted || this.ephemeralCodes.has(device.id) ? 'offline' : 'auth_required',
          message: 'Обнаружен в локальной сети. Укажите код доступа с экрана принтера.'
        })
      }
      device.host = found.host ?? device.host
      device.serial = found.serial ?? device.serial
      device.model = found.model
      device.manufacturer = found.manufacturer
      if (found.name) device.name = found.name
      if (found.profileId) device.profileId = found.profileId
      device.lastSeenAt = new Date().toISOString()
      const runtime = this.runtimeFor(device.id)
      if (runtime.connection !== 'online') {
        runtime.connection = this.accessCode(device.id) ? 'offline' : 'auth_required'
        runtime.message = this.accessCode(device.id)
          ? 'Принтер обнаружен. Подключитесь для чтения состояния.'
          : 'Принтер обнаружен. Введите код доступа с экрана принтера.'
      }
      discovered.push({
        candidateId: device.id,
        manufacturer: found.manufacturer,
        model: found.model,
        modelCode: found.modelCode,
        serial: found.serial,
        host: found.host,
        name: device.name,
        source: 'ssdp',
        profileId: found.profileId,
        alreadyAdded: true,
        requiresAccessCode: !this.accessCode(device.id),
        notes: found.notes
      })
    }
    const usb = await this.usbCandidates()
    discovered.push(...usb)
    this.lastDiscovery = {
      status: scan.status,
      scannedAt: new Date().toISOString(),
      devices: discovered,
      limitations: [
        ...scan.limitations,
        ...(usb.length > 0 ? ['USB-устройства определены по PnP, но протокол 3D-принтера по USB не подтверждён. Не угадываем модель — добавьте устройство вручную, если производитель поддерживает LAN/API.'] : []),
        'Автоматически обнаружены только Bambu Lab в LAN (SSDP/MQTT/FTPS). Принтеры других производителей можно добавить вручную, если для них есть профиль печати; сетевой протокол зависит от производителя.'
      ],
      interfaces: scan.interfaces
    }
    if (scan.devices.length > 0) await this.persist()
    this.emitChange()
    return this.lastDiscovery
  }

  private async usbCandidates(): Promise<DiscoveredDevice[]> {
    try {
      const { stdout } = await execFileAsync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        "Get-CimInstance Win32_PnPEntity | Where-Object { $_.Name -match '3D|Printer|CH340|CP210|FTDI|USB Serial' } | Select-Object Name,Manufacturer,DeviceID,Status | ConvertTo-Json -Compress"
      ], { timeout: 4000, windowsHide: true })
      const raw = stdout.trim()
      if (!raw) return []
      const data = JSON.parse(raw)
      const items = Array.isArray(data) ? data : [data]
      return items.slice(0, 20).map((item: any, index: number) => ({
        candidateId: `usb:${index}:${String(item.DeviceID || item.Name || '').slice(-24)}`,
        manufacturer: String(item.Manufacturer || 'Неизвестно'),
        model: String(item.Name || 'USB-устройство'),
        modelCode: null,
        serial: item.DeviceID ? String(item.DeviceID).slice(0, 128) : null,
        host: null,
        name: String(item.Name || 'USB-устройство'),
        source: 'usb' as const,
        profileId: null,
        alreadyAdded: false,
        requiresAccessCode: false,
        notes: ['USB-устройство найдено через Windows PnP. Протокол принтера не подтверждён; автоматическое управление не включено.']
      }))
    } catch {
      return []
    }
  }

  async connect(deviceId: string): Promise<PrinterDevice> {
    const device = this.stored(deviceId)
    const runtime = this.runtimeFor(deviceId)
    if (!device.profileId) throw new DeviceError('device_unsupported', 'Для этой модели нет поддерживаемого профиля и сетевого протокола.')
    if (!device.host) throw new DeviceError('host_missing', 'Не указан IP-адрес принтера. Добавьте устройство вручную или повторите поиск.')
    if (!isPrivateIpv4(device.host)) throw new DeviceError('host_not_local', 'Bambu LAN работает только с локальными IPv4-адресами. Публичный адрес отклонён.')
    if (!device.serial) throw new DeviceError('serial_missing', 'Не указан серийный номер принтера. Он нужен для LAN-подключения Bambu.')
    const code = this.accessCode(deviceId)
    if (!code) {
      runtime.connection = 'auth_required'
      runtime.message = 'Введите код доступа с экрана принтера.'
      this.emitChange()
      throw new DeviceError('access_code_missing', 'Не указан код доступа Bambu. Введите его в карточке принтера.')
    }
    runtime.connection = 'connecting'
    runtime.message = 'Проверяю доступность MQTT-порта принтера…'
    this.emitChange()
    try {
      await preflightTcp(device.host, 8883, 3500)
    } catch {
      runtime.connection = 'error'
      runtime.message = `Принтер ${device.host} не отвечает на TCP 8883. Проверьте питание, LAN-режим и firewall.`
      this.emitChange()
      throw new DeviceError('device_network_unreachable', runtime.message)
    }
    if (runtime.client) {
      await runtime.client.disconnect().catch(() => undefined)
      runtime.client = null
    }
    runtime.connection = 'connecting'
    runtime.message = 'Подключение к принтеру…'
    this.emitChange()
    const client = new BambuLanClient({
      host: device.host,
      serial: device.serial,
      accessCode: code,
      onConnection: (state, message) => {
        const active = this.runtimeFor(deviceId)
        active.connection = state
        active.message = message
        if (state === 'online') {
          this.reconnectAttempts.delete(deviceId)
          device.lastSeenAt = new Date().toISOString()
          void this.persist().catch(() => undefined)
        }
        if (state === 'error') this.scheduleReconnect(deviceId)
        this.emitChange()
      },
      onTelemetry: (telemetry) => {
        const active = this.runtimeFor(deviceId)
        active.telemetry = telemetry
        active.filaments = client.filaments
        active.connection = 'online'
        active.message = null
        if (!device.defaultMaterialId && device.profileId && this.resolveMaterial) {
          for (const filament of client.filaments) {
            if (!filament.rawCode) continue
            const materialId = this.resolveMaterial(filament.rawCode)
            if (!materialId) continue
            const availability = this.profiles.materialAvailability(materialId, device.profileId)
            if (!availability.ready) continue
            device.defaultMaterialId = materialId
            device.materialSource = 'auto'
            void this.persist().catch(() => undefined)
            break
          }
        }
        device.lastSeenAt = new Date().toISOString()
        this.emitChange()
      }
    })
    runtime.client = client
    try {
      const telemetry = await Promise.race([
        client.connect(10_000),
        new Promise<never>((_, reject) => {
          setTimeout(() => reject(new DeviceError('device_connect_timeout', 'Принтер открыл порт, но не завершил MQTT-подключение за 15 секунд.')), 15_000)
        })
      ])
      runtime.connection = 'online'
      runtime.telemetry = telemetry
      runtime.filaments = client.filaments
      runtime.message = null
      device.lastSeenAt = new Date().toISOString()
      await this.persist()
      this.emitChange()
      return this.get(deviceId)
    } catch (error) {
      if (runtime.client) {
        void runtime.client.disconnect().catch(() => undefined)
        runtime.client = null
      }
      runtime.connection = classifyDeviceError(error)
      runtime.message = error instanceof Error ? error.message : String(error)
      this.emitChange()
      throw new DeviceError('device_connect_failed', runtime.message || 'Не удалось подключиться к принтеру.')
    }
  }

  /**
   * MQTT can drop during a long print (router reboot, Wi-Fi hiccup, sleep).
   * Without this the app stayed in `error` forever with frozen telemetry
   * showing "Печать идёт 37%" after the print was already finished.
   */
  private scheduleReconnect(deviceId: string): void {
    if (this.reconnectTimers.has(deviceId)) return
    const attempt = (this.reconnectAttempts.get(deviceId) ?? 0) + 1
    this.reconnectAttempts.set(deviceId, attempt)
    const delay = Math.min(30_000, 2_000 * attempt)
    const timer = setTimeout(() => {
      this.reconnectTimers.delete(deviceId)
      const runtime = this.runtimeFor(deviceId)
      if (runtime.connection === 'online' || runtime.connection === 'connecting') return
      void this.connect(deviceId).catch(() => this.scheduleReconnect(deviceId))
    }, delay)
    timer.unref?.()
    this.reconnectTimers.set(deviceId, timer)
  }

  async disconnect(deviceId: string): Promise<PrinterDevice> {
    const stored = this.stored(deviceId)
    const runtime = this.runtimeFor(deviceId)
    const pendingReconnect = this.reconnectTimers.get(deviceId)
    if (pendingReconnect) {
      clearTimeout(pendingReconnect)
      this.reconnectTimers.delete(deviceId)
    }
    this.reconnectAttempts.delete(deviceId)
    if (runtime.client) {
      await runtime.client.disconnect().catch(() => undefined)
      runtime.client = null
    }
    runtime.connection = 'offline'
    runtime.message = 'Отключено пользователем.'
    runtime.telemetry = runtime.telemetry ? { ...runtime.telemetry, freshness: 'stale' } : null
    this.emitChange()
    return this.get(stored.id)
  }

  /** Test hook: simulate a sudden MQTT connection loss (not a manual disconnect). */
  debugDropConnection(deviceId: string): boolean {
    const runtime = this.runtimeFor(deviceId)
    return runtime.client?.debugDropTransport() ?? false
  }

  async refreshAll(): Promise<PrinterDevice[]> {
    for (const device of this.devices) {
      const runtime = this.runtimeFor(device.id)
      if (!runtime.client) continue
      try {
        const telemetry = await runtime.client.requestStatus(8_000)
        runtime.telemetry = telemetry
        runtime.filaments = runtime.client.filaments
        runtime.connection = 'online'
        runtime.message = null
        device.lastSeenAt = new Date().toISOString()
      } catch (error) {
        runtime.connection = classifyDeviceError(error)
        runtime.message = error instanceof Error ? error.message : String(error)
        if (runtime.connection === 'error') this.scheduleReconnect(device.id)
      }
    }
    await this.persist().catch(() => undefined)
    this.emitChange()
    return this.list()
  }

  async autoConnectConfigured(): Promise<void> {
    const candidates = this.devices.filter((device) => device.source !== 'profile' && device.host && device.serial && this.accessCode(device.id))
    for (const device of candidates) {
      try { await this.connect(device.id) } catch { /* each device reports its own state */ }
    }
  }

  async waitForPrintStart(deviceId: string, previousState: string | null, timeoutMs = 22_000): Promise<{ started: boolean; state: string | null; telemetry: PrinterTelemetry | null }> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const telemetry = this.runtimeFor(deviceId).telemetry
      const state = telemetry?.gcodeState?.toUpperCase() ?? null
      if (state && state !== previousState && ['PREPARE', 'RUNNING', 'PAUSE'].includes(state)) {
        return { started: true, state, telemetry }
      }
      await new Promise((resolve) => setTimeout(resolve, 1000))
    }
    return { started: false, state: this.runtimeFor(deviceId).telemetry?.gcodeState?.toUpperCase() ?? null, telemetry: this.runtimeFor(deviceId).telemetry }
  }

  client(deviceId: string): BambuLanClient | null {
    return this.runtimeFor(deviceId).client
  }

  async upload(deviceId: string, localPath: string, remoteName: string): Promise<{ remoteName: string; size: number; sha256: string }> {
    const client = this.client(deviceId)
    if (!client) throw new DeviceError('device_not_connected', 'Принтер не подключён. Подключитесь по LAN перед отправкой.')
    return await client.uploadFile(localPath, sanitizeBambuRemoteName(remoteName))
  }

  async startPrint(deviceId: string, remoteName: string, options: { useAms?: boolean; amsMapping?: number[]; filamentColors?: string[] } = {}): Promise<void> {
    const client = this.client(deviceId)
    if (!client) throw new DeviceError('device_not_connected', 'Принтер не подключён. Запуск невозможен.')
    const device = this.get(deviceId)
    const amsMappingInfo = options.amsMapping?.map((slot, index) => {
      const slotInfo = device.slots.find((item) => item.index === slot && item.source === 'ams')
      return {
        ams: slot,
        targetColor: slotInfo?.color ?? '',
        sourceColor: options.filamentColors?.[index] ?? '',
        filamentType: slotInfo?.type ?? '',
        filamentId: slotInfo?.rawCode ?? ''
      }
    })
    await client.startPrint(remoteName, { useAms: options.useAms, amsMapping: options.amsMapping, amsMappingInfo })
  }

  async controlPrint(deviceId: string, action: 'pause' | 'resume' | 'cancel'): Promise<void> {
    const client = this.client(deviceId)
    if (!client) throw new DeviceError('device_not_connected', 'Принтер не подключён.')
    if (action === 'pause') await client.pause()
    else if (action === 'resume') await client.resume()
    else await client.stop()
  }

  async setAutoSwitchFilament(deviceId: string, enabled: boolean): Promise<void> {
    const client = this.client(deviceId)
    if (!client) throw new DeviceError('device_not_connected', 'Принтер не подключён.')
    await client.setAutoSwitchFilament(enabled)
  }

  async shutdown(): Promise<void> {
    for (const timer of this.reconnectTimers.values()) clearTimeout(timer)
    this.reconnectTimers.clear()
    for (const runtime of this.runtime.values()) {
      if (runtime.client) await runtime.client.disconnect().catch(() => undefined)
      runtime.client = null
    }
    this.ephemeralCodes.clear()
  }
}

/** Calibration key: same material on a different nozzle is a separate record. */
export function calibrationKey(materialId: string, nozzleDiameter: number): string {
  return `${materialId}@${Number(nozzleDiameter).toFixed(2)}`
}

/** "AMS 1 Tray 2" → slot index 1 (0-based); unknown labels → null. */
export function amsSlotIndexFromLabel(slot: string): number | null {
  const match = /(\d+)\s*$/.exec(slot) ?? /tray\s*(\d+)/i.exec(slot)
  if (!match) return null
  const index = Number(match[1]) - 1
  if (!Number.isFinite(index)) return null
  return Math.max(0, Math.min(3, index))
}

function normalizeHost(value: string): string | null {
  const host = String(value || '').trim()
  return isIP(host) === 4 ? host : null
}

function isPrivateIpv4(host: string): boolean {
  const [a, b] = host.split('.').map(Number)
  if (a === 10) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 169 && b === 254) return true
  return false
}

function preflightTcp(host: string, port: number, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = new Socket()
    let settled = false
    const finish = (error?: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.removeAllListeners()
      socket.destroy()
      if (error) reject(error)
      else resolve()
    }
    const timer = setTimeout(() => finish(new Error('tcp_connect_timeout')), timeoutMs)
    socket.setTimeout(timeoutMs, () => finish(new Error('tcp_connect_timeout')))
    socket.once('connect', () => finish())
    socket.once('error', (error) => finish(error))
    try { socket.connect({ host, port }) } catch (error) { finish(error instanceof Error ? error : new Error(String(error))) }
  })
}

function classifyDeviceError(error: unknown): PrinterDevice['connection'] {
  if (error instanceof BambuProtocolError) {
    if (error.code.includes('auth') || error.code.includes('access_code')) return 'auth_required'
    if (error.code.includes('ca_bundle')) return 'error'
    return 'error'
  }
  if (error instanceof DeviceError) {
    if (error.code === 'access_code_missing') return 'auth_required'
  }
  const text = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase()
  if (text.includes('authentication') || text.includes('password') || text.includes('access code')) return 'auth_required'
  return 'error'
}
