import type { PrinterAdapterCapabilities, PrinterTransportId } from './types'

const FULL: PrinterAdapterCapabilities = {
  connect: true, status: true, upload: true, start: true, pause: true, cancel: true, camera: false, ams: false
}

const UNSUPPORTED: PrinterAdapterCapabilities = {
  connect: false, status: false, upload: false, start: false, pause: false, cancel: false, camera: false, ams: false
}

export const TRANSPORT_LABELS: Record<PrinterTransportId, string> = {
  bambu: 'Bambu LAN',
  octoprint: 'OctoPrint',
  moonraker: 'Moonraker / Klipper',
  qidi: 'QIDI (Moonraker)',
  prusalink: 'PrusaLink',
  crealityprint: 'CrealityPrint',
  anycubic: 'Anycubic Cloud / LAN',
  flashforge: 'Flashforge',
  elegoo: 'Elegoo Link',
  export: 'Только экспорт G-code'
}

export const TRANSPORT_CAPABILITIES: Record<PrinterTransportId, PrinterAdapterCapabilities> = {
  bambu: { ...FULL, camera: false, ams: true },
  octoprint: FULL,
  moonraker: FULL,
  qidi: FULL,
  prusalink: FULL,
  crealityprint: { connect: true, status: false, upload: true, start: true, pause: false, cancel: false, camera: false, ams: false },
  anycubic: FULL,
  flashforge: { connect: true, status: true, upload: true, start: true, pause: false, cancel: false, camera: false, ams: false },
  elegoo: { connect: true, status: false, upload: true, start: false, pause: false, cancel: false, camera: false, ams: false },
  export: UNSUPPORTED
}

export const TRANSPORT_NOTES: Partial<Record<PrinterTransportId, string>> = {
  qidi: 'QIDI подключается через Moonraker/Klipper. QIDI Box и фирменные филаментные слоты пока не поддерживаются.',
  prusalink: 'PrusaLink: загрузка, запуск, пауза и отмена задания через HTTP API.',
  crealityprint: 'CrealityPrint (экспериментально): HTTP-загрузка и запуск через WebSocket; статус и пауза пока не поддерживаются.',
  anycubic: 'Anycubic Kobra S1 (экспериментально): LAN mode, MQTT и загрузка G-code. ACE Pro пока не поддерживается; печать с внешней катушки.',
  flashforge: 'Flashforge (экспериментально): локальный API 8898 и запуск по TCP 8899. Ключ указывается как serialNumber:checkCode.',
  elegoo: 'Elegoo CC2 (экспериментально): загрузка G-code по HTTP. Запуск печати через этот API не поддерживается — запустите на экране принтера.',
  export: 'G-code можно нарезать и скачать, но управление принтером недоступно.'
}

/**
 * The user picks a manufacturer/model; the app proposes transports in order.
 * Unsupported native protocols are skipped, so the user sees only a route
 * that can actually be attempted.
 */
export function preferredTransports(manufacturer: string): PrinterTransportId[] {
  const value = manufacturer.trim().toLowerCase()
  const candidates: PrinterTransportId[] = value.includes('bambu')
    ? ['bambu']
    : value.includes('prusa')
      ? ['prusalink', 'octoprint', 'moonraker']
      : value.includes('qidi')
        ? ['qidi', 'moonraker', 'octoprint']
        : value.includes('creality')
          ? ['crealityprint', 'octoprint', 'moonraker']
          : value.includes('anycubic')
            ? ['anycubic', 'octoprint', 'moonraker']
            : value.includes('flashforge')
              ? ['flashforge', 'octoprint', 'moonraker']
              : value.includes('elegoo')
                ? ['elegoo', 'moonraker', 'octoprint']
                : value.includes('klipper')
                  ? ['moonraker', 'octoprint']
                  : ['octoprint', 'moonraker']
  return candidates.filter((transport) => TRANSPORT_CAPABILITIES[transport].connect)
}
