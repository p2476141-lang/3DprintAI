import { createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import mqtt, { type MqttClient } from 'mqtt'

export interface AnycubicSnapshot {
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

export class AnycubicLanError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number | null = null,
    readonly auth: boolean = false
  ) {
    super(message)
    this.name = 'AnycubicLanError'
  }
}

interface AnycubicInfo {
  token: string
  ctrlType?: string
  ctrlInfoUrl?: string
  fileUploadurl?: string
  modelId?: string | number
  [key: string]: unknown
}

interface AnycubicCredentials {
  username: string
  password: string
  deviceId: string
}

const PCID = '4C3E98B0F5931D7188A31D1FDB17369D'
const HTTP_PORT = 18910
const MQTT_PORT = 9883

function normalizeHost(raw: string): string {
  const value = raw.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '')
  if (!value) throw new AnycubicLanError('endpoint_invalid', 'Укажите IP принтера Anycubic в LAN-режиме.')
  return value
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function stateFrom(value: string): AnycubicSnapshot['state'] {
  const raw = value.toLowerCase()
  if (['free', 'idle', 'done', 'finish', 'finished', 'stoped', 'stopped'].includes(raw)) return raw.includes('stop') ? 'cancelled' : raw.includes('finish') || raw === 'done' ? 'finished' : 'idle'
  if (raw.includes('print') || raw.includes('running')) return 'printing'
  if (raw.includes('pause')) return 'paused'
  if (raw.includes('prepare') || raw.includes('heating')) return 'preparing'
  if (raw.includes('fail') || raw.includes('error')) return 'failed'
  return 'unknown'
}

export interface AnycubicLanClientOptions {
  mqttFactory?: (url: string, options: Record<string, unknown>) => MqttClient
}

/** Anycubic Kobra S1 LAN mode: /info handshake, encrypted MQTT credentials, MQTT control and HTTP upload. */
export class AnycubicLanClient {
  readonly host: string
  private readonly mqttFactory: (url: string, options: Record<string, unknown>) => MqttClient
  private info: AnycubicInfo | null = null
  private credentials: AnycubicCredentials | null = null
  private client: MqttClient | null = null
  private modelId = '20025'
  private deviceId = ''
  private readonly waiters = new Map<string, { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout; action: string }>()
  private currentFile: { name: string; size: number; md5: string } | null = null
  private snapshot: AnycubicSnapshot | null = null

  constructor(host: string, options: AnycubicLanClientOptions = {}) {
    this.host = normalizeHost(host)
    this.mqttFactory = options.mqttFactory ?? ((url, mqttOptions) => mqtt.connect(url, mqttOptions))
  }

  private async fetchJson(url: string, init: RequestInit = {}): Promise<any> {
    const response = await fetch(url, { ...init, redirect: 'error' })
    const text = await response.text()
    let body: any = {}
    try { body = text ? JSON.parse(text) : {} } catch { throw new AnycubicLanError('invalid_response', 'Anycubic вернул некорректный JSON.') }
    if (!response.ok) throw new AnycubicLanError('http_error', `Anycubic вернул ${response.status}: ${text.slice(0, 200)}`, response.status)
    return body
  }

