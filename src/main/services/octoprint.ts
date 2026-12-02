import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { OctoPrintAddInput, OctoPrintConnection, OctoPrintDevice, OctoPrintState, PrinterTransportId } from '../../shared/types'
import type { SecureStore } from './devices'
import {
  TRANSPORT_CAPABILITIES,
  createPrinterAdapter,
  isAdapterAuthError,
  transportFromInput,
  type AdapterSnapshot,
  type PrinterAdapter
} from './printerAdapters'

interface StoredOctoPrint {
  id: string
  name: string
  baseUrl: string
  apiKeyEncrypted: string
  protocol: 'octoprint' | 'moonraker' | null
  transport: PrinterTransportId | null
  createdAt: string
}

interface Runtime {
  adapter: PrinterAdapter | null
  transport: PrinterTransportId | null
  snapshot: AdapterSnapshot | null
  connection: OctoPrintConnection
  error: string | null
  timer: ReturnType<typeof setInterval> | null
  busy: boolean
}

export class OctoPrintManager {
  private devices: StoredOctoPrint[] = []
  private runtime = new Map<string, Runtime>()
  private storePath: string
  private loaded = false

  constructor(
    userDataRoot: string,
    private readonly secure: SecureStore,
    private readonly onChange: () => void
  ) {
    this.storePath = join(userDataRoot, 'http-printers.json')
  }

  private runtimeFor(id: string): Runtime {
    let runtime = this.runtime.get(id)
    if (!runtime) {
      runtime = { adapter: null, transport: null, snapshot: null, connection: 'offline', error: null, timer: null, busy: false }
      this.runtime.set(id, runtime)
    }
    return runtime
  }

