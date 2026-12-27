/**
 * Bambu Lab LAN protocol boundary.
 *
 * This module is deliberately limited to the LAN protocol:
 *  - SSDP discovery (Bambu announcements + M-SEARCH),
 *  - MQTT over TLS (port 8883, Bambu's `printer.cer` CA, serial as TLS server name),
 *  - implicit FTPS upload (port 990),
 *  - parsing of the real `device/<serial>/report` payloads.
 *
 * It never logs credentials and never claims that a command was executed: MQTT
 * publishing only proves that the command was handed to the printer. The caller
 * must observe a subsequent report before calling a job started, paused or stopped.
 */

import { createHash, randomBytes } from 'node:crypto'
import * as dgram from 'node:dgram'
import type { RemoteInfo, Socket as DgramSocket } from 'node:dgram'
import { createReadStream, existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import type { ConnectionOptions as TlsConnectionOptions } from 'node:tls'
import { Client as FtpClient, type FTPResponse } from 'basic-ftp'
import { connect as mqttConnect, type IClientOptions, type MqttClient } from 'mqtt'
import type { DeviceConnectionState, DeviceFilament, PrinterTelemetry } from '../../shared/types'

const SSDP_MULTICAST = '239.255.255.250'
const SSDP_PORTS = [2021, 1990] as const
const MQTT_PORT = 8883
const FTPS_PORT = 990
const BAMBU_REPORT_TOPIC = (serial: string) => `device/${serial}/report`
const BAMBU_REQUEST_TOPIC = (serial: string) => `device/${serial}/request`
const BAMBU_PRINT_TARGET = 'Metadata/plate_1.gcode'
const SAFE_REMOTE_NAME = /^[A-Za-z0-9._-]+$/
const MAX_REMOTE_NAME_LENGTH = 200

const DEFAULT_DISCOVERY_TIMEOUT_MS = 5_000
const DEFAULT_CONNECT_TIMEOUT_MS = 12_000
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000
const DEFAULT_FTPS_TIMEOUT_MS = 20_000
const DEFAULT_UPLOAD_TIMEOUT_MS = 120_000
const DEFAULT_PUBLISH_TIMEOUT_MS = 8_000

export interface BambuDiscoveryDevice {
  manufacturer: 'Bambu Lab'
  model: string
  modelCode: string | null
  serial: string | null
  host: string | null
  name: string | null
  source: 'ssdp'
  profileId: string | null // 'bambu-a1' | 'bambu-a1-mini' | 'bambu-x1c' | null, без угадывания
  notes: string[]
}

export interface BambuDiscoveryResult {
  status: string
  devices: BambuDiscoveryDevice[]
  limitations: string[]
  interfaces: string[]
}

export interface BambuLanClientOptions {
  host: string
  serial: string
  accessCode: string
  onTelemetry?: (telemetry: PrinterTelemetry) => void
  onConnection?: (state: DeviceConnectionState, message: string | null) => void
  /** Optional explicit CA path; otherwise OrcaSlicer's resources/cert/printer.cer is located. */
  caPath?: string
  mqttPort?: number
  ftpsPort?: number
  connectTimeoutMs?: number
  requestTimeoutMs?: number
  ftpsTimeoutMs?: number
  uploadTimeoutMs?: number
}

export interface BambuStartPrintOptions {
  useAms?: boolean
  amsMapping?: number[]
  /** Per-filament AMS mapping details (ams_mapping_info) — newer firmware reads these. */
  amsMappingInfo?: Array<{ ams: number; targetColor: string; sourceColor: string; filamentType: string; filamentId: string }>
  bedType?: string
}

/** Machine-readable failure raised by this module. It never contains the access code. */
export class BambuProtocolError extends Error {
  readonly code: string

  constructor(code: string, detail?: string) {
    const clean = detail && detail.length > 0 ? `${code}: ${detail}` : code
    super(clean)
    this.name = 'BambuProtocolError'
    this.code = code
  }
}

type JsonRecord = Record<string, unknown>

type BambuMqttOptions = IClientOptions & Pick<TlsConnectionOptions, 'checkServerIdentity'> & { timeout?: number }

interface LocalIpv4Interface {
  name: string
  address: string
}

interface ModelMapping {
  model: string
  profileId: 'bambu-a1' | 'bambu-a1-mini' | 'bambu-x1c' | null
}

interface PendingConnect {
  resolve: (telemetry: PrinterTelemetry) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
  stage: 'connecting' | 'awaiting-report'
}

interface ReportWaiter {
  resolve: (telemetry: PrinterTelemetry) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

const MODEL_BY_CODE: Record<string, ModelMapping> = {
  N2S: { model: 'Bambu Lab A1', profileId: 'bambu-a1' },
  N1: { model: 'Bambu Lab A1 mini', profileId: 'bambu-a1-mini' },
  'BL-P001': { model: 'Bambu Lab X1 Carbon', profileId: 'bambu-x1c' },
  // These are real printer codes, but the application has no print profile for them.
  C11: { model: 'Bambu Lab P1P', profileId: null },
  C12: { model: 'Bambu Lab P1S', profileId: null },
  C13: { model: 'Bambu Lab X1E', profileId: null }
}

/**
 * Last-resort name matching. It recognises only advertised model names, never a
 * custom printer name that merely looks similar. Profile IDs are still assigned
 * only for the three profiles that exist in this application.
 */
const MODEL_BY_NAME: Array<{ pattern: RegExp; mapping: ModelMapping }> = [
  { pattern: /\bA1\s*[- ]?\s*mini\b/i, mapping: { model: 'Bambu Lab A1 mini', profileId: 'bambu-a1-mini' } },
  { pattern: /\bA1\b/i, mapping: { model: 'Bambu Lab A1', profileId: 'bambu-a1' } },
  { pattern: /\bX1\s*(?:carbon|x1c)\b|\bX1C\b/i, mapping: { model: 'Bambu Lab X1 Carbon', profileId: 'bambu-x1c' } },
  { pattern: /\bP1P\b/i, mapping: { model: 'Bambu Lab P1P', profileId: null } },
  { pattern: /\bP1S\b/i, mapping: { model: 'Bambu Lab P1S', profileId: null } },
  { pattern: /\bX1E\b/i, mapping: { model: 'Bambu Lab X1E', profileId: null } }
]

let discoveryActive = false

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function numberValue(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value.trim())
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function integerValue(value: unknown): number | null {
  const parsed = numberValue(value)
  return parsed === null ? null : Math.trunc(parsed)
}

function nonNegativeInteger(value: unknown): number | null {
  const parsed = integerValue(value)
  return parsed !== null && parsed >= 0 ? parsed : null
}

function idText(value: unknown): string | null {
  const asText = text(value)
  if (asText) return asText
  const asNumber = numberValue(value)
  return asNumber === null ? null : String(Math.trunc(asNumber))
}

function normalizeTimeout(value: number | undefined, fallback: number, minimum: number, maximum: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback
  return Math.min(maximum, Math.max(minimum, Math.floor(value)))
}

function errorDetail(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'string') return error
  try {
    return JSON.stringify(error)
  } catch {
    return 'unknown_error'
  }
}

function timeoutError(code: string): BambuProtocolError {
  return new BambuProtocolError(code, 'operation timed out')
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, code: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(timeoutError(code)), timeoutMs)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

/** Convert Bambu's RGBA string (`RRGGBBAA`) to `#RRGGBB`; no value means no colour. */
export function rgbaToHex(value: unknown): string | null {
  const raw = text(value)
  if (!raw || raw.length < 6) return null
  const head = raw.slice(0, 6)
  if (!/^[0-9a-fA-F]{6}$/.test(head)) return null
  return `#${head.toUpperCase()}`
}

function formatHmsCode(item: unknown): string | null {
  if (typeof item === 'string') return text(item)
  if (typeof item === 'number') return Number.isFinite(item) ? String(item) : null
  if (!isRecord(item)) return null

  const code = numberValue(item.code)
  const attr = numberValue(item.attr)
  if (code === null && attr === null) {
    return text(item.message) ?? text(item.msg) ?? text(item.error)
  }
  if (code === null) return attr === null ? null : String(Math.trunc(attr))

  // Bambu reports HMS as a pair of 32-bit halves. The canonical code shown by
  // Bambu Studio / OrcaSlicer is their 16-digit hex concatenation, grouped by four.
  if (
    attr !== null &&
    Number.isInteger(attr) &&
    Number.isInteger(code) &&
    attr >= 0 &&
    code >= 0 &&
    attr <= 0xffffffff &&
    code <= 0xffffffff
  ) {
    if (attr === 0 && code === 0) return null
    const hex = attr.toString(16).padStart(8, '0') + code.toString(16).padStart(8, '0')
    return hex.toUpperCase().replace(/(.{4})(?=.)/g, '$1_')
  }
  return String(Math.trunc(code))
}

function collectIssue(value: unknown, sink: string[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collectIssue(item, sink)
    return
  }
  if (isRecord(value)) {
    const code = text(value.code) ?? numberValue(value.code)?.toString()
    const message = text(value.message) ?? text(value.msg) ?? text(value.error)
    if (code || message) {
      const resolved = code && message ? `${code}: ${message}` : code ?? message
      if (resolved && resolved !== '0' && resolved.toLowerCase() !== 'none') sink.push(resolved)
      return
    }
    for (const nested of Object.values(value)) collectIssue(nested, sink)
    return
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    sink.push(String(value))
    return
  }
  const raw = text(value)
  if (raw && raw !== '0' && raw.toLowerCase() !== 'none') sink.push(raw)
}

function uniqueStrings(values: string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of values) {
    if (!seen.has(value)) {
      seen.add(value)
      result.push(value)
    }
  }
  return result
}

