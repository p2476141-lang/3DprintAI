import type { OctoPrintAddInput, PrinterAdapterCapabilities, PrinterTelemetry, PrinterTransportId } from '../../shared/types'
import { TRANSPORT_CAPABILITIES, TRANSPORT_LABELS, TRANSPORT_NOTES, preferredTransports } from '../../shared/printerTransports'
import { BambuLanClient } from './bambuProtocol'
import { MoonrakerClient, MoonrakerError, type MoonrakerSnapshot } from './moonrakerClient'
import { OctoPrintClient, OctoPrintError, type OctoPrintSnapshot } from './octoprintClient'
import { PrusaLinkClient, PrusaLinkError, type PrusaLinkSnapshot } from './prusaLinkClient'
import { CrealityPrintClient, CrealityPrintError } from './crealityPrintClient'
import { FlashforgeClient, FlashforgeError } from './flashforgeClient'
import { ElegooLinkClient, ElegooLinkError } from './elegooLinkClient'
import { AnycubicLanClient, AnycubicLanError } from './anycubicLanClient'

export type AdapterSnapshot = OctoPrintSnapshot | MoonrakerSnapshot | PrusaLinkSnapshot

export interface AdapterConnectResult {
  version: string
  api: string
  snapshot: AdapterSnapshot
}

export interface PrinterAdapter {
  readonly transport: PrinterTransportId
  readonly capabilities: PrinterAdapterCapabilities
  connect(): Promise<AdapterConnectResult>
  status(): Promise<AdapterSnapshot>
  upload(localPath: string, remoteName?: string): Promise<{ remoteName: string; size: number }>
  start(remoteName: string): Promise<void>
  control(action: 'pause' | 'resume' | 'cancel'): Promise<void>
  disconnect?(): Promise<void>
}

export class AdapterUnsupportedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AdapterUnsupportedError'
  }
}

const FULL: PrinterAdapterCapabilities = {
  connect: true, status: true, upload: true, start: true, pause: true, cancel: true, camera: false, ams: false
}

const UNSUPPORTED: PrinterAdapterCapabilities = {
  connect: false, status: false, upload: false, start: false, pause: false, cancel: false, camera: false, ams: false
}

class OctoPrintAdapter implements PrinterAdapter {
  readonly transport = 'octoprint' as const
  readonly capabilities = FULL
  private readonly client: OctoPrintClient

  constructor(baseUrl: string, apiKey: string) {
    this.client = new OctoPrintClient({ baseUrl, apiKey })
  }

  connect(): Promise<AdapterConnectResult> {
    return this.client.connect()
  }

  status(): Promise<AdapterSnapshot> {
    return this.client.status()
  }

  upload(localPath: string, remoteName?: string): Promise<{ remoteName: string; size: number }> {
    return this.client.upload(localPath, remoteName)
  }

  start(remoteName: string): Promise<void> {
    return this.client.start(remoteName)
  }

  control(action: 'pause' | 'resume' | 'cancel'): Promise<void> {
    return this.client.control(action)
  }
}

export class BambuAdapter implements PrinterAdapter {
  readonly transport = 'bambu' as const
  readonly capabilities: PrinterAdapterCapabilities = { ...FULL, camera: false, ams: true }
  private readonly client: BambuLanClient

  constructor(options: ConstructorParameters<typeof BambuLanClient>[0]) {
    this.client = new BambuLanClient(options)
  }

  private snapshot(telemetry: PrinterTelemetry): OctoPrintSnapshot {
    const raw = String(telemetry.gcodeState ?? 'unknown')
    const normalized = raw.toLowerCase()
    let state: OctoPrintSnapshot['state'] = 'unknown'
    if (normalized.includes('idle') || normalized.includes('ready')) state = 'idle'
    else if (normalized.includes('prepare')) state = 'preparing'
    else if (normalized.includes('running') || normalized.includes('printing')) state = 'printing'
    else if (normalized.includes('pause')) state = 'paused'
    else if (normalized.includes('finish') || normalized.includes('complete')) state = 'finished'
    else if (normalized.includes('fail') || normalized.includes('error')) state = 'failed'
    else if (normalized.includes('stop') || normalized.includes('cancel')) state = 'cancelled'
    return {
      state,
      rawState: raw,
      nozzleTemp: telemetry.nozzleTemp,
      nozzleTarget: telemetry.nozzleTarget,
      bedTemp: telemetry.bedTemp,
      bedTarget: telemetry.bedTarget,
      progress: telemetry.progress,
      remainingSeconds: telemetry.remainingSeconds,
      jobName: telemetry.jobName,
      jobFile: telemetry.jobFile,
      errors: [...telemetry.errors, ...telemetry.hmsCodes]
    }
  }

  async connect(): Promise<AdapterConnectResult> {
    const telemetry = await this.client.connect()
    return { version: 'Bambu LAN', api: 'MQTT', snapshot: this.snapshot(telemetry) }
  }

  async status(): Promise<AdapterSnapshot> {
    return this.snapshot(await this.client.requestStatus())
  }

