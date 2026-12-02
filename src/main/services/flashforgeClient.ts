import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { createConnection } from 'node:net'

export interface FlashforgeSnapshot {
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

export class FlashforgeError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number | null = null,
    readonly auth: boolean = false
  ) {
    super(message)
    this.name = 'FlashforgeError'
  }
}

function normalizeBaseUrl(raw: string): URL {
  let url: URL
  try {
    url = new URL(raw.trim().includes('://') ? raw.trim() : `http://${raw.trim()}`)
  } catch {
    throw new FlashforgeError('endpoint_invalid', 'Укажите IP или URL принтера Flashforge.')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new FlashforgeError('endpoint_invalid', 'Разрешены только http:// и https://.')
  }
  if (!url.port) url.port = '8898'
  if (url.username || url.password) throw new FlashforgeError('endpoint_invalid', 'Не передавайте логин и пароль в URL.')
  return url
}

function stateFrom(value: string): FlashforgeSnapshot['state'] {
  const raw = value.toLowerCase()
  if (raw.includes('print') || raw.includes('busy')) return 'printing'
  if (raw.includes('pause')) return 'paused'
  if (raw.includes('idle') || raw.includes('ready')) return 'idle'
  if (raw.includes('finish') || raw.includes('complete')) return 'finished'
  if (raw.includes('fail') || raw.includes('error')) return 'failed'
  return 'unknown'
}

/** Flashforge local API: HTTP upload on 8898 + TCP console start on 8899. */
export class FlashforgeClient {
  readonly baseUrl: string
  private readonly serial: string
  private readonly checkCode: string
  private readonly timeoutMs: number
  private currentFile: string | null = null

  constructor(options: { baseUrl: string; serial: string; checkCode: string; timeoutMs?: number }) {
    const url = normalizeBaseUrl(options.baseUrl)
    this.baseUrl = url.toString().replace(/\/$/, '')
    this.serial = options.serial.trim()
    this.checkCode = options.checkCode.trim()
    if (!this.serial || !this.checkCode) throw new FlashforgeError('auth_missing', 'Для Flashforge нужны serialNumber и checkCode.')
    this.timeoutMs = options.timeoutMs ?? 20_000
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      Accept: 'application/json',
      serialNumber: this.serial,
      checkCode: this.checkCode,
      ...extra
    }
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const response = await fetch(`${this.baseUrl}/${path}`, {
        ...init,
        redirect: 'error',
        signal: controller.signal,
        headers: this.headers(init.headers as Record<string, string> | undefined)
      })
      if (response.status === 401 || response.status === 403) throw new FlashforgeError('auth_failed', 'Flashforge отклонил serial/checkCode.', response.status, true)
      const text = await response.text()
      let body: any = {}
      try { body = text ? JSON.parse(text) : {} } catch { body = {} }
      const code = Number(body?.code ?? body?.err ?? 0)
      if (!response.ok || (Number.isFinite(code) && code !== 0)) {
        throw new FlashforgeError('api_error', String(body?.message ?? body?.msg ?? `Flashforge вернул ${response.status}`), response.status)
      }
      return body as T
    } catch (error) {
      if (error instanceof FlashforgeError) throw error
      if (error instanceof DOMException && error.name === 'AbortError') throw new FlashforgeError('timeout', 'Flashforge не ответил за отведённое время.')
      throw new FlashforgeError('network_error', `Не удалось подключиться к Flashforge: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      clearTimeout(timer)
    }
  }

  async connect(): Promise<{ version: string; api: string; snapshot: FlashforgeSnapshot }> {
    await this.request('detail', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serialNumber: this.serial, checkCode: this.checkCode })
    })
    return {
      version: 'Flashforge local API',
      api: 'HTTP/TCP',
      snapshot: {
        state: 'idle', rawState: 'Flashforge', nozzleTemp: null, nozzleTarget: null,
        bedTemp: null, bedTarget: null, progress: null, remainingSeconds: null,
        jobName: null, jobFile: null, errors: []
      }
    }
  }

  async status(): Promise<FlashforgeSnapshot> {
    const detail = await this.request<any>('detail', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serialNumber: this.serial, checkCode: this.checkCode })
    })
    const raw = String(detail?.detail?.status ?? detail?.status ?? 'unknown')
    return {
      state: stateFrom(raw), rawState: raw, nozzleTemp: null, nozzleTarget: null,
      bedTemp: null, bedTarget: null, progress: null, remainingSeconds: null,
      jobName: null, jobFile: null, errors: []
    }
  }

  async upload(localPath: string, remoteName?: string): Promise<{ remoteName: string; size: number }> {
    const fileName = (remoteName?.trim() || basename(localPath)).replace(/[<>\[\]:/\\|?*"]/g, '_')
    const content = await readFile(localPath)
    const form = new FormData()
    form.append('gcodeFile', new Blob([content]), fileName)
    await this.request('uploadGcode', {
      method: 'POST',
      headers: {
        printNow: 'false',
        fileSize: String(content.byteLength),
        gcodeToolCnt: '1'
      },
      body: form
    })
    this.currentFile = fileName
    return { remoteName: fileName, size: content.byteLength }
  }

  async start(remoteName: string): Promise<void> {
    const fileName = remoteName || this.currentFile
    if (!fileName) throw new FlashforgeError('file_missing', 'Сначала загрузите G-code.')
    const host = new URL(this.baseUrl).hostname
    await new Promise<void>((resolve, reject) => {
      const socket = createConnection({ host, port: 8899 })
      const timer = setTimeout(() => { socket.destroy(); reject(new FlashforgeError('tcp_timeout', 'Flashforge не подтвердил запуск по TCP 8899.')) }, 5_000)
      const finish = (error?: Error): void => {
        clearTimeout(timer)
        socket.destroy()
        if (error) reject(error)
        else resolve()
      }
      socket.setEncoding('utf8')
      socket.on('connect', () => socket.write(`~M23 0:/user/${fileName}\r\n`))
      socket.on('data', (chunk) => { if (String(chunk).toLowerCase().includes('ok')) finish() })
      socket.on('error', (error) => finish(new FlashforgeError('tcp_error', error.message)))
      socket.on('end', () => finish())
    })
  }

  async control(): Promise<void> {
    throw new FlashforgeError('control_not_supported', 'Пауза и отмена для Flashforge пока не реализованы.')
  }
}