function collectHms(print: JsonRecord, root: JsonRecord): string[] {
  const codes: string[] = []
  for (const source of [root.hms, print.hms]) {
    if (!Array.isArray(source)) continue
    for (const item of source) {
      const formatted = formatHmsCode(item)
      if (formatted) codes.push(formatted)
    }
  }
  return uniqueStrings(codes)
}

/**
 * Real reports put some issues at the root (`errors`) and some in `print`
 * (`print_error`, `fail_reason`, `hms`). Only values that the printer actually
 * sent are returned; a zero error code is not an error.
 */
function collectErrors(print: JsonRecord, root: JsonRecord): string[] {
  const errors: string[] = []
  for (const source of [root.errors, print.errors]) {
    if (source !== undefined) collectIssue(source, errors)
  }

  const printError = numberValue(print.print_error)
  if (printError !== null && printError !== 0) errors.push(`print_error:${Math.trunc(printError)}`)

  const failReason = text(print.fail_reason)
  if (failReason && failReason !== '0' && failReason.toLowerCase() !== 'none') errors.push(failReason)

  const mcError = text(print.mc_print_error_code)
  if (mcError && mcError !== '0') errors.push(`mc_print_error_code:${mcError}`)

  return uniqueStrings(errors)
}

function filamentFromTray(
  tray: JsonRecord,
  id: string,
  slot: string,
  source: 'printer' | 'ams',
  remainingPercent: number | null
): DeviceFilament | null {
  const type = text(tray.tray_type)
  const rawCode = text(tray.tray_info_idx)
  if (!type && !rawCode) return null
  if (type && !rawCode && /^(unknown|none|n\/a|empty)$/i.test(type)) return null

  return {
    id,
    slot,
    type,
    name: text(tray.tray_sub_brands),
    color: rgbaToHex(tray.tray_color),
    colorName: null,
    nozzleMin: numberValue(tray.nozzle_temp_min),
    nozzleMax: numberValue(tray.nozzle_temp_max),
    remainingPercent,
    source,
    rawCode
  }
}

function remainingFromTray(tray: JsonRecord, externalSpool: boolean): number | null {
  const raw = numberValue(tray.remain)
  if (raw === null || raw < 0 || raw > 100) return null
  // The A1's vt_tray commonly reports 0 even when it has no percentage at all.
  // Never present that as "0 % remaining" for an external spool.
  if (externalSpool && raw <= 0) return null
  return Math.round(raw)
}

function collectFilaments(print: JsonRecord): DeviceFilament[] {
  const result: DeviceFilament[] = []

  if (isRecord(print.vt_tray)) {
    const filament = filamentFromTray(
      print.vt_tray,
      'vt_tray',
      'External spool',
      'printer',
      remainingFromTray(print.vt_tray, true)
    )
    if (filament) result.push(filament)
  }

  const amsValue = print.ams
  const units = isRecord(amsValue) && Array.isArray(amsValue.ams)
    ? amsValue.ams
    : Array.isArray(amsValue)
      ? amsValue
      : []
  units.forEach((unit, unitIndex) => {
    if (!isRecord(unit) || !Array.isArray(unit.tray)) return
    unit.tray.forEach((tray, trayIndex) => {
      if (!isRecord(tray)) return
      const rawTrayId = idText(tray.id)
      const idSuffix = rawTrayId ?? String(trayIndex)
      const displaySlot = rawTrayId && /^\d+$/.test(rawTrayId)
        ? String(Number(rawTrayId) + 1)
        : rawTrayId ?? String(trayIndex + 1)
      const filament = filamentFromTray(
        tray,
        `ams-${unitIndex}-tray-${idSuffix}`,
        `AMS ${unitIndex + 1} Tray ${displaySlot}`,
        'ams',
        remainingFromTray(tray, false)
      )
      if (filament) result.push(filament)
    })
  })

  return result
}

/** Bambu packs many print options into `print.cfg` as a hex bitfield (bit 18 = auto switch filament). */
function flagBit(value: unknown, index: number): boolean | null {
  const raw = text(value)
  if (!raw) return null
  try {
    const parsed = BigInt('0x' + raw.replace(/^0x/i, '').trim())
    return ((parsed >> BigInt(index)) & 1n) === 1n
  } catch {
    return null
  }
}

export function parseBambuReport(report: unknown): {
  telemetry: Omit<PrinterTelemetry, 'receivedAt' | 'freshness'>
  filaments: DeviceFilament[]
} {
  const root = isRecord(report) ? report : {}
  const print = isRecord(root.print) ? root.print : {}

  const remainingMinutes = numberValue(print.mc_remaining_time)
  const remainingSeconds = remainingMinutes !== null && remainingMinutes >= 0
    ? Math.round(remainingMinutes * 60)
    : null
  const wifi = text(print.wifi_signal) ?? numberValue(print.wifi_signal)?.toString() ?? null

  return {
    telemetry: {
      gcodeState: text(print.gcode_state),
      progress: numberValue(print.mc_percent),
      nozzleTemp: numberValue(print.nozzle_temper),
      nozzleTarget: numberValue(print.nozzle_target_temper),
      bedTemp: numberValue(print.bed_temper),
      bedTarget: numberValue(print.bed_target_temper),
      remainingSeconds,
      layer: integerValue(print.layer_num),
      totalLayers: nonNegativeInteger(print.total_layer_num),
      jobName: text(print.subtask_name),
      jobFile: text(print.gcode_file),
      wifiSignal: wifi,
      errors: collectErrors(print, root),
      hmsCodes: collectHms(print, root),
      autoSwitchFilament: flagBit(print.cfg, 18)
    },
    filaments: collectFilaments(print)
  }
}

/** Merge Bambu's partial MQTT reports without replacing known values by null. */
export function mergeBambuReports(previous: unknown, incoming: unknown): JsonRecord {
  const base = isRecord(previous) ? previous : {}
  const next = isRecord(incoming) ? incoming : {}
  const merged: JsonRecord = { ...base }
  for (const [key, value] of Object.entries(next)) {
    if (value === null || value === undefined) continue
    merged[key] = isRecord(value) && isRecord(merged[key])
      ? mergeBambuReports(merged[key], value)
      : value
  }
  return merged
}