  private async handshake(): Promise<void> {
    const info = await this.fetchJson(`http://${this.host}:${HTTP_PORT}/info`)
    if (info?.ctrlType !== 'lan') throw new AnycubicLanError('not_lan', 'Принтер Anycubic не в LAN-режиме. Включите LAN mode на экране принтера.')
    const token = String(info.token ?? '')
    if (token.length < 32) throw new AnycubicLanError('auth_invalid', 'Anycubic не выдал LAN-токен.')
    const ts = Date.now()
    const nonce = randomBytes(6).toString('base64url').slice(0, 6)
    const sign = createHash('md5').update(`${createHash('md5').update(token.slice(0, 16)).digest('hex')}${ts}${nonce}`).digest('hex')
    const ctrl = String(info.ctrlInfoUrl ?? `http://${this.host}:${HTTP_PORT}/ctrl`)
    const separator = ctrl.includes('?') ? '&' : '?'
    const body = await this.fetchJson(`${ctrl}${separator}ts=${ts}&nonce=${nonce}&sign=${sign}&did=${PCID}`, { method: 'POST' })
    if (Number(body?.code) !== 200) throw new AnycubicLanError('auth_failed', String(body?.msg ?? 'Anycubic отклонил LAN-авторизацию.'), null, true)
    const encryptedToken = String(body?.data?.token ?? '')
    const encryptedInfo = String(body?.data?.info ?? '')
    if (!encryptedToken || !encryptedInfo) throw new AnycubicLanError('auth_invalid', 'Anycubic вернул неполные данные авторизации.')
    const key = Buffer.from(token.slice(16, 32), 'utf8')
    const iv = Buffer.from(encryptedToken.slice(0, 16), 'utf8')
    const decipher = createDecipheriv('aes-128-cbc', key, iv)
    const decrypted = Buffer.concat([decipher.update(Buffer.from(encryptedInfo, 'base64')), decipher.final()])
    const credentials = JSON.parse(decrypted.toString('utf8')) as AnycubicCredentials
    if (!credentials.username || !credentials.password || !credentials.deviceId) throw new AnycubicLanError('auth_invalid', 'Anycubic вернул неполные MQTT-данные.')
    this.info = info
    this.credentials = credentials
    this.modelId = String(info.modelId ?? '20025')
    this.deviceId = credentials.deviceId
  }

  private topic(type: string, web = false): string {
    return `anycubic/anycubicCloud/v1/${web ? 'web' : 'slicer'}/printer/${this.modelId}/${this.deviceId}/${type}`
  }

