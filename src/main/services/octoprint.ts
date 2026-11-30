import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { OctoPrintAddInput, OctoPrintConnection, OctoPrintDevice, OctoPrintState } from '../../shared/types'
import type { SecureStore } from './devices'
import { OctoPrintClient, OctoPrintError, type OctoPrintSnapshot } from './octoprintClient'
import { MoonrakerClient, MoonrakerError, type MoonrakerSnapshot } from './moonrakerClient'

type HttpProtocol = 'octoprint' | 'moonraker'
type HttpSnapshot = OctoPrintSnapshot | MoonrakerSnapshot

interface HttpClient {
  connect(): Promise<{ version: string; api: string; snapshot: HttpSnapshot }>
  status(): Promise<HttpSnapshot>
  upload(localPath: string, remoteName?: string): Promise<{ remoteName: string; size: number }>
  start(remoteName: string): Promise<void>
  control(action: 'pause' | 'resume' | 'cancel'): Promise<void>
}

interface StoredOctoPrint {
  id: string
  name: string
  baseUrl: string
  apiKeyEncrypted: string
  protocol: HttpProtocol | null
  createdAt: string
}

interface Runtime {
  client: HttpClient | null
  protocol: HttpProtocol | null
  snapshot: HttpSnapshot | null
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
      runtime = { client: null, protocol: null, snapshot: null, connection: 'offline', error: null, timer: null, busy: false }
      this.runtime.set(id, runtime)
    }
    return runtime
  }

  private async load(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    try {
      const payload = JSON.parse(await readFile(this.storePath, 'utf8')) as { devices?: StoredOctoPrint[] }
      this.devices = Array.isArray(payload.devices) ? payload.devices.map((device) => ({ ...device, protocol: device.protocol ?? null })) : []
    } catch {
      this.devices = []
    }
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.storePath), { recursive: true })
    await writeFile(this.storePath, JSON.stringify({ schemaVersion: 1, devices: this.devices }, null, 2), 'utf8')
  }

  private view(device: StoredOctoPrint): OctoPrintDevice {
    const runtime = this.runtimeFor(device.id)
    const snapshot = runtime.snapshot
    return {
      id: device.id,
      name: device.name,
      baseUrl: device.baseUrl,
      protocol: runtime.protocol ?? device.protocol,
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
    if (input.apiKey.trim().length < 8) throw new Error('API-ключ слишком короткий.')
    const normalized = new OctoPrintClient({ baseUrl: input.baseUrl, apiKey: input.apiKey })
    if (this.devices.some((device) => device.baseUrl === normalized.baseUrl)) {
      throw new Error('Принтер с таким адресом уже добавлен.')
    }
    const device: StoredOctoPrint = {
      id: randomUUID(),
      name,
      baseUrl: normalized.baseUrl,
      apiKeyEncrypted: this.secure.encrypt(input.apiKey.trim()),
      protocol: input.protocol === 'octoprint' || input.protocol === 'moonraker' ? input.protocol : null,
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

  private createClient(device: StoredOctoPrint, protocol: HttpProtocol): HttpClient {
    const runtime = this.runtimeFor(device.id)
    if (runtime.client && runtime.protocol === protocol) return runtime.client
    const apiKey = this.secure.decrypt(device.apiKeyEncrypted)
    const client = protocol === 'moonraker'
      ? new MoonrakerClient({ baseUrl: device.baseUrl, apiKey })
      : new OctoPrintClient({ baseUrl: device.baseUrl, apiKey })
    runtime.client = client
    runtime.protocol = protocol
    return client
  }

  private stop(deviceId: string): void {
    const runtime = this.runtime.get(deviceId)
    if (runtime?.timer) clearInterval(runtime.timer)
    if (runtime) runtime.timer = null
  }

  async connect(deviceId: string): Promise<OctoPrintDevice> {
    await this.load()
    const device = this.devices.find((item) => item.id === deviceId)
    if (!device) throw new Error('HTTP-принтер не найден.')
    const runtime = this.runtimeFor(deviceId)
    runtime.connection = 'connecting'
    runtime.error = null
    this.onChange()
    const protocols: HttpProtocol[] = device.protocol ? [device.protocol] : ['octoprint', 'moonraker']
    let lastError: unknown = null
    for (const protocol of protocols) {
      try {
        const client = this.createClient(device, protocol)
        const connected = await client.connect()
        runtime.snapshot = connected.snapshot
        runtime.connection = 'online'
        device.protocol = protocol
        await this.persist()
        this.stop(deviceId)
        runtime.timer = setInterval(() => { void this.poll(deviceId) }, 3_000)
        this.onChange()
        return this.view(device)
      } catch (error) {
        lastError = error
        runtime.client = null
        runtime.protocol = null
      }
    }
    runtime.connection = lastError instanceof OctoPrintError && lastError.auth || lastError instanceof MoonrakerError && lastError.auth
      ? 'auth_required'
      : 'error'
    runtime.error = lastError instanceof Error ? lastError.message : String(lastError)
    this.onChange()
    throw lastError instanceof Error ? lastError : new Error(String(lastError))
  }

  private async poll(deviceId: string): Promise<void> {
    const runtime = this.runtime.get(deviceId)
    const device = this.devices.find((item) => item.id === deviceId)
    if (!runtime?.client || !device || runtime.busy) return
    runtime.busy = true
    try {
      runtime.snapshot = await runtime.client.status()
      runtime.connection = 'online'
      runtime.error = null
    } catch (error) {
      runtime.connection = error instanceof OctoPrintError && error.auth || error instanceof MoonrakerError && error.auth ? 'auth_required' : 'error'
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
    if (!runtime.client || runtime.connection !== 'online') return this.connect(deviceId)
    await this.poll(deviceId)
    return this.view(device)
  }

  private onlineClient(deviceId: string): HttpClient {
    const runtime = this.runtime.get(deviceId)
    if (!runtime?.client || runtime.connection !== 'online') throw new Error('Сначала подключитесь к принтеру по HTTP.')
    return runtime.client
  }

  async upload(deviceId: string, localPath: string): Promise<{ remoteName: string; size: number }> {
    await this.load()
    const uploaded = await this.onlineClient(deviceId).upload(localPath)
    return uploaded
  }

  async start(deviceId: string, remoteName: string, confirmation: string): Promise<void> {
    await this.load()
    if (confirmation.trim().toUpperCase() !== 'ПЕЧАТЬ') throw new Error('Для запуска введите слово ПЕЧАТЬ заглавными буквами.')
    await this.onlineClient(deviceId).start(remoteName)
    const runtime = this.runtime.get(deviceId)
    if (runtime) runtime.snapshot = await runtime.client!.status()
    this.onChange()
  }

  async control(deviceId: string, action: 'pause' | 'resume' | 'cancel'): Promise<OctoPrintDevice> {
    await this.load()
    const client = this.onlineClient(deviceId)
    await client.control(action)
    const device = this.devices.find((item) => item.id === deviceId)!
    const runtime = this.runtimeFor(deviceId)
    runtime.snapshot = await client.status()
    this.onChange()
    return this.view(device)
  }

  async shutdown(): Promise<void> {
    for (const device of this.devices) this.stop(device.id)
  }
}