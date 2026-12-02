import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'

export interface PrusaLinkSnapshot {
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
  jobId: number | null
}

export interface PrusaLinkClientOptions {
  baseUrl: string
  apiKey: string
  timeoutMs?: number
}

export class PrusaLinkError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number | null = null,
    readonly auth: boolean = false
  ) {
    super(message)
    this.name = 'PrusaLinkError'
  }
}

function normalizeBaseUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new PrusaLinkError('endpoint_invalid', 'Укажите полный URL, например http://192.168.1.50.')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new PrusaLinkError('endpoint_invalid', 'Разрешены только http:// и https://.')
  }
  if (url.username || url.password) {
    throw new PrusaLinkError('endpoint_invalid', 'Не передавайте логин и пароль в URL.')
  }
  url.search = ''
  url.hash = ''
  return url.toString().replace(/\/$/, '')
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function stateFrom(raw: string): PrusaLinkSnapshot['state'] {
  switch (raw.toUpperCase()) {
    case 'IDLE':
    case 'READY':
      return 'idle'
    case 'BUSY':
      return 'preparing'
    case 'PRINTING':
      return 'printing'
    case 'PAUSED':
      return 'paused'
    case 'FINISHED':
      return 'finished'
    case 'STOPPED':
      return 'cancelled'
    case 'ERROR':
    case 'ATTENTION':
      return 'failed'
    default:
      return 'unknown'
  }
}

/** PrusaLink HTTP API (Prusa MK3/MK4/MINI with PrusaLink). */
export class PrusaLinkClient {
  readonly baseUrl: string
  private readonly apiKey: string
  private readonly timeoutMs: number
  private currentJobId: number | null = null
  private currentFile: { storage: string; name: string } | null = null

  constructor(options: PrusaLinkClientOptions) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl)
    this.apiKey = options.apiKey.trim()
    if (!this.apiKey) throw new PrusaLinkError('api_key_missing', 'Укажите API-ключ PrusaLink.')
    this.timeoutMs = options.timeoutMs ?? 20_000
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
        throw new PrusaLinkError('auth_failed', 'PrusaLink отклонил API-ключ.', response.status, true)
      }
      if (response.status === 204) return {} as T
      if (!response.ok) {
        const body = await response.text().catch(() => '')
        throw new PrusaLinkError('http_error', `PrusaLink вернул ${response.status}: ${body.slice(0, 300)}`, response.status)
      }
      const text = await response.text()
      if (!text.trim()) return {} as T
      try {
        return JSON.parse(text) as T
      } catch {
        return {} as T
      }
    } catch (error) {
      if (error instanceof PrusaLinkError) throw error
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw new PrusaLinkError('timeout', 'PrusaLink не ответил за отведённое время.')
      }
      throw new PrusaLinkError('network_error', `Не удалось подключиться к PrusaLink: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      clearTimeout(timer)
    }
  }

  async connect(): Promise<{ version: string; api: string; snapshot: PrusaLinkSnapshot }> {
    const version = await this.request<{ version?: string; api?: string; text?: string }>('/api/version')
    const snapshot = await this.status()
    return {
      version: version.text ?? version.version ?? 'PrusaLink',
      api: version.api ?? 'unknown',
      snapshot
    }
  }

  async status(): Promise<PrusaLinkSnapshot> {
    const response = await this.request<any>('/api/v1/status')
    const printer = response?.printer ?? {}
    const job = response?.job ?? {}
    const rawState = String(printer.state ?? 'UNKNOWN')
    const errors: string[] = []
    if (rawState === 'ERROR' || rawState === 'ATTENTION') {
      errors.push(String(printer.status_printer?.message ?? rawState))
    }
    this.currentJobId = numberOrNull(job.id)
    return {
      state: stateFrom(rawState),
      rawState,
      nozzleTemp: numberOrNull(printer.temp_nozzle),
      nozzleTarget: numberOrNull(printer.target_nozzle),
      bedTemp: numberOrNull(printer.temp_bed),
      bedTarget: numberOrNull(printer.target_bed),
      progress: numberOrNull(job.progress),
      remainingSeconds: numberOrNull(job.time_remaining),
      jobName: typeof job.file?.display_name === 'string' ? job.file.display_name : null,
      jobFile: typeof job.file?.name === 'string' ? job.file.name : null,
      errors,
      jobId: this.currentJobId
    }
  }

  private async pickStorage(): Promise<string> {
    const response = await this.request<any>('/api/v1/storage')
    const list = Array.isArray(response?.storage_list) ? response.storage_list : []
    const writable = list.find((item: any) => item?.available !== false && item?.read_only !== true && typeof item?.path === 'string')
    return String(writable?.path ?? '/local').replace(/^\/+/, '')
  }

  async upload(localPath: string, remoteName?: string): Promise<{ remoteName: string; size: number }> {
    const fileName = (remoteName?.trim() || basename(localPath)).replace(/[\\/:*?"<>|]/g, '_')
    const storage = await this.pickStorage()
    const content = await readFile(localPath)
    await this.request(`/api/v1/files/${storage}/${encodeURIComponent(fileName)}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'text/x.gcode',
        'Print-After-Upload': '?0',
        Overwrite: '?1'
      },
      body: content
    })
    this.currentFile = { storage, name: fileName }
    return { remoteName: fileName, size: content.byteLength }
  }

  async start(remoteName: string): Promise<void> {
    const file = this.currentFile && this.currentFile.name === remoteName
      ? this.currentFile
      : { storage: await this.pickStorage(), name: remoteName }
    await this.request(`/api/v1/files/${file.storage}/${encodeURIComponent(file.name)}`, { method: 'POST' })
  }

  async control(action: 'pause' | 'resume' | 'cancel'): Promise<void> {
    if (this.currentJobId == null) await this.status()
    const id = this.currentJobId
    if (id == null) throw new PrusaLinkError('no_active_job', 'На PrusaLink нет активного задания.')
    if (action === 'cancel') {
      await this.request(`/api/v1/job/${id}`, { method: 'DELETE' })
      return
    }
    await this.request(`/api/v1/job/${id}/${action}`, { method: 'PUT' })
  }
}