  async upload(localPath: string, remoteName?: string): Promise<{ remoteName: string; size: number }> {
    const uploaded = await this.client.uploadFile(localPath, remoteName?.trim() || 'model.gcode.3mf')
    return { remoteName: uploaded.remoteName, size: uploaded.size }
  }

  start(remoteName: string): Promise<void> {
    return this.client.startPrint(remoteName)
  }

  async control(action: 'pause' | 'resume' | 'cancel'): Promise<void> {
    if (action === 'pause') return this.client.pause()
    if (action === 'resume') return this.client.resume()
    return this.client.stop()
  }
}

class MoonrakerAdapter implements PrinterAdapter {
  readonly capabilities = FULL
  protected readonly client: MoonrakerClient
  readonly transport: PrinterTransportId

  constructor(baseUrl: string, apiKey: string, transport: PrinterTransportId = 'moonraker') {
    this.client = new MoonrakerClient({ baseUrl, apiKey })
    this.transport = transport
  }

  connect(): Promise<AdapterConnectResult> {
    return this.client.connect()
  }

  status(): Promise<AdapterSnapshot> {
    return this.client.status()
  }

  upload(localPath: string, remoteName?: string): Promise<{ remoteName: string; size: number }> {
    return this.client.upload(localPath, remoteName)
  }

  start(remoteName: string): Promise<void> {
    return this.client.start(remoteName)
  }

  control(action: 'pause' | 'resume' | 'cancel'): Promise<void> {
    return this.client.control(action)
  }
}

class QidiAdapter extends MoonrakerAdapter {
  constructor(baseUrl: string, apiKey: string) {
    super(baseUrl, apiKey, 'qidi')
  }
}

class CrealityPrintAdapter implements PrinterAdapter {
  readonly transport = 'crealityprint' as const
  readonly capabilities: PrinterAdapterCapabilities = {
    connect: true, status: false, upload: true, start: true, pause: false, cancel: false, camera: false, ams: false
  }
  private readonly client: CrealityPrintClient

  constructor(baseUrl: string, apiKey: string) {
    this.client = new CrealityPrintClient({ baseUrl, apiKey })
  }

  connect(): Promise<AdapterConnectResult> {
    return this.client.connect()
  }

  status(): Promise<AdapterSnapshot> {
    return this.client.status()
  }

  upload(localPath: string, remoteName?: string): Promise<{ remoteName: string; size: number }> {
    return this.client.upload(localPath, remoteName)
  }

  start(remoteName: string): Promise<void> {
    return this.client.start(remoteName)
  }

  control(_action: 'pause' | 'resume' | 'cancel'): Promise<void> {
    return this.client.control()
  }
}

class FlashforgeAdapter implements PrinterAdapter {
  readonly transport = 'flashforge' as const
  readonly capabilities: PrinterAdapterCapabilities = {
    connect: true, status: true, upload: true, start: true, pause: false, cancel: false, camera: false, ams: false
  }
  private readonly client: FlashforgeClient

  constructor(baseUrl: string, apiKey: string) {
    const [serial, checkCode] = apiKey.split(':', 2)
    if (!serial || !checkCode) throw new FlashforgeError('auth_missing', 'Для Flashforge укажите ключ в формате serialNumber:checkCode.')
    this.client = new FlashforgeClient({ baseUrl, serial, checkCode })
  }

  connect(): Promise<AdapterConnectResult> {
    return this.client.connect()
  }

  status(): Promise<AdapterSnapshot> {
    return this.client.status()
  }

  upload(localPath: string, remoteName?: string): Promise<{ remoteName: string; size: number }> {
    return this.client.upload(localPath, remoteName)
  }

  start(remoteName: string): Promise<void> {
    return this.client.start(remoteName)
  }

  control(): Promise<void> {
    return this.client.control()
  }
}

class ElegooLinkAdapter implements PrinterAdapter {
  readonly transport = 'elegoo' as const
  readonly capabilities: PrinterAdapterCapabilities = {
    connect: true, status: false, upload: true, start: false, pause: false, cancel: false, camera: false, ams: false
  }
  private readonly client: ElegooLinkClient

  constructor(baseUrl: string, token: string) {
    this.client = new ElegooLinkClient({ baseUrl, token })
  }

  connect(): Promise<AdapterConnectResult> {
    return this.client.connect()
  }

  status(): Promise<AdapterSnapshot> {
    return this.client.status()
  }

  upload(localPath: string, remoteName?: string): Promise<{ remoteName: string; size: number }> {
    return this.client.upload(localPath, remoteName)
  }

  start(): Promise<void> {
    return this.client.start()
  }

  control(): Promise<void> {
    return this.client.control()
  }
}

class AnycubicAdapter implements PrinterAdapter {
  readonly transport = 'anycubic' as const
  readonly capabilities: PrinterAdapterCapabilities = {
    connect: true, status: true, upload: true, start: true, pause: true, cancel: true, camera: false, ams: false
  }
  private readonly client: AnycubicLanClient

  constructor(host: string) {
    this.client = new AnycubicLanClient(host)
  }

  connect(): Promise<AdapterConnectResult> {
    return this.client.connect()
  }

  status(): Promise<AdapterSnapshot> {
    return this.client.status()
  }

