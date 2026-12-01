import type { AiStatus, OrcaStatus, PrinterDevice } from '../../shared/types'
import { redact } from './logger'
import { createZip, type ZipEntry } from './zip'

export interface DiagnosticsInput {
  appVersion: string
  platform: string
  arch: string
  osRelease: string
  setupCompleted: boolean
  aiStatus: AiStatus
  orcaStatus: OrcaStatus
  devices: PrinterDevice[]
  log: string
}

export function buildDiagnosticsZip(input: DiagnosticsInput): Buffer {
  const generatedAt = new Date().toISOString()
  const entries: ZipEntry[] = [
    {
      name: 'README.txt',
      content: [
        '3dprintAI diagnostics',
        '',
        'Архив содержит только техническую информацию для разбора проблем.',
        'В него не включаются коды доступа, API-ключи, имена принтеров, IP-адреса,',
        'серийные номера, модели, фотографии и G-code.',
        '',
        'Файлы:',
        '- system.txt — версия приложения и состояние окружения;',
        '- printers.txt — обезличенное состояние принтеров;',
        '- main.log — последние строки журнала приложения.',
        '',
        `Сформировано: ${generatedAt}`
      ].join('\n')
    },
    {
      name: 'system.txt',
      content: [
        '3dprintAI diagnostics',
        `generatedAt=${generatedAt}`,
        `appVersion=${redact(input.appVersion)}`,
        `platform=${redact(input.platform)}`,
        `arch=${redact(input.arch)}`,
        `osRelease=${redact(input.osRelease)}`,
        `setupCompleted=${input.setupCompleted}`,
        '',
        '[OrcaSlicer]',
        `available=${input.orcaStatus.available}`,
        `version=${redact(input.orcaStatus.version ?? 'unknown')}`,
        '',
        '[AI]',
        `available=${input.aiStatus.available}`,
        `provider=${redact(input.aiStatus.provider)}`,
        `model=${redact(input.aiStatus.model)}`,
        `visionAvailable=${Boolean(input.aiStatus.visionAvailable)}`,
        `visionModel=${redact(input.aiStatus.visionModel ?? 'unknown')}`,
        `message=${redact(input.aiStatus.message)}`
      ].join('\n')
    },
    {
      name: 'printers.txt',
      content: [
        'Обезличенный список принтеров',
        'Имена, IP, серийные номера и коды доступа намеренно не включены.',
        '',
        ...input.devices.map((device, index) => [
          `device${index + 1}:`,
          `  profile=${redact(device.profileId ?? 'none')}`,
          `  manufacturer=${redact(device.manufacturer)}`,
          `  model=${redact(device.model)}`,
          `  source=${device.source}`,
          `  connection=${device.connection}`,
          `  error=${redact(device.connectionMessage ?? 'none')}`,
          `  virtual=${Boolean(device.virtual)}`,
          `  lastSeen=${device.lastSeenAt ? 'yes' : 'no'}`
        ].join('\n'))
      ].join('\n')
    },
    {
      name: 'main.log',
      content: redact(input.log || '(журнал пуст)')
    }
  ]
  return createZip(entries)
}