function parseIpv4Host(value: string | null): string | null {
  if (!value) return null
  const candidate = value.trim()
  if (!candidate) return null
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(candidate) ? candidate : `http://${candidate}`
  try {
    const parsed = new URL(withScheme)
    const hostname = parsed.hostname.replace(/^\[|\]$/g, '')
    return isIP(hostname) === 4 ? hostname : null
  } catch {
    return null
  }
}

function normalizeSourceIp(value: string | undefined): string | null {
  if (!value) return null
  const withoutMappedPrefix = value.replace(/^::ffff:/i, '')
  return isIP(withoutMappedPrefix) === 4 ? withoutMappedPrefix : null
}

function modelFromName(name: string | null): ModelMapping | null {
  if (!name) return null
  for (const entry of MODEL_BY_NAME) {
    if (entry.pattern.test(name)) return entry.mapping
  }
  return null
}

function modelFromCode(code: string | null): ModelMapping | null {
  if (!code) return null
  return MODEL_BY_CODE[code.toUpperCase()] ?? null
}

/**
 * Parse one Bambu SSDP NOTIFY or M-SEARCH response. Returns null for anything
 * that is not a Bambu announcement, so generic UPnP devices cannot slip into the
 * device list.
 */
export function parseSsdpPayload(payload: string, sourceIp?: string): BambuDiscoveryDevice | null {
  if (typeof payload !== 'string') return null
  const normalized = payload.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')
  if (lines.length === 0) return null

  const first = lines[0].trim()
  const hasStatusLine = /^(NOTIFY|HTTP\/1\.[01]\s|M-SEARCH)\b/i.test(first)
  if (hasStatusLine && !/^(NOTIFY|HTTP\/|M-SEARCH)\b/i.test(first)) return null

  const headers = new Map<string, string>()
  for (const line of (hasStatusLine ? lines.slice(1) : lines)) {
    if (!line.trim() || /^[ \t]/.test(line)) continue
    const separator = line.indexOf(':')
    if (separator <= 0) continue
    const key = line.slice(0, separator).trim().toLowerCase()
    const value = line.slice(separator + 1).trim()
    if (key) headers.set(key, value)
  }

  const header = (name: string): string | null => text(headers.get(name.toLowerCase()))

  const modelCode = header('DevModel.bambu.com')
  const name = header('DevName.bambu.com')
  const connectMode = header('DevConnect.bambu.com')
  const usn = header('USN')
  const location = header('Location')
  const nt = header('NT')
  const server = header('Server')

  const isBambu = Boolean(
    modelCode ||
    name ||
    connectMode ||
    /\bbambu\b/i.test(nt ?? '') ||
    /\bbambu\b/i.test(server ?? '') ||
    /\bbambu(?:lab)?\b/i.test(location ?? '')
  )
  if (!isBambu) return null

  const notes: string[] = []
  const rawSerial = usn?.replace(/^uuid:/i, '').trim() ?? ''
  const serial = /^[A-Za-z0-9._-]{1,128}$/.test(rawSerial) ? rawSerial : null
  if (rawSerial && !serial) notes.push('SSDP содержит недопустимый серийный номер; значение проигнорировано.')
  if (!serial) notes.push('SSDP не сообщил серийный номер.')

  const host = parseIpv4Host(location) ?? normalizeSourceIp(sourceIp)
  if (!host) notes.push('Не удалось определить IPv4-адрес принтера из SSDP.')

  const code = modelCode ? modelCode.trim().toUpperCase() : null
  const byCode = modelFromCode(code)
  const byName = modelFromName(name)
  const mapping = byCode ?? byName
  let model: string
  let profileId: string | null = null

  if (mapping) {
    model = mapping.model
    profileId = mapping.profileId
    if (!byCode && byName) notes.push('Код модели не указан; модель распознана по имени.')
    if (!profileId) notes.push('Модель распознана, но профиля печати для неё в приложении нет.')
  } else if (code) {
    // The code is factual; do not turn it into a made-up marketing name.
    model = code
    notes.push(`Код модели ${code} не распознан; profileId не назначен.`)
  } else {
    model = 'Bambu Lab 3D printer'
    notes.push('Модель не распознана; profileId не назначен.')
  }

  if (connectMode && !/^(lan|local)$/i.test(connectMode)) {
    notes.push(`SSDP сообщает режим подключения «${connectMode}»; LAN-доступ может требовать код доступа.`)
  }

  return {
    manufacturer: 'Bambu Lab',
    model,
    modelCode: code,
    serial,
    host,
    name,
    source: 'ssdp',
    profileId,
    notes
  }
}

function listLocalIpv4Interfaces(): LocalIpv4Interface[] {
  const seen = new Set<string>()
  const result: LocalIpv4Interface[] = []
  try {
    for (const [name, entries] of Object.entries(networkInterfaces())) {
      for (const entry of entries ?? []) {
        if (entry.internal) continue
        const family = String(entry.family)
        if (family !== 'IPv4' && family !== '4') continue
        const address = entry.address
        if (isIP(address) !== 4) continue
        if (address === '0.0.0.0' || address.startsWith('127.') || address.startsWith('169.254.')) continue
        if (address.startsWith('224.') || address.startsWith('239.') || address === '255.255.255.255') continue
        if (seen.has(address)) continue
        seen.add(address)
        result.push({ name, address })
      }
    }
  } catch {
    // A missing network stack simply leaves the caller with no interfaces.
  }
  return result.sort((left, right) => left.address.localeCompare(right.address))
}

function buildMSearch(port: number): Buffer {
  return Buffer.from([
    'M-SEARCH * HTTP/1.1',
    `HOST: ${SSDP_MULTICAST}:${port}`,
    'MAN: "ssdp:discover"',
    'MX: 2',
    'ST: urn:bambulab-com:device:3dprinter:1',
    'User-Agent: 3dprintAI/1.0 UPnP/1.1',
    '',
    ''
  ].join('\r\n'), 'utf8')
}

function bindUdpSocket(socket: DgramSocket, port: number): Promise<{ ok: boolean; error?: Error }> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (result: { ok: boolean; error?: Error }) => {
      if (settled) return
      settled = true
      socket.removeListener('error', onError)
      resolve(result)
    }
    const onError = (error: Error) => finish({ ok: false, error })
    socket.once('error', onError)
    try {
      socket.bind({ port, address: '0.0.0.0', exclusive: false }, () => finish({ ok: true }))
    } catch (error) {
      finish({ ok: false, error: error instanceof Error ? error : new Error(String(error)) })
    }
  })
}

function sendUdp(socket: DgramSocket, message: Buffer, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      socket.send(message, 0, message.length, port, SSDP_MULTICAST, (error) => {
        if (error) reject(error)
        else resolve()
      })
    } catch (error) {
      reject(error)
    }
  })
}

async function closeUdpSocket(socket: DgramSocket): Promise<void> {
  return new Promise((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      resolve()
    }, 250)
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve()
    }
    try {
      socket.removeAllListeners()
      // Keep close errors observable without turning them into uncaught events.
      socket.on('error', () => undefined)
      socket.close(() => finish())
    } catch {
      finish()
    }
  })
}

async function sendSearches(
  sockets: DgramSocket[],
  interfaces: LocalIpv4Interface[],
  limitations: string[]
): Promise<void> {
  let interfaceErrors = 0
  let sendErrors = 0
  for (const socket of sockets) {
    for (const iface of interfaces) {
      try {
        socket.setMulticastInterface(iface.address)
      } catch {
        interfaceErrors += 1
      }
      for (const port of SSDP_PORTS) {
        try {
          await sendUdp(socket, buildMSearch(port), port)
        } catch {
          sendErrors += 1
        }
      }
    }
  }
  if (interfaceErrors > 0) {
    limitations.push('Не удалось выбрать multicast-интерфейс для части M-SEARCH; отправка выполнена через интерфейс по умолчанию.')
  }
  if (sendErrors > 0) {
    limitations.push('Часть M-SEARCH пакетов не отправлена; SSDP-обнаружение могло быть неполным.')
  }
}

