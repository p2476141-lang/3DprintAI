import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'

export interface CrealityPrintSnapshot {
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

export class CrealityPrintError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number | null = null,
    readonly auth: boolean = false
  ) {
    super(message)
    this.name = 'CrealityPrintError'
  }
}

function normalizeBaseUrl(raw: string): URL {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new CrealityPrintError('endpoint_invalid', 'Укажите полный URL, например http://192.168.1.50.')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new CrealityPrintError('endpoint_invalid', 'Разрешены только http:// и https://.')
  }
  if (url.username || url.password) {
    throw new CrealityPrintError('endpoint_invalid', 'Не передавайте логин и пароль в URL.')
  }
  return url
}

const USR_DATA_MODELS = new Set([
  'F001', 'F002', 'F003', 'F004', 'F005', 'F016',
  'Ender-3 V2 Neo', 'K1', 'K1 Max', 'K1 Max_CFS-C', 'K1 SE', 'K1 SE_CFS-C',
  'K1C', 'K1C_CFS-C', 'K1_CFS-C'
])

function gcodeRoot(model: string): string {
  return USR_DATA_MODELS.has(model) ? '/usr/data' : '/mnt/UDISK'
}

/** CrealityPrint local HTTP upload + WebSocket print start (K1/K2 family). */
export class CrealityPrintClient {
  readonly baseUrl: string
  private readonly apiKey: string
  private readonly timeoutMs: number
  private model = ''

  constructor(options: { baseUrl: string; apiKey: string; timeoutMs?: number }) {
    const url = normalizeBaseUrl(options.baseUrl)
    this.baseUrl = url.toString().replace(/\/$/, '')
    this.apiKey = options.apiKey.trim()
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
          ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
          ...(init.headers ?? {})
        }
      })
      if (response.status === 401 || response.status === 403) {
        throw new CrealityPrintError('auth_failed', 'CrealityPrint отклонил API-ключ.', response.status, true)
      }
      if (!response.ok) {
        const body = await response.text().catch(() => '')
        throw new CrealityPrintError('http_error', `CrealityPrint вернул ${response.status}: ${body.slice(0, 300)}`, response.status)
      }
      const text = await response.text()
      if (!text.trim()) return {} as T
      try { return JSON.parse(text) as T } catch { return {} as T }
    } catch (error) {
      if (error instanceof CrealityPrintError) throw error
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw new CrealityPrintError('timeout', 'CrealityPrint не ответил за отведённое время.')
      }
      throw new CrealityPrintError('network_error', `Не удалось подключиться к CrealityPrint: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      clearTimeout(timer)
    }
  }

  async connect(): Promise<{ version: string; api: string; snapshot: CrealityPrintSnapshot }> {
    const info = await this.request<{ model?: string; version?: string }>('/info')
    this.model = typeof info.model === 'string' ? info.model : ''
    return {
      version: info.version ?? 'CrealityPrint',
      api: 'HTTP/WS',
      snapshot: {
        state: 'idle',
        rawState: 'CrealityPrint',
        nozzleTemp: null,
        nozzleTarget: null,
        bedTemp: null,
        bedTarget: null,
        progress: null,
        remainingSeconds: null,
        jobName: null,
        jobFile: null,
        errors: []
      }
    }
  }

  async status(): Promise<CrealityPrintSnapshot> {
    throw new CrealityPrintError('status_not_supported', 'CrealityPrint не отдаёт стабильный HTTP-статус; смотрите веб-интерфейс принтера.')
  }

  async upload(localPath: string, remoteName?: string): Promise<{ remoteName: string; size: number }> {
    const fileName = (remoteName?.trim() || basename(localPath)).replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, '_')
    const content = await readFile(localPath)
    const form = new FormData()
    form.append('file', new Blob([content]), fileName)
    form.append('path', '')
    await this.request(`/upload/${encodeURIComponent(fileName)}`, { method: 'POST', body: form })
    return { remoteName: fileName, size: content.byteLength }
  }

  private wsUrl(): string {
    const url = new URL(this.baseUrl)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    url.port = '9999'
    url.pathname = '/'
    return url.toString()
  }

  private send(command: unknown, waitForReply = true): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(this.wsUrl())
      const timer = setTimeout(() => {
        try { socket.close() } catch { /* ignore */ }
        reject(new CrealityPrintError('ws_timeout', 'CrealityPrint не подтвердил команду по WebSocket.'))
      }, Math.min(this.timeoutMs, 5_000))
      let settled = false
      const finish = (error?: Error, value?: unknown): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        try { socket.close() } catch { /* ignore */ }
        if (error) reject(error)
        else resolve(value)
      }
      socket.addEventListener('open', () => {
        try { socket.send(JSON.stringify(command)) } catch (error) { finish(error instanceof Error ? error : new Error(String(error))) }
        if (!waitForReply) setTimeout(() => finish(), 250)
      })
      socket.addEventListener('message', (event) => {
        try { finish(undefined, JSON.parse(String(event.data))) } catch { finish(undefined, String(event.data)) }
      })
      socket.addEventListener('error', () => finish(new CrealityPrintError('ws_error', 'Не удалось открыть WebSocket CrealityPrint.')))
      socket.addEventListener('close', () => {
        if (!settled) finish(waitForReply ? new CrealityPrintError('ws_closed', 'CrealityPrint закрыл WebSocket без ответа.') : undefined)
      })
    })
  }

  async start(remoteName: string): Promise<void> {
    const path = `${gcodeRoot(this.model)}/printer_data/gcodes/${remoteName}`
    await this.send({ method: 'set', params: { opGcodeFile: `printprt:${path}` } }, false)
  }

  async control(): Promise<void> {
    throw new CrealityPrintError('control_not_supported', 'Управление паузой/отменой для CrealityPrint пока не реализовано.')
  }
}