  private waitFor(type: string, action: string, timeoutMs: number): Promise<any> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(type)
        reject(new AnycubicLanError('mqtt_timeout', `Anycubic не ответил на ${type}/${action}.`))
      }, timeoutMs)
      this.waiters.set(type, { resolve, reject, timer, action })
    })
  }

  private async command(type: string, action: string, data: unknown, timeoutMs = 8_000): Promise<any> {
    if (!this.client) throw new AnycubicLanError('not_connected', 'Сначала подключитесь к Anycubic.')
    const wait = action === 'query' ? this.waitFor(type, 'report', timeoutMs) : this.waitFor(type, action, timeoutMs)
    const payload = JSON.stringify({ type, action, timestamp: Date.now(), msgid: randomBytes(16).toString('hex'), data })
    this.client.publish(this.topic(type), payload)
    return wait
  }

  async connect(): Promise<{ version: string; api: string; snapshot: AnycubicSnapshot }> {
    await this.handshake()
    const credentials = this.credentials!
    const client = this.mqttFactory(`mqtts://${this.host}:${MQTT_PORT}`, {
      username: credentials.username,
      password: credentials.password,
      clientId: `3dprintai_${randomBytes(4).toString('hex')}`,
      rejectUnauthorized: false,
      connectTimeout: 8_000,
      reconnectPeriod: 0
    })
    this.client = client
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new AnycubicLanError('mqtt_timeout', 'Anycubic MQTT не подключился за 8 секунд.')), 8_000)
      client.once('connect', () => { clearTimeout(timer); resolve() })
      client.once('error', (error) => { clearTimeout(timer); reject(new AnycubicLanError('mqtt_error', error.message)) })
    })
    client.on('message', (_topic, payload) => {
      let message: any
      try { message = JSON.parse(payload.toString('utf8')) } catch { return }
      const waiter = this.waiters.get(String(message?.type ?? ''))
      if (!waiter) return
      if (message.action !== waiter.action && !(waiter.action === 'report' && message.action === 'report')) return
      if (message.data == null) return
      clearTimeout(waiter.timer)
      this.waiters.delete(String(message.type))
      waiter.resolve(message)
    })
    await new Promise<void>((resolve, reject) => {
      client.subscribe(`anycubic/anycubicCloud/v1/printer/+/${this.modelId}/${this.deviceId}/#`, { qos: 0 }, (error) => error ? reject(error) : resolve())
    })
    const status = await this.status()
    return { version: 'Anycubic LAN', api: 'MQTT/HTTP', snapshot: status }
  }

  async status(): Promise<AnycubicSnapshot> {
    const reply = await this.command('info', 'query', undefined, 5_000)
    const data = reply?.data ?? {}
    const temp = data.temp ?? {}
    const project = data.project ?? {}
    this.snapshot = {
      state: stateFrom(String(data.state ?? '')),
      rawState: String(data.state ?? ''),
      nozzleTemp: numberOrNull(temp.curr_nozzle_temp),
      nozzleTarget: numberOrNull(temp.target_nozzle_temp),
      bedTemp: numberOrNull(temp.curr_hotbed_temp),
      bedTarget: numberOrNull(temp.target_hotbed_temp),
      progress: numberOrNull(project.progress),
      remainingSeconds: project.remain_time != null ? Number(project.remain_time) * 60 : null,
      jobName: typeof project.filename === 'string' ? project.filename : null,
      jobFile: typeof project.filename === 'string' ? project.filename : null,
      errors: []
    }
    return this.snapshot
  }

  async upload(localPath: string, remoteName?: string): Promise<{ remoteName: string; size: number }> {
    const content = await readFile(localPath)
    const name = (remoteName?.trim() || basename(localPath)).replace(/[\\/:*?"<>|]/g, '_')
    const url = String(this.info?.fileUploadurl ?? `http://${this.host}:${HTTP_PORT}/gcode_upload`)
    const form = new FormData()
    form.append('filename', name)
    form.append('gcode', new Blob([content]), name)
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'User-Agent': 'AnycubicSlicerNext/1.3.7.3',
        'X-BBL-Client-Name': 'AnycubicSlicerNext',
        'X-BBL-Client-Type': 'slicer',
        'X-BBL-Client-Version': '01.03.07.03',
        'X-BBL-Device-ID': PCID,
        'X-BBL-OS-Type': 'win',
        'X-File-Length': String(content.byteLength)
      },
      body: form
    })
    const text = await response.text()
    let body: any = {}
    try { body = JSON.parse(text) } catch { /* ignore */ }
    if (!response.ok || Number(body?.code) !== 200) throw new AnycubicLanError('upload_failed', String(body?.msg ?? `Anycubic upload HTTP ${response.status}`), response.status)
    const remote = String(body?.data?.gcode ?? name)
    this.currentFile = { name: remote, size: content.byteLength, md5: createHash('md5').update(content).digest('hex') }
    return { remoteName: remote, size: content.byteLength }
  }

  async start(remoteName: string): Promise<void> {
    if (!this.currentFile || this.currentFile.name !== remoteName) {
      throw new AnycubicLanError('file_missing', 'Сначала загрузите G-code в этой сессии.')
    }
    const data = {
      taskid: '-1', url: '', filename: remoteName, md5: this.currentFile.md5, filepath: null, filetype: 1,
      project_type: 1, filesize: this.currentFile.size,
      ams_settings: { use_ams: false, ams_box_mapping: [] },
      task_settings: {
        auto_leveling: 1, vibration_compensation: 0, flow_calibration: 0, dry_mode: 0,
        timelapse: { status: 0, count: 0, type: 0 }, ai_settings: { status: 0, count: 0, type: 0 },
        drying_settings: { status: 0, target_temp: 0, duration: 0, remain_time: 0 },
        model_objects_skip_parts: []
      }
    }
    const reply = await this.command('print', 'start', data, 10_000)
    if (Number(reply?.code) !== 200) throw new AnycubicLanError('start_failed', String(reply?.msg ?? 'Anycubic не подтвердил запуск печати.'))
  }

  async control(action: 'pause' | 'resume' | 'cancel'): Promise<void> {
    const mapped = action === 'cancel' ? 'stop' : action
    const reply = await this.command('print', mapped, { taskid: '-1' }, 8_000)
    if (Number(reply?.code) !== 200) throw new AnycubicLanError('control_failed', String(reply?.msg ?? 'Anycubic не подтвердил команду.'))
  }

  async disconnect(): Promise<void> {
    for (const waiter of this.waiters.values()) {
      clearTimeout(waiter.timer)
      waiter.reject(new AnycubicLanError('disconnected', 'Соединение с Anycubic закрыто.'))
    }
    this.waiters.clear()
    if (this.client) {
      this.client.end(true)
      this.client = null
    }
  }
}