function mergeDiscoveryDevices(devices: BambuDiscoveryDevice[]): BambuDiscoveryDevice[] {
  const result: BambuDiscoveryDevice[] = []
  for (const device of devices) {
    const serialKey = device.serial?.toLowerCase()
    const index = result.findIndex((existing) => {
      const existingSerial = existing.serial?.toLowerCase()
      if (serialKey && existingSerial) return serialKey === existingSerial
      if (!device.host || existing.host !== device.host) return false
      return !serialKey || !existingSerial
    })
    if (index < 0) {
      result.push({ ...device, notes: [...device.notes] })
      continue
    }

    const current = result[index]
    result[index] = {
      ...current,
      // A newer DHCP address or announcement replaces the stale one, but a known
      // profile/model must not regress to an unknown code from a partial packet.
      host: device.host ?? current.host,
      name: device.name ?? current.name,
      serial: device.serial ?? current.serial,
      modelCode: device.modelCode ?? current.modelCode,
      model: device.profileId || !current.profileId ? device.model : current.model,
      profileId: current.profileId ?? device.profileId,
      notes: uniqueStrings([...current.notes, ...device.notes])
    }
  }
  return result
}

function appendLimitations(target: string[], additions: string[]): void {
  for (const item of additions) {
    if (item && !target.includes(item)) target.push(item)
  }
}

async function runDiscovery(timeoutMs: number, interfaces: LocalIpv4Interface[]): Promise<BambuDiscoveryResult> {
  const limitations: string[] = []
  const devices: BambuDiscoveryDevice[] = []
  const sockets: DgramSocket[] = []
  const timers: Array<ReturnType<typeof setTimeout>> = []
  const interfaceAddresses = interfaces.map((entry) => entry.address)

  if (interfaces.length === 0) {
    return {
      status: 'discovery_interface_unavailable',
      devices: [],
      limitations: ['Не найдено активных IPv4-интерфейсов для SSDP-обнаружения.'],
      interfaces: []
    }
  }

  try {
    for (const port of SSDP_PORTS) {
      let socket: DgramSocket
      try {
        socket = dgram.createSocket({ type: 'udp4', reuseAddr: true })
      } catch (error) {
        limitations.push(`Не удалось создать UDP-сокет для порта ${port}: ${errorDetail(error)}`)
        continue
      }

      socket.on('error', (error) => {
        const code = (error as NodeJS.ErrnoException).code
        limitations.push(`Ошибка UDP-сокета (порт ${port})${code ? `: ${code}` : ''}.`)
      })
      socket.on('message', (message: Buffer, remote: RemoteInfo) => {
        const device = parseSsdpPayload(message.toString('utf8'), remote.address)
        if (device) devices.push(device)
      })

      try {
        socket.setBroadcast(true)
      } catch {
        // Not required for multicast M-SEARCH.
      }

      const bound = await bindUdpSocket(socket, port)
      if (!bound.ok) {
        const code = (bound.error as NodeJS.ErrnoException | undefined)?.code
        const reason = code === 'EADDRINUSE' || code === 'EACCES'
          ? 'порт занят или доступ запрещён'
          : errorDetail(bound.error)
        limitations.push(`UDP-порт ${port} недоступен (${reason}); SSDP-обнаружение на нём пропущено.`)
        await closeUdpSocket(socket)
        continue
      }

      sockets.push(socket)
      try {
        socket.setMulticastTTL(2)
      } catch {
        // Platform-specific tuning only.
      }

      let memberships = 0
      let membershipErrors = 0
      for (const iface of interfaces) {
        try {
          socket.addMembership(SSDP_MULTICAST, iface.address)
          memberships += 1
        } catch {
          membershipErrors += 1
        }
      }
      if (memberships === 0) {
        limitations.push(`Не удалось подписаться на multicast для порта ${port}; возможны только unicast-ответы на M-SEARCH.`)
      } else if (membershipErrors > 0) {
        limitations.push(`Multicast-подписка на порту ${port} не удалась для части IPv4-интерфейсов.`)
      }
    }

    if (sockets.length === 0) {
      return {
        status: 'discovery_unavailable',
        devices: [],
        limitations: uniqueStrings([
          ...limitations,
          'Ни один SSDP-порт не удалось открыть; проверьте firewall и занятость UDP 1990/2021.'
        ]),
        interfaces: interfaceAddresses
      }
    }

    await sendSearches(sockets, interfaces, limitations)
    // UDP is lossy; one quiet retry materially improves discovery without
    // keeping any interval alive after the operation.
    if (timeoutMs >= 700) {
      timers.push(setTimeout(() => {
        void sendSearches(sockets, interfaces, limitations)
      }, Math.min(1_000, Math.floor(timeoutMs / 2))))
    }

    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs)
      timers.push(timer)
    })

    const unique = mergeDiscoveryDevices(devices)
    if (unique.length === 0) {
      appendLimitations(limitations, [
        `Bambu-принтеры не ответили за ${timeoutMs} мс. Проверьте, что принтер в той же сети, включён LAN-режим и Windows Firewall разрешает UDP 1990/2021.`
      ])
      return {
        status: 'discovery_timeout',
        devices: [],
        limitations: uniqueStrings(limitations),
        interfaces: interfaceAddresses
      }
    }

    return {
      status: 'discovery_available',
      devices: unique,
      limitations: uniqueStrings(limitations),
      interfaces: interfaceAddresses
    }
  } finally {
    for (const timer of timers) clearTimeout(timer)
    await Promise.all(sockets.map((socket) => closeUdpSocket(socket)))
  }
}

/**
 * Discover Bambu printers over SSDP. This function never rejects: port conflicts,
 * firewall blocks and missing interfaces are reported through `status` and
 * `limitations`. Only one discovery may run at a time.
 */
export async function discoverBambuPrinters(timeoutMs: number = DEFAULT_DISCOVERY_TIMEOUT_MS): Promise<BambuDiscoveryResult> {
  const interfaces = listLocalIpv4Interfaces()
  if (discoveryActive) {
    return {
      status: 'discovery_in_progress',
      devices: [],
      limitations: ['SSDP-обнаружение уже выполняется; повторный запуск не начат.'],
      interfaces: interfaces.map((entry) => entry.address)
    }
  }

  const timeout = normalizeTimeout(timeoutMs, DEFAULT_DISCOVERY_TIMEOUT_MS, 250, 30_000)
  discoveryActive = true
  try {
    return await runDiscovery(timeout, interfaces)
  } catch (error) {
    return {
      status: 'discovery_error',
      devices: [],
      limitations: [`SSDP-обнаружение завершилось ошибкой: ${errorDetail(error)}`],
      interfaces: interfaces.map((entry) => entry.address)
    }
  } finally {
    discoveryActive = false
  }
}

/** Candidate CA files shipped by OrcaSlicer on Windows. */
export function findBambuCaCertificate(): string | null {
  const candidates: string[] = []
  const add = (root: string | undefined, ...parts: string[]) => {
    if (root) candidates.push(join(root, ...parts))
  }
  add(process.env.ProgramFiles || 'C:\\Program Files', 'OrcaSlicer', 'resources', 'cert', 'printer.cer')
  add(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'OrcaSlicer', 'resources', 'cert', 'printer.cer')
  add(process.env.LOCALAPPDATA, 'Programs', 'OrcaSlicer', 'resources', 'cert', 'printer.cer')
  add(process.env.LOCALAPPDATA, 'OrcaSlicer', 'resources', 'cert', 'printer.cer')

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

async function readBambuCa(caPath?: string): Promise<Buffer> {
  const path = caPath?.trim() || findBambuCaCertificate()
  if (!path) throw new BambuProtocolError('bambu_ca_bundle_unavailable', 'OrcaSlicer resources/cert/printer.cer not found')
  let contents: Buffer
  try {
    contents = await readFile(path)
  } catch (error) {
    throw new BambuProtocolError('bambu_ca_bundle_unavailable', errorDetail(error))
  }
  if (!contents.includes(Buffer.from('BEGIN CERTIFICATE'))) {
    throw new BambuProtocolError('bambu_ca_bundle_invalid', 'printer.cer is not a PEM certificate bundle')
  }
  return contents
}

/** Strictly true only for names that can be passed verbatim to `STOR /name`. */
export function isSafeBambuRemoteName(name: string): boolean {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= MAX_REMOTE_NAME_LENGTH &&
    SAFE_REMOTE_NAME.test(name) &&
    name !== '.' &&
    name !== '..'
  )
}