  private async load(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    try {
      const payload = JSON.parse(await readFile(this.storePath, 'utf8')) as { devices?: StoredOctoPrint[] }
      this.devices = Array.isArray(payload.devices)
        ? payload.devices.map((device) => ({
            ...device,
            protocol: device.protocol ?? null,
            transport: device.transport ?? (device.protocol === 'moonraker' ? 'moonraker' : device.protocol === 'octoprint' ? 'octoprint' : null)
          }))
        : []
    } catch {
      this.devices = []
    }
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.storePath), { recursive: true })
    await writeFile(this.storePath, JSON.stringify({ schemaVersion: 2, devices: this.devices }, null, 2), 'utf8')
  }

  private view(device: StoredOctoPrint): OctoPrintDevice {
    const runtime = this.runtimeFor(device.id)
    const snapshot = runtime.snapshot
    const transport = runtime.transport ?? device.transport ?? undefined
    return {
      id: device.id,
      name: device.name,
      baseUrl: device.baseUrl,
      protocol: runtime.transport === 'moonraker' || runtime.transport === 'qidi'
        ? 'moonraker'
        : runtime.transport === 'octoprint'
          ? 'octoprint'
          : device.protocol,
      transport,
      capabilities: transport ? TRANSPORT_CAPABILITIES[transport] : undefined,
      connection: runtime.connection,
      status: (snapshot?.state ?? 'unknown') as OctoPrintState,
      rawState: snapshot?.rawState ?? '',
      nozzleTemp: snapshot?.nozzleTemp ?? null,
      nozzleTarget: snapshot?.nozzleTarget ?? null,
      bedTemp: snapshot?.bedTemp ?? null,
      bedTarget: snapshot?.bedTarget ?? null,
      progress: snapshot?.progress ?? null,
      remainingSeconds: snapshot?.remainingSeconds ?? null,
      jobName: snapshot?.jobName ?? null,
      jobFile: snapshot?.jobFile ?? null,
      error: runtime.error,
      lastSeenAt: snapshot ? new Date().toISOString() : null
    }
  }

  async list(): Promise<OctoPrintDevice[]> {
    await this.load()
    return this.devices.map((device) => this.view(device))
  }

  async add(input: OctoPrintAddInput): Promise<OctoPrintDevice> {
    await this.load()
    const name = input.name.trim().slice(0, 80)
    if (!name) throw new Error('Укажите имя принтера.')
    const requested = transportFromInput(input)
    if (requested !== 'auto' && !TRANSPORT_CAPABILITIES[requested].connect) {
      throw new Error(`Подключение ${requested} пока не реализовано. Используйте OctoPrint, Moonraker или PrusaLink.`)
    }
    const apiKey = input.apiKey.trim()
    if ((requested === 'octoprint' || requested === 'prusalink' || requested === 'flashforge') && apiKey.length < 8) {
      throw new Error('Для этого протокола нужен API-ключ.')
    }
    if (requested === 'auto' && apiKey.length < 8) {
      throw new Error('Для автоопределения нужен API-ключ OctoPrint/Moonraker.')
    }
    const baseUrl = input.baseUrl.trim()
    if (!baseUrl) throw new Error('Укажите URL принтера.')
    if (this.devices.some((device) => device.baseUrl.toLowerCase() === baseUrl.replace(/\/+$/, '').toLowerCase())) {
      throw new Error('Принтер с таким адресом уже добавлен.')
    }
    const transport = requested === 'auto' ? null : requested
    if (transport) createPrinterAdapter(transport, baseUrl, apiKey)
    const device: StoredOctoPrint = {
      id: randomUUID(),
      name,
      baseUrl,
      apiKeyEncrypted: this.secure.encrypt(apiKey),
      protocol: transport === 'moonraker' || transport === 'qidi' ? 'moonraker' : transport === 'octoprint' ? 'octoprint' : null,
      transport,
      createdAt: new Date().toISOString()
    }
    this.devices.push(device)
    await this.persist()
    this.onChange()
    return this.view(device)
  }

  async remove(deviceId: string): Promise<void> {
    await this.load()
    this.stop(deviceId)
    this.devices = this.devices.filter((device) => device.id !== deviceId)
    await this.persist()
    this.onChange()
  }

  private createAdapter(device: StoredOctoPrint, transport: PrinterTransportId): PrinterAdapter {
    const runtime = this.runtimeFor(device.id)
    if (runtime.adapter && runtime.transport === transport) return runtime.adapter
    const apiKey = this.secure.decrypt(device.apiKeyEncrypted)
    const adapter = createPrinterAdapter(transport, device.baseUrl, apiKey)
    runtime.adapter = adapter
    runtime.transport = transport
    return adapter
  }

  private stop(deviceId: string): void {
    const runtime = this.runtime.get(deviceId)
    if (runtime?.timer) clearInterval(runtime.timer)
    if (runtime) {
      runtime.timer = null
      if (runtime.adapter?.disconnect) void runtime.adapter.disconnect().catch(() => undefined)
    }
  }

  async connect(deviceId: string): Promise<OctoPrintDevice> {
    await this.load()
    const device = this.devices.find((item) => item.id === deviceId)
    if (!device) throw new Error('HTTP-принтер не найден.')
    const runtime = this.runtimeFor(deviceId)
    runtime.connection = 'connecting'
    runtime.error = null
    this.onChange()
    const transports: PrinterTransportId[] = device.transport
      ? [device.transport]
      : ['octoprint', 'moonraker']
    let lastError: unknown = null
    for (const transport of transports) {
      try {
        const adapter = this.createAdapter(device, transport)
        const connected = await adapter.connect()
        runtime.snapshot = connected.snapshot
        runtime.connection = 'online'
        runtime.transport = transport
        device.transport = transport
        device.protocol = transport === 'moonraker' || transport === 'qidi' ? 'moonraker' : transport === 'octoprint' ? 'octoprint' : null
        await this.persist()
        this.stop(deviceId)
        if (adapter.capabilities.status) {
          runtime.timer = setInterval(() => { void this.poll(deviceId) }, 3_000)
        }
        this.onChange()
        return this.view(device)
      } catch (error) {
        lastError = error
        runtime.adapter = null
        runtime.transport = null
      }
    }
    runtime.connection = isAdapterAuthError(lastError) ? 'auth_required' : 'error'
    runtime.error = lastError instanceof Error ? lastError.message : String(lastError)
    this.onChange()
    throw lastError instanceof Error ? lastError : new Error(String(lastError))
  }

  private async poll(deviceId: string): Promise<void> {
    const runtime = this.runtime.get(deviceId)
    const device = this.devices.find((item) => item.id === deviceId)
    if (!runtime?.adapter || !device || runtime.busy || !runtime.adapter.capabilities.status) return
    runtime.busy = true
    try {
      runtime.snapshot = await runtime.adapter.status()
      runtime.connection = 'online'
      runtime.error = null
    } catch (error) {
      runtime.connection = isAdapterAuthError(error) ? 'auth_required' : 'error'
      runtime.error = error instanceof Error ? error.message : String(error)
      if (runtime.connection === 'auth_required') this.stop(deviceId)
    } finally {
      runtime.busy = false
      this.onChange()
    }
  }

  async refresh(deviceId: string): Promise<OctoPrintDevice> {
    await this.load()
    const device = this.devices.find((item) => item.id === deviceId)
    if (!device) throw new Error('HTTP-принтер не найден.')
    const runtime = this.runtimeFor(deviceId)
    if (!runtime.adapter || runtime.connection !== 'online') return this.connect(deviceId)
    await this.poll(deviceId)
    return this.view(device)
  }

  private onlineAdapter(deviceId: string): PrinterAdapter {
    const runtime = this.runtime.get(deviceId)
    if (!runtime?.adapter || runtime.connection !== 'online') throw new Error('Сначала подключитесь к принтеру по HTTP.')
    return runtime.adapter
  }

  async upload(deviceId: string, localPath: string): Promise<{ remoteName: string; size: number }> {
    await this.load()
    return this.onlineAdapter(deviceId).upload(localPath)
  }

  async start(deviceId: string, remoteName: string, confirmation: string): Promise<void> {
    await this.load()
    if (confirmation.trim().toUpperCase() !== 'ПЕЧАТЬ') throw new Error('Для запуска введите слово ПЕЧАТЬ заглавными буквами.')
    await this.onlineAdapter(deviceId).start(remoteName)
    const runtime = this.runtime.get(deviceId)
    if (runtime?.adapter) runtime.snapshot = await runtime.adapter.status()
    this.onChange()
  }

  async control(deviceId: string, action: 'pause' | 'resume' | 'cancel'): Promise<OctoPrintDevice> {
    await this.load()
    const adapter = this.onlineAdapter(deviceId)
    await adapter.control(action)
    const device = this.devices.find((item) => item.id === deviceId)!
    const runtime = this.runtimeFor(deviceId)
    runtime.snapshot = await adapter.status()
    this.onChange()
    return this.view(device)
  }

  async shutdown(): Promise<void> {
    for (const device of this.devices) this.stop(device.id)
  }
}
