import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'

export interface ElegooLinkSnapshot {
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

export class ElegooLinkError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number | null = null,
    readonly auth: boolean = false
  ) {
    super(message)
    this.name = 'ElegooLinkError'
  }
}

function normalizeBaseUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw.trim().includes('://') ? raw.trim() : `http://${raw.trim()}`)
  } catch {
    throw new ElegooLinkError('endpoint_invalid', 'Укажите IP или URL Elegoo CC2.')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ElegooLinkError('endpoint_invalid', 'Разрешены только http:// и https://.')
  if (url.username || url.password) throw new ElegooLinkError('endpoint_invalid', 'Не передавайте логин и пароль в URL.')
  return url.toString().replace(/\/$/, '')
}

const CHUNK_SIZE = 1024 * 1024
const DEFAULT_TOKEN = '123456'

/** Elegoo CC2: system/info + chunked upload. Start print is not exposed by this API. */
export class ElegooLinkClient {
  readonly baseUrl: string
  private readonly token: string
  private readonly timeoutMs: number
  private currentFile: string | null = null

  constructor(options: { baseUrl: string; token?: string; timeoutMs?: number }) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl)
    this.token = options.token?.trim() || DEFAULT_TOKEN
    this.timeoutMs = options.timeoutMs ?? 60_000
  }

  private async request(path: string, init: RequestInit = {}): Promise<{ status: number; text: string }> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const response = await fetch(`${this.baseUrl}/${path}`, {
        ...init,
        redirect: 'error',
        signal: controller.signal,
        headers: {
          'X-Token': this.token,
          ...(init.headers ?? {})
        }
      })
      const text = await response.text()
      if (response.status === 401 || response.status === 403) throw new ElegooLinkError('auth_failed', 'Elegoo отклонил токен.', response.status, true)
      return { status: response.status, text }
    } catch (error) {
      if (error instanceof ElegooLinkError) throw error
      if (error instanceof DOMException && error.name === 'AbortError') throw new ElegooLinkError('timeout', 'Elegoo не ответил за отведённое время.')
      throw new ElegooLinkError('network_error', `Не удалось подключиться к Elegoo: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      clearTimeout(timer)
    }
  }

  private parse(body: string): any {
    try { return JSON.parse(body) } catch { throw new ElegooLinkError('invalid_response', 'Elegoo вернул некорректный JSON.') }
  }

  async connect(): Promise<{ version: string; api: string; snapshot: ElegooLinkSnapshot }> {
    const response = await this.request(`system/info?X-Token=${encodeURIComponent(this.token)}`)
    const data = this.parse(response.text)
    if (Number(data?.error_code ?? 0) !== 0) throw new ElegooLinkError('api_error', String(data?.message ?? 'Elegoo вернул ошибку.'))
    return {
      version: 'Elegoo CC2',
      api: 'HTTP',
      snapshot: {
        state: 'idle', rawState: 'Elegoo CC2', nozzleTemp: null, nozzleTarget: null,
        bedTemp: null, bedTarget: null, progress: null, remainingSeconds: null,
        jobName: null, jobFile: null, errors: []
      }
    }
  }

  async status(): Promise<ElegooLinkSnapshot> {
    throw new ElegooLinkError('status_not_supported', 'Elegoo CC2 не отдаёт стабильный статус в этом API.')
  }

  async upload(localPath: string, remoteName?: string): Promise<{ remoteName: string; size: number }> {
    const fileName = (remoteName?.trim() || basename(localPath)).replace(/[\\/:*?"<>|]/g, '_')
    const content = await readFile(localPath)
    const md5 = createHash('md5').update(content).digest('hex').toLowerCase()
    for (let offset = 0; offset < content.length; offset += CHUNK_SIZE) {
      const chunk = content.subarray(offset, Math.min(content.length, offset + CHUNK_SIZE))
      const end = offset + chunk.length - 1
      const response = await this.request('upload', {
        method: 'PUT',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(chunk.length),
          'Content-Range': `bytes ${offset}-${end}/${content.length}`,
          'X-File-Name': fileName,
          'X-File-MD5': md5,
          'X-Token': this.token
        },
        body: chunk
      })
      const data = this.parse(response.text)
      if (Number(data?.error_code ?? 0) !== 0) throw new ElegooLinkError('upload_failed', String(data?.message ?? 'Elegoo отклонил часть файла.'))
    }
    this.currentFile = fileName
    return { remoteName: fileName, size: content.byteLength }
  }

  async start(): Promise<void> {
    throw new ElegooLinkError('start_not_supported', 'Elegoo CC2 API загружает файл, но запуск печати через него не поддерживается. Запустите печать на экране принтера.')
  }

  async control(): Promise<void> {
    throw new ElegooLinkError('control_not_supported', 'Управление Elegoo пока не реализовано.')
  }
}