/**
 * Turn an arbitrary file name into a safe Bambu remote name. Path separators,
 * spaces and non-ASCII characters become `_`, leading dots are removed, and the
 * result is capped to a safe length. The caller receives the actual name used.
 */
export function sanitizeBambuRemoteName(name: string): string {
  if (typeof name !== 'string') throw new BambuProtocolError('bambu_unsafe_remote_name')
  const trimmed = name.trim()
  const extensionMatch = trimmed.match(/\.[A-Za-z0-9]{1,12}$/)
  const extension = extensionMatch?.[0] ?? ''
  const stem = (extension ? trimmed.slice(0, -extension.length) : trimmed)
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._]+/, '')
  const safeStem = stem || 'file'
  const safe = `${safeStem}${extension}`
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .slice(0, MAX_REMOTE_NAME_LENGTH)
  if (!safe || safe === '.' || safe === '..' || !SAFE_REMOTE_NAME.test(safe)) {
    throw new BambuProtocolError('bambu_unsafe_remote_name')
  }
  return safe
}

function normalizeBedType(value: string | undefined): string {
  const raw = value?.trim()
  if (!raw) return 'textured_plate'
  const known: Record<string, string> = {
    'Textured PEI Plate': 'textured_plate',
    'Cool Plate': 'cool_plate',
    'Engineering Plate': 'engineering_plate'
  }
  return known[raw] ?? raw
}

/**
 * Build the exact `project_file` payload. It only prepares an MQTT command;
 * publishing it is not proof that printing started.
 */
export function buildBambuProjectFilePayload(
  remoteName: string,
  options: BambuStartPrintOptions = {},
  sequenceId = '0'
): JsonRecord {
  if (!isSafeBambuRemoteName(remoteName)) {
    throw new BambuProtocolError('bambu_unsafe_remote_name')
  }
  const mapping = options.amsMapping && options.amsMapping.length > 0 ? [...options.amsMapping] : [0]
  if (!mapping.every((entry) => Number.isInteger(entry) && entry >= -1 && entry <= 255)) {
    throw new BambuProtocolError('bambu_invalid_ams_mapping')
  }

  return {
    print: {
      sequence_id: /^\d+$/.test(sequenceId) ? Number(sequenceId) : sequenceId,
      command: 'project_file',
      param: BAMBU_PRINT_TARGET,
      url: `ftp:///${remoteName}`,
      subtask_name: remoteName,
      profile_id: '0',
      project_id: '0',
      subtask_id: '0',
      task_id: '0',
      timelapse: false,
      bed_leveling: false,
      auto_bed_leveling: 0,
      flow_cali: false,
      extrude_cali_flag: 0,
      vibration_cali: false,
        layer_inspect: false,
        use_ams: options.useAms === true,
        // Bambu Studio passes the AMS mapping as a JSON string in PrintParams
        // (task_ams_mapping). The A1 firmware fails to parse a multicolour
        // project_file when ams_mapping arrives as a raw JSON array.
        ams_mapping: JSON.stringify(mapping),
        // Newer Bambu Studio also sends the per-filament v1 mapping (ams_id/slot_id)
        // and mapping info. Without them the firmware ignored ams_mapping on the A1
        // and kept printing with tray 1.
        ams_mapping2: JSON.stringify(mapping.map((slot) => (slot >= 0 && slot <= 255
          ? { ams_id: Math.floor(slot / 4), slot_id: slot % 4 }
          : { ams_id: 255, slot_id: 255 }))),
        ...(options.amsMappingInfo?.length ? { ams_mapping_info: JSON.stringify(options.amsMappingInfo) } : {}),
        bed_type: normalizeBedType(options.bedType)
    }
  }
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256')
  const stream = createReadStream(path)
  try {
    for await (const chunk of stream) hash.update(chunk as Buffer)
  } finally {
    stream.destroy()
  }
  return hash.digest('hex')
}

function classifyMqttFailure(error: unknown): { code: string; state: DeviceConnectionState; message: string } {
  const detail = errorDetail(error).toLowerCase()
  const rawCode = (error as { code?: unknown } | null)?.code
  const numericCode = typeof rawCode === 'number' ? rawCode : null

  if (
    numericCode === 4 ||
    numericCode === 5 ||
    /not auth|bad user|bad username|bad password|unauthori[sz]ed/.test(detail)
  ) {
    return {
      code: 'bambu_mqtt_auth_failed',
      state: 'auth_required',
      message: 'Принтер отклонил код доступа. Проверьте код в настройках устройства.'
    }
  }
  if (/certificate|cert_|tls|ssl|unable_to_verify|self.signed|altname/.test(detail)) {
    return {
      code: 'bambu_mqtt_tls_failed',
      state: 'error',
      message: 'Не удалось проверить TLS-сертификат принтера. Проверьте, что OrcaSlicer установлен и printer.cer доступен.'
    }
  }
  if (/econnrefused|ehostunreach|enetunreach|etimedout|timeout|timed out/.test(detail)) {
    return {
      code: 'bambu_mqtt_unreachable',
      state: 'error',
      message: 'Принтер недоступен по MQTT. Проверьте IP-адрес, LAN-режим и firewall порта 8883.'
    }
  }
  return {
    code: 'bambu_mqtt_error',
    state: 'error',
    message: 'Не удалось подключиться к принтеру по MQTT.'
  }
}

function isAuthFtpError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  if (typeof code === 'number' && (code === 530 || code === 532)) return true
  return /login incorrect|not logged in|530|authentication/i.test(errorDetail(error))
}

function isTlsError(error: unknown): boolean {
  return /certificate|cert_|tls|ssl|unable_to_verify|self.signed|altname|econnreset.*tls/i.test(errorDetail(error))
}

function isProtocolTimeout(error: unknown, code: string): boolean {
  return error instanceof BambuProtocolError && error.code === code
}

/**
 * Bambu LAN client for one printer. It opens a fresh MQTT session on `connect`,
 * subscribes to `device/<serial>/report`, and sends `pushall`; the first real
 * report (not merely CONNACK) resolves the connection promise.
 */
export class BambuLanClient {
  private readonly host: string
  private readonly serial: string
  private readonly accessCode: string
  private readonly options: BambuLanClientOptions

  private client: MqttClient | null = null
  private pendingConnect: PendingConnect | null = null
  private statusWaiters = new Set<ReportWaiter>()
  private publishCancellations = new Set<(error: Error) => void>()
  /** A confirmed MQTT session, possibly still waiting for the first report. */
  private mqttConnected = false
  /** A confirmed MQTT session plus at least one real telemetry report. */
  private connected = false
  private manualClose = false
  private generation = 0
  private sequence = 0
  private accumulated: JsonRecord = {}
  private lastTelemetry: PrinterTelemetry | null = null
  private lastFilaments: DeviceFilament[] = []

  constructor(options: BambuLanClientOptions) {
    this.options = options
    this.host = String(options.host ?? '').trim()
    this.serial = String(options.serial ?? '').trim()
    this.accessCode = String(options.accessCode ?? '').trim()
  }

  get isConnected(): boolean {
    return this.connected
  }

  get telemetry(): PrinterTelemetry | null {
    return this.lastTelemetry
  }

  get filaments(): DeviceFilament[] {
    return this.lastFilaments
  }

  private assertConfigured(): void {
    if (!this.host) throw new BambuProtocolError('bambu_host_missing')
    if (!this.serial || !/^[A-Za-z0-9._-]{1,128}$/.test(this.serial)) {
      throw new BambuProtocolError('bambu_serial_invalid')
    }
    if (!this.accessCode) throw new BambuProtocolError('bambu_access_code_missing')
  }

  private redact(detail: string): string {
    if (!this.accessCode) return detail
    return detail.split(this.accessCode).join('<redacted>')
  }

