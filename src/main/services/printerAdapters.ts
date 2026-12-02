import type { OctoPrintAddInput, PrinterAdapterCapabilities, PrinterTransportId } from '../../shared/types'
import { MoonrakerClient, MoonrakerError, type MoonrakerSnapshot } from './moonrakerClient'
import { OctoPrintClient, OctoPrintError, type OctoPrintSnapshot } from './octoprintClient'
import { PrusaLinkClient, PrusaLinkError, type PrusaLinkSnapshot } from './prusaLinkClient'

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

export const TRANSPORT_LABELS: Record<PrinterTransportId, string> = {
  octoprint: 'OctoPrint',
  moonraker: 'Moonraker / Klipper',
  qidi: 'QIDI (Moonraker)',
  prusalink: 'PrusaLink',
  crealityprint: 'CrealityPrint',
  anycubic: 'Anycubic Cloud / LAN',
  flashforge: 'Flashforge',
  elegoo: 'Elegoo Link'
}

export const TRANSPORT_CAPABILITIES: Record<PrinterTransportId, PrinterAdapterCapabilities> = {
  octoprint: FULL,
  moonraker: FULL,
  qidi: FULL,
  prusalink: FULL,
  crealityprint: UNSUPPORTED,
  anycubic: UNSUPPORTED,
  flashforge: UNSUPPORTED,
  elegoo: UNSUPPORTED
}

export const TRANSPORT_NOTES: Partial<Record<PrinterTransportId, string>> = {
  qidi: 'QIDI подключается через Moonraker/Klipper. QIDI Box и фирменные филаментные слоты пока не поддерживаются.',
  prusalink: 'PrusaLink: загрузка, запуск, пауза и отмена задания через HTTP API.',
  crealityprint: 'Протокол CrealityPrint пока не реализован: используйте OctoPrint/Moonraker или экспорт G-code.',
  anycubic: 'Локальный протокол Anycubic пока не реализован: используйте OctoPrint/Moonraker, облако Anycubic или SD-карту.',
  flashforge: 'Протокол Flashforge пока не реализован: используйте OctoPrint/Moonraker или SD-карту.',
  elegoo: 'Протокол Elegoo пока не реализован: используйте OctoPrint/Moonraker или SD-карту.'
}

export function createPrinterAdapter(transport: PrinterTransportId, baseUrl: string, apiKey: string): PrinterAdapter {
  switch (transport) {
    case 'octoprint':
      return new OctoPrintAdapter(baseUrl, apiKey)
    case 'moonraker':
      return new MoonrakerAdapter(baseUrl, apiKey)
    case 'qidi':
      return new QidiAdapter(baseUrl, apiKey)
    case 'prusalink':
      return new PrusaLinkAdapter(baseUrl, apiKey)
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
}
