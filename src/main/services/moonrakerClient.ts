import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'

export interface MoonrakerSnapshot {
  state: 'idle' | 'preparing' | 'printing' | 'paused' | 'finished' | 'failed' | 'cancelled' | 'unknown'
  rawState: string
  nozzleTemp: number | null
  nozzleTarget: number | null
  bedTemp: number | null
  bedTarget: number | null
  progress: number | null
  remainingSeconds: number | null
  jobName: string | null
  jobFile: string | null
  errors: string[]
}

export interface MoonrakerClientOptions {
  baseUrl: string
  apiKey: string
  timeoutMs?: number
}

export class MoonrakerError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number | null = null,
    readonly auth: boolean = false
  ) {
    super(message)
    this.name = 'MoonrakerError'
  }
}

function normalizeBaseUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new MoonrakerError('endpoint_invalid', 'Укажите полный URL, например http://192.168.1.50:7125.')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new MoonrakerError('endpoint_invalid', 'Разрешены только http:// и https://.')
  }
  if (url.username || url.password) {
    throw new MoonrakerError('endpoint_invalid', 'Не передавайте логин и пароль в URL.')
  }
  if (url.pathname !== '/' && url.pathname !== '') {
    throw new MoonrakerError('endpoint_invalid', 'Базовый URL должен указывать на корень Moonraker API.')
  }
  url.search = ''
  url.hash = ''
  return url.toString().replace(/\/$/, '')
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export class MoonrakerClient {
  readonly baseUrl: string
  private readonly apiKey: string
  private readonly timeoutMs: number

  constructor(options: MoonrakerClientOptions) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl)
    this.apiKey = options.apiKey.trim()
    if (!this.apiKey) throw new MoonrakerError('api_key_missing', 'Укажите API-ключ Moonraker.')
    this.timeoutMs = options.timeoutMs ?? 15_000
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        redirect: 'error',
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'X-Api-Key': this.apiKey,
          ...(init.headers ?? {})
        }
      })
      if (response.status === 401 || response.status === 403) {
        throw new MoonrakerError('auth_failed', 'Moonraker отклонил API-ключ.', response.status, true)
      }
      if (!response.ok) {
        const body = await response.text().catch(() => '')
        throw new MoonrakerError('http_error', `Moonraker вернул ${response.status}: ${body.slice(0, 300)}`, response.status)
      }
      if (response.status === 204) return {} as T
      return await response.json() as T
    } catch (error) {
      if (error instanceof MoonrakerError) throw error
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw new MoonrakerError('timeout', 'Moonraker не ответил за отведённое время.')
      }
      throw new MoonrakerError('network_error', `Не удалось подключиться к Moonraker: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      clearTimeout(timer)
    }
  }

  async connect(): Promise<{ version: string; api: string; snapshot: MoonrakerSnapshot }> {
    const info = await this.request<any>('/printer/info')
    const result = info?.result ?? info
    const snapshot = await this.status()
    return { version: String(result?.hostname ?? 'Moonraker'), api: String(result?.state ?? 'unknown'), snapshot }
  }

  async status(): Promise<MoonrakerSnapshot> {
    const response = await this.request<any>('/printer/objects/query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        objects: {
          print_stats: null,
          virtual_sdcard: null,
          display_status: null,
          webhooks: null,
          heater_bed: null,
          extruder: null
        }
      })
    })
    const status = response?.result?.status ?? response?.status ?? {}
    const printStats = status.print_stats ?? {}
    const virtual = status.virtual_sdcard ?? {}
    const display = status.display_status ?? {}
    const webhooks = status.webhooks ?? {}
    const extruder = status.extruder ?? {}
    const bed = status.heater_bed ?? {}
    const rawState = String(printStats.state ?? webhooks.state ?? 'unknown')
    let state: MoonrakerSnapshot['state'] = 'unknown'
    if (webhooks.state === 'error' || webhooks.state === 'shutdown') state = 'failed'
    else if (webhooks.state === 'startup') state = 'preparing'
    else if (rawState === 'standby' || rawState === 'idle') state = 'idle'
    else if (rawState === 'printing') state = 'printing'
    else if (rawState === 'paused') state = 'paused'
    else if (rawState === 'complete') state = 'finished'
    else if (rawState === 'cancelled') state = 'cancelled'
    else if (rawState === 'error') state = 'failed'

    const progressRaw = numberOrNull(display.progress) ?? numberOrNull(virtual.progress)
    const progress = progressRaw == null ? null : Math.min(100, Math.max(0, progressRaw * 100))
    const printDuration = numberOrNull(printStats.print_duration)
    const remainingSeconds = progress != null && progress > 0 && progress < 100 && printDuration != null
      ? Math.round(printDuration * (100 - progress) / progress)
      : null
    const errors: string[] = []
    if (webhooks.state === 'error' || webhooks.state === 'shutdown') errors.push(String(webhooks.state_message ?? webhooks.state))
    if (printStats.state === 'error') errors.push(String(printStats.message ?? 'print error'))

    return {
      state,
      rawState,
      nozzleTemp: numberOrNull(extruder.temperature),
      nozzleTarget: numberOrNull(extruder.target),
      bedTemp: numberOrNull(bed.temperature),
      bedTarget: numberOrNull(bed.target),
      progress,
      remainingSeconds,
      jobName: typeof printStats.filename === 'string' ? printStats.filename : null,
      jobFile: typeof printStats.filename === 'string' ? printStats.filename : null,
      errors
    }
  }

  async upload(localPath: string, remoteName?: string): Promise<{ remoteName: string; size: number }> {
    const fileName = remoteName?.trim() || basename(localPath)
    const content = await readFile(localPath)
    const form = new FormData()
    form.append('file', new Blob([content]), fileName)
    form.append('root', 'gcodes')
    form.append('print', 'false')
    const response = await this.request<any>('/server/files/upload', { method: 'POST', body: form })
    const storedName = String(response?.result?.item?.path ?? response?.result?.item?.name ?? fileName).replace(/^gcodes\//, '')
    return { remoteName: storedName, size: content.byteLength }
  }

  async start(remoteName: string): Promise<void> {
    await this.request(`/printer/print/start?filename=${encodeURIComponent(remoteName)}`, { method: 'POST' })
  }

  async control(action: 'pause' | 'resume' | 'cancel'): Promise<void> {
    await this.request(`/printer/print/${action === 'pause' ? 'pause' : action === 'resume' ? 'resume' : 'cancel'}`, { method: 'POST' })
  }
}