  private protocolError(code: string, detail?: unknown): BambuProtocolError {
    if (detail instanceof BambuProtocolError) return detail
    return new BambuProtocolError(code, this.redact(detail === undefined ? '' : errorDetail(detail)))
  }

  private emitConnection(state: DeviceConnectionState, message: string | null): void {
    try {
      this.options.onConnection?.(state, message)
    } catch {
      // A UI callback must never break the protocol state machine.
    }
  }

  private emitTelemetry(telemetry: PrinterTelemetry): void {
    try {
      this.options.onTelemetry?.(telemetry)
    } catch {
      // A UI callback must never break the protocol state machine.
    }
  }

  private isCurrent(generation: number): boolean {
    return this.client !== null && this.generation === generation
  }

  private nextSequenceId(): string {
    const value = String(this.sequence)
    this.sequence += 1
    return value
  }

  private createMqttOptions(ca: Buffer, timeoutMs: number): BambuMqttOptions {
    // mqtt.js forwards TLS options to tls.connect(). checkServerIdentity is not
    // declared on IClientOptions, but it is a valid tls.ConnectionOptions field.
    const options: BambuMqttOptions = {
      host: this.host,
      port: this.options.mqttPort ?? MQTT_PORT,
      protocol: 'mqtts',
      protocolVersion: 4,
      protocolId: 'MQTT',
      username: 'bblp',
      password: this.accessCode,
      ca: [ca],
      servername: this.serial,
      rejectUnauthorized: true,
      // Bambu's CA is an internal CA without a hostname SAN. Chain validation
      // stays enabled; only the hostname comparison is intentionally skipped.
      checkServerIdentity: () => undefined,
      connectTimeout: Math.min(timeoutMs, 30_000),
      timeout: Math.min(timeoutMs, 20_000),
      reconnectPeriod: 0,
      clean: true,
      keepalive: 30,
      clientId: `d3pai_${randomBytes(6).toString('hex')}`,
      resubscribe: false,
      queueQoSZero: false
    }
    return options
  }

  private attachClientListeners(client: MqttClient, generation: number): void {
    client.on('connect', () => this.handleMqttConnect(generation))
    client.on('message', (topic, payload) => this.handleMqttMessage(generation, topic, payload))
    client.on('error', (error) => this.handleMqttError(generation, error))
    client.on('close', () => this.handleMqttClose(generation))
  }

  private handleMqttConnect(generation: number): void {
    if (!this.isCurrent(generation)) return
    const client = this.client
    if (!client) return
    this.mqttConnected = true
    if (this.pendingConnect) this.pendingConnect.stage = 'awaiting-report'

    client.subscribe(BAMBU_REPORT_TOPIC(this.serial), { qos: 1 }, (error, granted) => {
      if (!this.isCurrent(generation)) return
      if (error) {
        this.failPendingConnect(
          'bambu_mqtt_subscribe_failed',
          'error',
          'Принтер не разрешил подписку на телеметрию.'
        )
        return
      }
      if (!granted || granted.length === 0 || granted.some((entry) => entry.qos === 128)) {
        this.failPendingConnect(
          'bambu_mqtt_subscribe_rejected',
          'error',
          'Принтер отклонил подписку на телеметрию.'
        )
        return
      }

      const payload = {
        pushing: {
          sequence_id: this.nextSequenceId(),
          command: 'pushall'
        }
      }
      void this.publishJson(BAMBU_REQUEST_TOPIC(this.serial), payload, DEFAULT_PUBLISH_TIMEOUT_MS).catch(() => {
        if (!this.pendingConnect) return
        this.failPendingConnect(
          'bambu_mqtt_report_request_failed',
          'error',
          'Не удалось запросить телеметрию принтера.'
        )
      })
    })
  }

  private handleMqttMessage(generation: number, topic: string, payload: Buffer): void {
    if (!this.isCurrent(generation)) return
    if (topic !== BAMBU_REPORT_TOPIC(this.serial)) return

    let parsed: unknown
    try {
      parsed = JSON.parse(payload.toString('utf8').replace(/^\uFEFF/, ''))
    } catch {
      return
    }
    if (!isRecord(parsed) || !isRecord(parsed.print)) return

    const print = parsed.print
    const telemetryKeys = [
      'gcode_state',
      'mc_percent',
      'nozzle_temper',
      'nozzle_target_temper',
      'bed_temper',
      'bed_target_temper',
      'mc_remaining_time',
      'layer_num',
      'total_layer_num',
      'subtask_name',
      'gcode_file',
      'wifi_signal',
      'hms',
      'print_error',
      'fail_reason',
      'mc_print_error_code',
      'vt_tray',
      'ams'
    ]
    if (!telemetryKeys.some((key) => Object.prototype.hasOwnProperty.call(print, key))) return

    this.accumulated = mergeBambuReports(this.accumulated, parsed)
    const parsedReport = parseBambuReport(this.accumulated)
    const telemetry: PrinterTelemetry = {
      ...parsedReport.telemetry,
      receivedAt: new Date().toISOString(),
      freshness: 'live'
    }
    this.lastTelemetry = telemetry
    this.lastFilaments = parsedReport.filaments

    if (this.pendingConnect) {
      // The first real report is what makes the connection usable. Resolve the
      // waiter before invoking user callbacks, so a callback can already call
      // requestStatus()/startPrint() against a fully connected client.
      this.resolvePendingConnect(telemetry)
    } else {
      this.resolveStatusWaiters(telemetry)
    }
    this.emitTelemetry(telemetry)
  }

  private resolvePendingConnect(telemetry: PrinterTelemetry): void {
    const pending = this.pendingConnect
    if (!pending) return
    this.pendingConnect = null
    clearTimeout(pending.timer)
    this.connected = true
    this.emitConnection('online', 'Принтер на связи')
    pending.resolve(telemetry)
  }

  private failPendingConnect(code: string, state: DeviceConnectionState, message: string): void {
    const pending = this.pendingConnect
    this.pendingConnect = null
    if (pending) {
      clearTimeout(pending.timer)
      pending.reject(this.protocolError(code))
    }
    this.rejectStatusWaiters(code)
    this.closeClientQuietly()
    this.emitConnection(state, message)
  }

  private handleMqttError(generation: number, error: unknown): void {
    if (!this.isCurrent(generation)) return
    const failure = classifyMqttFailure(error)
    if (this.pendingConnect) {
      this.failPendingConnect(failure.code, failure.state, failure.message)
      return
    }
    if (!this.connected && !this.mqttConnected) return
    this.connected = false
    this.mqttConnected = false
    this.rejectStatusWaiters(failure.code)
    this.closeClientQuietly()
    this.emitConnection(failure.state, failure.message)
  }

  private handleMqttClose(generation: number): void {
    if (!this.isCurrent(generation)) return
    if (this.pendingConnect) {
      this.failPendingConnect(
        'bambu_mqtt_closed',
        'error',
        'Принтер закрыл MQTT-соединение до получения телеметрии.'
      )
      return
    }
    if (!this.connected && !this.mqttConnected) return
    this.connected = false
    this.mqttConnected = false
    this.rejectStatusWaiters('bambu_mqtt_closed')
    this.closeClientQuietly()
    this.emitConnection(this.manualClose ? 'offline' : 'error', this.manualClose ? null : 'MQTT-соединение с принтером потеряно.')
  }

  private resolveStatusWaiters(telemetry: PrinterTelemetry): void {
    if (this.statusWaiters.size === 0) return
    const waiters = [...this.statusWaiters]
    this.statusWaiters.clear()
    for (const waiter of waiters) {
      clearTimeout(waiter.timer)
      waiter.resolve(telemetry)
    }
  }

  private rejectStatusWaiters(code: string): void {
    if (this.statusWaiters.size === 0) return
    const waiters = [...this.statusWaiters]
    this.statusWaiters.clear()
    for (const waiter of waiters) {
      clearTimeout(waiter.timer)
      waiter.reject(this.protocolError(code))
    }
  }