  upload(localPath: string, remoteName?: string): Promise<{ remoteName: string; size: number }> {
    return this.client.upload(localPath, remoteName)
  }

  start(remoteName: string): Promise<void> {
    return this.client.start(remoteName)
  }

  control(action: 'pause' | 'resume' | 'cancel'): Promise<void> {
    return this.client.control(action)
  }

  disconnect(): Promise<void> {
    return this.client.disconnect()
  }
}

class PrusaLinkAdapter implements PrinterAdapter {
  readonly transport = 'prusalink' as const
  readonly capabilities = FULL
  private readonly client: PrusaLinkClient

  constructor(baseUrl: string, apiKey: string) {
    this.client = new PrusaLinkClient({ baseUrl, apiKey })
  }

  connect(): Promise<AdapterConnectResult> {
    return this.client.connect()
  }

  status(): Promise<AdapterSnapshot> {
    return this.client.status()
  }

  upload(localPath: string, remoteName?: string): Promise<{ remoteName: string; size: number }> {
    return this.client.upload(localPath, remoteName)
  }

  start(remoteName: string): Promise<void> {
    return this.client.start(remoteName)
  }

  control(action: 'pause' | 'resume' | 'cancel'): Promise<void> {
    return this.client.control(action)
  }
}

class UnsupportedAdapter implements PrinterAdapter {
  readonly capabilities = UNSUPPORTED
  readonly transport: PrinterTransportId

  constructor(transport: PrinterTransportId, message: string) {
    this.transport = transport
    this.message = message
  }

  private readonly message: string

  connect(): Promise<AdapterConnectResult> {
    throw new AdapterUnsupportedError(this.message)
  }

  status(): Promise<AdapterSnapshot> {
    throw new AdapterUnsupportedError(this.message)
  }

  upload(): Promise<{ remoteName: string; size: number }> {
    throw new AdapterUnsupportedError(this.message)
  }

  start(): Promise<void> {
    throw new AdapterUnsupportedError(this.message)
  }

  control(): Promise<void> {
    throw new AdapterUnsupportedError(this.message)
  }
}

export class ExportOnlyAdapter implements PrinterAdapter {
  readonly transport = 'export' as const
  readonly capabilities = UNSUPPORTED
  connect(): Promise<AdapterConnectResult> { throw new AdapterUnsupportedError('Экспорт G-code не подключается к принтеру.') }
  status(): Promise<AdapterSnapshot> { throw new AdapterUnsupportedError('Экспорт G-code не читает статус принтера.') }
  upload(): Promise<{ remoteName: string; size: number }> { throw new AdapterUnsupportedError('Экспорт G-code не загружает файл на принтер.') }
  start(): Promise<void> { throw new AdapterUnsupportedError('Экспорт G-code не запускает печать.') }
  control(): Promise<void> { throw new AdapterUnsupportedError('Экспорт G-code не управляет принтером.') }
}

export { TRANSPORT_CAPABILITIES, TRANSPORT_LABELS, TRANSPORT_NOTES, preferredTransports } from '../../shared/printerTransports'

export function createBambuAdapter(options: ConstructorParameters<typeof BambuLanClient>[0]): BambuAdapter {
  return new BambuAdapter(options)
}

export function createPrinterAdapter(transport: PrinterTransportId, baseUrl: string, apiKey: string): PrinterAdapter {
  switch (transport) {
    case 'bambu':
      return new UnsupportedAdapter('bambu', 'Bambu LAN требует host, serial и access code; используйте createBambuAdapter.')
    case 'octoprint':
      return new OctoPrintAdapter(baseUrl, apiKey)
    case 'moonraker':
      return new MoonrakerAdapter(baseUrl, apiKey)
    case 'qidi':
      return new QidiAdapter(baseUrl, apiKey)
    case 'prusalink':
      return new PrusaLinkAdapter(baseUrl, apiKey)
    case 'crealityprint':
      return new CrealityPrintAdapter(baseUrl, apiKey)
    case 'flashforge':
      return new FlashforgeAdapter(baseUrl, apiKey)
    case 'elegoo':
      return new ElegooLinkAdapter(baseUrl, apiKey)
    case 'anycubic':
      return new AnycubicAdapter(baseUrl)
    case 'export':
      return new ExportOnlyAdapter()
    default:
      return new UnsupportedAdapter(transport, TRANSPORT_NOTES[transport] ?? 'Этот протокол пока не реализован.')
  }
}

export function transportFromInput(input: OctoPrintAddInput): PrinterTransportId | 'auto' {
  if (input.transport) return input.transport
  if (input.protocol === 'octoprint') return 'octoprint'
  if (input.protocol === 'moonraker') return 'moonraker'
  return 'auto'
}

export function isAdapterAuthError(error: unknown): boolean {
  return (error instanceof OctoPrintError && error.auth)
    || (error instanceof MoonrakerError && error.auth)
    || (error instanceof PrusaLinkError && error.auth)
    || (error instanceof CrealityPrintError && error.auth)
    || (error instanceof FlashforgeError && error.auth)
    || (error instanceof ElegooLinkError && error.auth)
    || (error instanceof AnycubicLanError && error.auth)
}
