import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'

export interface OctoPrintSnapshot {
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

export interface OctoPrintClientOptions {
  baseUrl: string
  apiKey: string
  timeoutMs?: number
}

export class OctoPrintError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number | null = null,
    readonly auth: boolean = false
  ) {
    super(message)
    this.name = 'OctoPrintError'
  }
}

function normalizeBaseUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new OctoPrintError('endpoint_invalid', 'Укажите полный URL, например http://192.168.1.50:5000.')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new OctoPrintError('endpoint_invalid', 'Разрешены только http:// и https://.')
  }
  if (url.username || url.password) {
    throw new OctoPrintError('endpoint_invalid', 'Не передавайте логин и пароль в URL.')
  }
  if (url.pathname !== '/' && url.pathname !== '') {
    throw new OctoPrintError('endpoint_invalid', 'Базовый URL должен указывать на корень OctoPrint API.')
  }
  url.search = ''
  url.hash = ''
  return url.toString().replace(/\/$/, '')
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** Minimal OctoPrint REST client. Auth is always sent in X-Api-Key, never in the URL. */
export class OctoPrintClient {
  readonly baseUrl: string
  private readonly apiKey: string
  private readonly timeoutMs: number

  constructor(options: OctoPrintClientOptions) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl)
    this.apiKey = options.apiKey.trim()
    if (!this.apiKey) throw new OctoPrintError('api_key_missing', 'Укажите API-ключ OctoPrint.')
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
        throw new OctoPrintError('auth_failed', 'OctoPrint отклонил API-ключ.', response.status, true)
      }
      if (!response.ok) {
        const body = await response.text().catch(() => '')
        throw new OctoPrintError('http_error', `OctoPrint вернул ${response.status}: ${body.slice(0, 300)}`, response.status)
      }
      if (response.status === 204) return {} as T
      return await response.json() as T
    } catch (error) {
      if (error instanceof OctoPrintError) throw error
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw new OctoPrintError('timeout', 'OctoPrint не ответил за отведённое время.')
      }
      throw new OctoPrintError('network_error', `Не удалось подключиться к OctoPrint: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      clearTimeout(timer)
    }
  }

  async connect(): Promise<{ version: string; api: string; snapshot: OctoPrintSnapshot }> {
    const version = await this.request<{ server?: string; api?: string }>('/api/version')
    const snapshot = await this.status()
    return { version: version.server ?? 'OctoPrint', api: version.api ?? 'unknown', snapshot }
  }

  async status(): Promise<OctoPrintSnapshot> {
    const [printer, job] = await Promise.all([
      this.request<any>('/api/printer'),
      this.request<any>('/api/job')
    ])
    const stateText = String(printer?.state?.text ?? '')
    const flags = printer?.state?.flags ?? {}
    const rawState = stateText || (flags.printing ? 'Printing' : flags.operational ? 'Operational' : 'Unknown')
    let state: OctoPrintSnapshot['state'] = 'unknown'
    if (/cancel/i.test(rawState)) state = 'cancelled'
    else if (flags.error || flags.closedOrError) state = 'failed'
    else if (flags.cancelling) state = 'cancelled'
    else if (flags.pausing || flags.paused) state = 'paused'
    else if (flags.printing) state = 'printing'
    else if (flags.operational) state = 'idle'
    if (/pause/i.test(rawState)) state = 'paused'
    if (/printing/i.test(rawState) && !flags.paused) state = 'printing'

    const progressRaw = numberOrNull(job?.progress?.completion)
    const progress = progressRaw == null ? null : Math.min(100, Math.max(0, progressRaw))
    const printTime = numberOrNull(job?.progress?.printTime)
    const printTimeLeft = numberOrNull(job?.progress?.printTimeLeft)
    const remainingSeconds = printTimeLeft ?? (progress != null && progress > 0 && printTime != null ? Math.round(printTime * (100 - progress) / progress) : null)
    const temperatures = printer?.temperature ?? {}
    const errors: string[] = []
    if (printer?.state?.error) errors.push(String(printer.state.error))

    return {
      state,
      rawState,
      nozzleTemp: numberOrNull(temperatures.tool0?.actual),
      nozzleTarget: numberOrNull(temperatures.tool0?.target),
      bedTemp: numberOrNull(temperatures.bed?.actual),
      bedTarget: numberOrNull(temperatures.bed?.target),
      progress,
      remainingSeconds,
      jobName: typeof job?.job?.file?.display === 'string' ? job.job.file.display : null,
      jobFile: typeof job?.job?.file?.name === 'string' ? job.job.file.name : null,
      errors
    }
  }

  async upload(localPath: string, remoteName?: string): Promise<{ remoteName: string; size: number }> {
    const fileName = remoteName?.trim() || basename(localPath)
    const content = await readFile(localPath)
    const form = new FormData()
    form.append('file', new Blob([content]), fileName)
    form.append('select', 'false')
    form.append('print', 'false')
    const result = await this.request<any>('/api/files/local', { method: 'POST', body: form })
    const storedName = String(result?.files?.local?.name ?? fileName)
    return { remoteName: storedName, size: content.byteLength }
  }

  async select(remoteName: string): Promise<void> {
    await this.request(`/api/files/local/${encodeURIComponent(remoteName)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'select' })
    })
  }

  async start(remoteName: string): Promise<void> {
    await this.select(remoteName)
    await this.request('/api/job', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'start' })
    })
  }

  async control(action: 'pause' | 'resume' | 'cancel'): Promise<void> {
    if (action === 'cancel') {
      await this.request('/api/job', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'cancel' })
      })
      return
    }
    await this.request('/api/job', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'pause', action })
    })
  }
}