  private cancelPendingPublishes(code: string): void {
    if (this.publishCancellations.size === 0) return
    const cancellations = [...this.publishCancellations]
    this.publishCancellations.clear()
    for (const cancel of cancellations) cancel(this.protocolError(code))
  }

  private closeClientQuietly(): void {
    const client = this.client
    this.client = null
    this.generation += 1
    this.connected = false
    this.mqttConnected = false
    this.rejectStatusWaiters('bambu_mqtt_closed')
    this.cancelPendingPublishes('bambu_mqtt_closed')
    if (!client) return
    try {
      client.removeAllListeners()
      // The transport may emit a late socket/TLS error after we already closed
      // it. Keep a sink so a failed connection can never crash Electron main.
      client.on('error', () => undefined)
      void client.endAsync(true).catch(() => undefined)
    } catch {
      // The socket may already be closed.
    }
  }

  private async endClient(client: MqttClient): Promise<void> {
    try {
      client.removeAllListeners()
      client.on('error', () => undefined)
      await withTimeout(client.endAsync(true), 1_000, 'bambu_mqtt_disconnect_timeout')
    } catch {
      // Disconnect is best-effort; no timers or sockets are intentionally left behind.
    }
  }

  private async stopCurrentClient(): Promise<void> {
    const pending = this.pendingConnect
    this.pendingConnect = null
    if (pending) {
      clearTimeout(pending.timer)
      pending.reject(this.protocolError('bambu_disconnected'))
    }
    this.rejectStatusWaiters('bambu_disconnected')
    this.cancelPendingPublishes('bambu_disconnected')

    const client = this.client
    this.client = null
    this.generation += 1
    this.connected = false
    this.mqttConnected = false
    if (client) await this.endClient(client)
  }

  async connect(timeoutMs: number = this.options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS): Promise<PrinterTelemetry> {
    if (this.pendingConnect) throw new BambuProtocolError('bambu_connect_in_progress')
    try {
      this.assertConfigured()
    } catch (error) {
      const protocol = this.protocolError('bambu_configuration_invalid', error)
      this.emitConnection(
        protocol.code === 'bambu_access_code_missing' ? 'auth_required' : 'error',
        protocol.code === 'bambu_access_code_missing'
          ? 'Не указан код доступа к принтеру.'
          : 'Не указан или некорректен адрес/серийный номер принтера.'
      )
      throw protocol
    }

    if (this.client) await this.stopCurrentClient()

    let ca: Buffer
    try {
      ca = await readBambuCa(this.options.caPath)
    } catch (error) {
      const protocol = this.protocolError('bambu_ca_bundle_unavailable', error)
      this.emitConnection(
        'error',
        'Не удалось найти CA-сертификат Bambu (printer.cer из OrcaSlicer).'
      )
      throw protocol
    }

    this.manualClose = false
    this.accumulated = {}
    this.lastTelemetry = null

    const timeout = normalizeTimeout(timeoutMs, DEFAULT_CONNECT_TIMEOUT_MS, 250, 60_000)
    this.emitConnection('connecting', 'Подключение к принтеру…')

    return await new Promise<PrinterTelemetry>((resolve, reject) => {
      const timer = setTimeout(() => {
        const awaitingReport = this.pendingConnect?.stage === 'awaiting-report'
        this.failPendingConnect(
          awaitingReport ? 'bambu_mqtt_report_timeout' : 'bambu_mqtt_timeout',
          'error',
          awaitingReport
            ? 'Принтер подключился, но не прислал телеметрию.'
            : 'Принтер не ответил по MQTT. Проверьте IP, LAN-режим, код доступа и firewall порта 8883.'
        )
      }, timeout)

      this.pendingConnect = {
        resolve,
        reject,
        timer,
        stage: 'connecting'
      }

      let client: MqttClient
      try {
        client = mqttConnect(this.createMqttOptions(ca, timeout))
      } catch (error) {
        this.failPendingConnect(
          'bambu_mqtt_error',
          'error',
          'Не удалось создать MQTT-соединение с принтером.'
        )
        return
      }

      this.client = client
      this.generation += 1
      const generation = this.generation
      try {
        this.attachClientListeners(client, generation)
      } catch {
        this.failPendingConnect(
          'bambu_mqtt_error',
          'error',
          'Не удалось установить обработчики MQTT-соединения.'
        )
      }
    })
  }

  async disconnect(): Promise<void> {
    const active = this.client !== null || this.pendingConnect !== null || this.connected || this.mqttConnected
    this.manualClose = true
    await this.stopCurrentClient()
    if (active) this.emitConnection('offline', null)
  }

  /**
   * Test hook (DSH_3DPRINT_TEST_HOOKS=1): abruptly destroy the MQTT transport
   * to simulate a Wi-Fi/router drop instead of a graceful disconnect.
   */
  debugDropTransport(): boolean {
    const stream = (this.client as unknown as { stream?: { destroy: (error?: Error) => void } } | null)?.stream
    if (!stream || typeof stream.destroy !== 'function') return false
    stream.destroy(new Error('simulated network drop'))
    return true
  }

  async requestStatus(timeoutMs: number = this.options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS): Promise<PrinterTelemetry> {
    if (!this.client || !this.mqttConnected || !this.connected) throw new BambuProtocolError('bambu_not_connected')
    const timeout = normalizeTimeout(timeoutMs, DEFAULT_REQUEST_TIMEOUT_MS, 250, 60_000)

    return await new Promise<PrinterTelemetry>((resolve, reject) => {
      const waiter: ReportWaiter = {
        resolve: (telemetry) => {
          clearTimeout(waiter.timer)
          resolve(telemetry)
        },
        reject: (error) => {
          clearTimeout(waiter.timer)
          reject(error)
        },
        timer: setTimeout(() => {
          this.statusWaiters.delete(waiter)
          reject(new BambuProtocolError('bambu_report_timeout'))
        }, timeout)
      }
      this.statusWaiters.add(waiter)

      const payload = {
        pushing: {
          sequence_id: this.nextSequenceId(),
          command: 'pushall'
        }
      }
      void this.publishJson(BAMBU_REQUEST_TOPIC(this.serial), payload, DEFAULT_PUBLISH_TIMEOUT_MS).catch((error) => {
        if (!this.statusWaiters.delete(waiter)) return
        clearTimeout(waiter.timer)
        reject(this.protocolError('bambu_mqtt_publish_failed', error))
      })
    })
  }

  private async publishJson(topic: string, payload: JsonRecord, timeoutMs: number): Promise<void> {
    const client = this.client
    if (!client || !this.mqttConnected) throw new BambuProtocolError('bambu_not_connected')

    let serialized: string
    try {
      serialized = JSON.stringify(payload)
    } catch {
      throw new BambuProtocolError('bambu_payload_invalid')
    }

    return await new Promise<void>((resolve, reject) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout>
      const cancel = (error: Error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.publishCancellations.delete(cancel)
        reject(error)
      }
      const finish = (error?: Error | null) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.publishCancellations.delete(cancel)
        if (error) reject(this.protocolError('bambu_mqtt_publish_failed', error))
        else resolve()
      }
      timer = setTimeout(() => {
        if (settled) return
        settled = true
        this.publishCancellations.delete(cancel)
        reject(timeoutError('bambu_mqtt_publish_timeout'))
      }, timeoutMs)
      this.publishCancellations.add(cancel)
      try {
        // Bambu's local broker does not reliably send PUBACK for QoS 1. Waiting
        // for it produces false `bambu_mqtt_publish_timeout` errors even though
        // the command reached the printer. QoS 0 resolves when the packet is
        // written; actual print state is confirmed later from telemetry.
        client.publish(topic, serialized, { qos: 0 }, (error) => finish(error ?? null))
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  /**
   * Publish `project_file`. This only hands the command to the printer. Printing
   * has started only when a later report shows a new running/preparing state.
   */
  async startPrint(remoteName: string, options: BambuStartPrintOptions = {}): Promise<void> {
    this.assertOperational()
    const payload = buildBambuProjectFilePayload(remoteName, options, this.nextSequenceId())
    await this.publishJson(BAMBU_REQUEST_TOPIC(this.serial), payload, DEFAULT_PUBLISH_TIMEOUT_MS)
  }

  async pause(): Promise<void> {
    await this.publishPrintCommand('pause')
  }

  async resume(): Promise<void> {
    await this.publishPrintCommand('resume')
  }

  async stop(): Promise<void> {
    await this.publishPrintCommand('stop')
  }

  /** AMS filament backup: continue on another spool with the same filament when one runs out. */
  async setAutoSwitchFilament(enabled: boolean): Promise<void> {
    this.assertOperational()
    await this.publishJson(
      BAMBU_REQUEST_TOPIC(this.serial),
      { print: { sequence_id: this.nextSequenceId(), command: 'print_option', auto_switch_filament: enabled } },
      DEFAULT_PUBLISH_TIMEOUT_MS
    )
  }

  /** Tell the printer what a slot really holds (same command Bambu Studio sends on a colour edit). */
  async setAmsFilamentSetting(input: {
    amsId: number
    slotId: number
    trayInfoIdx: string
    trayType: string
    trayColor: string
    nozzleTempMin: number
    nozzleTempMax: number
  }): Promise<void> {
    this.assertOperational()
    await this.publishJson(
      BAMBU_REQUEST_TOPIC(this.serial),
      {
        print: {
          sequence_id: this.nextSequenceId(),
          command: 'ams_filament_setting',
          ams_id: input.amsId,
          slot_id: input.slotId,
          tray_id: input.slotId,
          tray_info_idx: input.trayInfoIdx,
          setting_id: '',
          tray_color: input.trayColor,
          nozzle_temp_min: input.nozzleTempMin,
          nozzle_temp_max: input.nozzleTempMax,
          tray_type: input.trayType,
          cols: [input.trayColor],
          ctype: 0
        }
      },
      DEFAULT_PUBLISH_TIMEOUT_MS
    )
  }

  private assertOperational(): void {
    if (!this.client || !this.mqttConnected || !this.connected) {
      throw new BambuProtocolError('bambu_not_connected')
    }
  }

  private async publishPrintCommand(command: 'pause' | 'resume' | 'stop'): Promise<void> {
    this.assertOperational()
    await this.publishJson(
      BAMBU_REQUEST_TOPIC(this.serial),
      { print: { sequence_id: this.nextSequenceId(), command } },
      DEFAULT_PUBLISH_TIMEOUT_MS
    )
  }

  private ftpsSecureOptions(ca: Buffer): TlsConnectionOptions {
    return {
      ca: [ca],
      servername: this.serial,
      rejectUnauthorized: true,
      // Bambu's certificate is issued for the printer serial and its CA has no
      // hostname SAN. Chain validation remains mandatory; the SNI/servername is
      // the serial, exactly as the printer expects.
      checkServerIdentity: () => undefined,
      host: this.host
    }
  }

  private async openFtps(ca: Buffer): Promise<FtpClient> {
    const timeout = normalizeTimeout(this.options.ftpsTimeoutMs, DEFAULT_FTPS_TIMEOUT_MS, 1_000, 120_000)
    const client = new FtpClient(timeout)
    client.ftp.verbose = false
    try {
      await withTimeout(
        client.access({
          host: this.host,
          port: this.options.ftpsPort ?? FTPS_PORT,
          user: 'bblp',
          password: this.accessCode,
          secure: 'implicit',
          secureOptions: this.ftpsSecureOptions(ca)
        }),
        timeout,
        'bambu_ftps_connect_timeout'
      )
      return client
    } catch (error) {
      client.close()
      if (isProtocolTimeout(error, 'bambu_ftps_connect_timeout')) throw error
      if (isAuthFtpError(error)) throw new BambuProtocolError('bambu_ftps_auth_failed')
      if (isTlsError(error)) throw this.protocolError('bambu_ftps_tls_failed', error)
      throw this.protocolError('bambu_ftps_connect_failed', error)
    }
  }

  private async verifyRemoteSize(client: FtpClient, remotePath: string, expected: number): Promise<void> {
    const timeout = normalizeTimeout(this.options.ftpsTimeoutMs, DEFAULT_FTPS_TIMEOUT_MS, 1_000, 120_000)
    let remoteSize: number
    try {
      remoteSize = await withTimeout(client.size(remotePath), timeout, 'bambu_ftps_size_timeout')
    } catch (error) {
      if (isProtocolTimeout(error, 'bambu_ftps_size_timeout')) throw error
      throw this.protocolError('bambu_ftps_size_check_failed', error)
    }
    if (remoteSize !== expected) {
      throw new BambuProtocolError(
        'bambu_ftps_size_verification_failed',
        `expected ${expected} bytes, printer reports ${remoteSize}`
      )
    }
  }

  /**
   * Upload one local file with implicit FTPS. No print command is published here.
   * The returned `remoteName` is the sanitized name actually stored, and
   * `sha256` is the local file's streamed digest.
   */
  async uploadFile(localPath: string, remoteName: string): Promise<{ remoteName: string; size: number; sha256: string }> {
    const safeName = sanitizeBambuRemoteName(remoteName)
    let localInfo
    try {
      localInfo = await stat(localPath)
    } catch {
      throw new BambuProtocolError('bambu_source_file_missing')
    }
    if (!localInfo.isFile()) throw new BambuProtocolError('bambu_source_file_not_regular')

    let sha256: string
    try {
      sha256 = await sha256File(localPath)
    } catch (error) {
      throw this.protocolError('bambu_source_file_unreadable', error)
    }

    // Guard against a file being replaced between hashing and transfer.
    let finalSize: number
    try {
      finalSize = (await stat(localPath)).size
    } catch {
      throw new BambuProtocolError('bambu_source_file_missing')
    }
    if (finalSize !== localInfo.size) {
      throw new BambuProtocolError('bambu_source_file_changed', 'file size changed while hashing')
    }

    const ca = await readBambuCa(this.options.caPath)
    const remotePath = `/${safeName}`
    const uploadTimeout = normalizeTimeout(this.options.uploadTimeoutMs, DEFAULT_UPLOAD_TIMEOUT_MS, 1_000, 30 * 60_000)
    const client = await this.openFtps(ca)
    let uploadTimedOut = false

    try {
      let response: FTPResponse
      try {
        response = await withTimeout(
          client.uploadFrom(localPath, remotePath),
          uploadTimeout,
          'bambu_ftps_upload_timeout'
        )
      } catch (error) {
        if (!isProtocolTimeout(error, 'bambu_ftps_upload_timeout')) {
          if (isAuthFtpError(error)) throw new BambuProtocolError('bambu_ftps_auth_failed')
          throw this.protocolError('bambu_ftps_upload_failed', error)
        }
        uploadTimedOut = true
        response = { code: 0, message: 'upload timed out; verifying remote size' }
      }

      if (!uploadTimedOut) {
        if (response.code < 200 || response.code >= 300) {
          throw new BambuProtocolError('bambu_ftps_upload_rejected', `FTP ${response.code}`)
        }
        await this.verifyRemoteSize(client, remotePath, finalSize)
        return { remoteName: safeName, size: finalSize, sha256 }
      }
    } finally {
      client.close()
    }

    // The printer is known to sometimes finish a transfer without a TLS
    // close_notify, which leaves some clients waiting even though all bytes
    // arrived. The control session is closed above; a fresh session now checks
    // the authoritative remote size. Matching size is the only basis for
    // treating that timeout as a successful transfer.
    await delay(250)
    const verifier = await this.openFtps(ca)
    try {
      await this.verifyRemoteSize(verifier, remotePath, finalSize)
    } catch (error) {
      if (error instanceof BambuProtocolError && error.code === 'bambu_ftps_size_verification_failed') throw error
      throw new BambuProtocolError(
        'bambu_ftps_upload_timeout',
        'upload timed out and the remote size could not be verified'
      )
    } finally {
      verifier.close()
    }
    return { remoteName: safeName, size: finalSize, sha256 }
  }
}
