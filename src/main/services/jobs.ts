import { createHash, randomUUID } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import type {
  JobDispatchResult,
  JobStartPreview,
  PrintJob,
  PrinterDevice,
  ProjectState,
  SliceRecord
} from '../../shared/types'
import { getMaterial, getPrinter } from './catalog'
import type { DeviceManager } from './devices'
import type { ProjectService } from './projects'
import { samePrintSettings } from './deviceSettings'

interface StartToken {
  jobId: string
  deviceId: string
  gcodeSha256: string
  remoteName: string
  expiresAt: number
}

export class JobError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

/**
 * Multicolour jobs must be sent as the sliced 3MF project: the A1 firmware
 * rejects a bare multicolour .gcode with HMS 0500-4003 ("unable to parse the
 * file"). Single-colour prints may still honour "send G-code directly".
 */
export function printJobFilePath(
  slice: Pick<SliceRecord, 'settings' | 'gcodePath' | 'threeMfPath' | 'materialColors'>
): string | undefined {
  const multicolor = (slice.materialColors?.length ?? 0) > 1
  return multicolor || !slice.settings.printGcodeOnly
    ? (slice.threeMfPath ?? slice.gcodePath)
    : slice.gcodePath
}

export function resolveAmsMapping(device: PrinterDevice, slice: SliceRecord, fallbackColor?: string | null): { mapping: number[] | null; missing: string[] } {
  const colors = slice.materialColors?.length ? slice.materialColors : [fallbackColor || '']
  const mapping: number[] = new Array(colors.length).fill(-1)
  const missing: string[] = []
  // Colours of empty zones (no triangles) need no spool — the G-code never
  // references them. Give those mapping entries any loaded slot of the material.
  const usedExtruders = slice.usedExtruders?.length ? new Set(slice.usedExtruders) : null
  const isUsed = (index: number): boolean => !usedExtruders || usedExtruders.has(index + 1)
  const fallbackSlot = device.slots.find((item) => item.status === 'loaded' && item.materialId === slice.materialId)
  const manual = slice.amsMappingOverride
  if (Array.isArray(manual) && manual.length > 0) {
    // The user explicitly matched every colour of a multicolour slice to an AMS slot.
    for (let index = 0; index < colors.length; index += 1) {
      const slotIndex = manual[index]
      const slot = Number.isInteger(slotIndex)
        ? device.slots.find((item) => item.index === slotIndex && item.source === 'ams' && item.status === 'loaded' && item.materialId === slice.materialId)
        : undefined
      if (slot) mapping[index] = slot.index
      else if (isUsed(index)) missing.push(colors[index] || `цвет ${index + 1}`)
    }
  } else {
    for (let index = 0; index < colors.length; index += 1) {
      const color = colors[index]
      const slot = device.slots.find((item) => item.status === 'loaded' && item.materialId === slice.materialId && (!color || item.color?.toLowerCase() === color.toLowerCase()))
      if (slot) mapping[index] = slot.index
      else if (isUsed(index)) missing.push(color || 'материал')
    }
  }
  if (missing.length) return { mapping: null, missing }
  // Empty colour zones keep their position in the mapping array (the printer
  // addresses filaments by extruder number, e.g. T2). Borrow the slot of the
  // nearest used colour so they need no spool.
  for (let index = 0; index < colors.length; index += 1) {
    if (mapping[index] >= 0) continue
    let donor = -1
    for (let j = index + 1; j < colors.length; j += 1) if (mapping[j] >= 0) { donor = mapping[j]; break }
    if (donor < 0) for (let j = index - 1; j >= 0; j -= 1) if (mapping[j] >= 0) { donor = mapping[j]; break }
    mapping[index] = donor >= 0 ? donor : fallbackSlot?.index ?? -1
  }
  if (mapping.some((entry) => entry < 0)) return { mapping: null, missing: ['материал'] }
  return { mapping, missing }
}

export class JobService {
  private tokens = new Map<string, StartToken>()
  private lastState = new Map<string, string>()
  private uploads = new Map<string, Promise<PrintJob>>()

  constructor(
    private readonly projects: ProjectService,
    private readonly devices: DeviceManager,
    private readonly onChanged: () => void
  ) {}

  async createPrepared(project: ProjectState, slice: SliceRecord): Promise<ProjectState> {
    if (slice.status !== 'completed' || !slice.gcodePath) return project
    if (project.jobs.some((job) => job.sliceId === slice.id)) return project
    const targetId = slice.deviceId ?? project.deviceId ?? project.printerId
    let device: PrinterDevice
    try {
      device = this.devices.get(targetId)
    } catch {
      device = this.devices.get(project.printerId)
    }
    if (device.virtual) throw new JobError('virtual_device', 'Виртуальный AMS-принтер предназначен только для проверки интерфейса. Физическая печать с него запрещена.')
    if (!device.profileId) throw new JobError('device_unsupported', 'Для устройства нет поддерживаемого профиля слайсинга.')
    if (device.profileId !== slice.printerId) throw new JobError('device_profile_mismatch', 'Профиль устройства не совпадает с профилем слайса.')
    if (device.nozzleDiameter !== slice.settings.nozzleDiameter || !samePrintSettings(device.settings, slice.settings)) {
      throw new JobError('device_settings_mismatch', 'Настройки принтера изменились после подготовки G-code. Нажмите «Подготовить G-code» ещё раз — программа пересчитает слайс с текущими настройками.')
    }
    const ams = resolveAmsMapping(device, slice, project.materialColor)
    if ((slice.materialColors?.length ?? 0) > 1 && !ams.mapping) {
      throw new JobError('ams_slots_missing', `В AMS нет всех цветов многокрасочного слайса: ${ams.missing.join(', ')}. Загрузите катушки и переслайсьте модель или назначьте слоты вручную в разделе G-code.`)
    }
    const amsMapping = ams.mapping
    const amsSlotIndex = amsMapping?.[0] ?? null
    const printPath = printJobFilePath(slice)
    if (!printPath) throw new JobError('slice_not_ready', 'У слайса нет файла для печати.')
    const gcodePath = this.projects.resolveProjectFile(project.id, printPath)
    const info = await stat(gcodePath)
    const sha = await sha256File(gcodePath)
    const model = project.models.find((item) => item.id === slice.modelId)
    const job: PrintJob = {
      id: randomUUID(),
      projectId: project.id,
      sliceId: slice.id,
      modelId: slice.modelId,
      modelName: model?.name ?? 'Модель',
      plateLabel: slice.plateLabel,
      plateIndex: slice.plateIndex,
      deviceId: device.id,
      profileId: slice.printerId,
      deviceName: device.name,
      amsSlotIndex,
      amsMapping,
      materialId: slice.materialId,
      materialColors: slice.materialColors,
      gcodePath: printPath,
      gcodeSha256: sha,
      gcodeSizeBytes: info.size,
      status: 'prepared',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      remoteName: null,
      uploadedAt: null,
      startedAt: null,
      completedAt: null,
      error: null,
      telemetryState: null
    }
    return await this.projects.saveJob(project.id, job)
  }

  async upload(jobId: string): Promise<PrintJob> {
    const existing = this.uploads.get(jobId)
    if (existing) return existing
    const promise = this.uploadInner(jobId)
    this.uploads.set(jobId, promise)
    try {
      return await promise
    } finally {
      this.uploads.delete(jobId)
    }
  }

  private async uploadInner(jobId: string): Promise<PrintJob> {
    const project = this.projects.getActive()
    const job = project.jobs.find((item) => item.id === jobId)
    if (!job) throw new JobError('job_not_found', 'Задание не найдено.')
    if (!['prepared', 'attention', 'failed'].includes(job.status)) {
      throw new JobError('job_not_uploadable', `Задание в состоянии ${job.status} нельзя загрузить повторно.`)
    }
    const device = this.devices.get(job.deviceId)
    this.verifyBinding(job, device, project)
    if (device.connection !== 'online') throw new JobError('device_offline', 'Принтер не подключён. Подключите его и повторите отправку.')
    const abs = this.projects.resolveProjectFile(project.id, job.gcodePath)
    const sha = await sha256File(abs)
    if (sha !== job.gcodeSha256) {
      throw new JobError('gcode_changed', 'G-code изменился после подготовки. Переслайсьте модель и создайте новое задание.')
    }
    const remoteName = `3dprintai-${job.id.slice(0, 8)}${job.gcodePath.toLowerCase().endsWith('.3mf') ? '.3mf' : '.gcode'}`
    const uploaded = await this.devices.upload(job.deviceId, abs, remoteName)
    const next: PrintJob = {
      ...job,
      status: 'uploaded',
      remoteName: uploaded.remoteName,
      uploadedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      error: null
    }
    await this.projects.saveJob(project.id, next)
    this.onChanged()
    return next
  }

  async prepareStart(jobId: string): Promise<JobStartPreview> {
    const project = this.projects.getActive()
    const job = project.jobs.find((item) => item.id === jobId)
    if (!job) throw new JobError('job_not_found', 'Задание не найдено.')
    const device = this.devices.get(job.deviceId)
    this.verifyBinding(job, device, project)
    if (device.connection !== 'online') throw new JobError('device_offline', 'Принтер не в сети — запуск невозможен.')
    if (job.status !== 'uploaded' && job.status !== 'completed') throw new JobError('job_not_uploaded', 'Сначала загрузите проверенный G-code на этот принтер.')
    if (!job.remoteName) throw new JobError('remote_name_missing', 'Не известно имя файла на принтере.')
    if (!job.gcodeSha256) throw new JobError('gcode_hash_missing', 'У задания нет контрольной суммы G-code.')
    const slice = project.slices.find((item) => item.id === job.sliceId)
    if (!slice || slice.status !== 'completed') throw new JobError('slice_not_ready', 'Слайс задания не найден или не завершён.')
    if (slice.validation?.status !== 'valid') {
      throw new JobError('gcode_not_valid', 'Перед запуском нужен G-code без ошибок и предупреждений. Проверьте слой, границы и команды.')
    }
    if (job.profileId !== device.profileId) throw new JobError('device_profile_mismatch', 'Профиль принтера не совпадает с G-code.')
    if (job.materialId !== project.materialId) throw new JobError('job_material_stale', 'Материал проекта изменился после слайсинга. Переслайсьте модель, чтобы не печатать с чужими параметрами.')
    const abs = this.projects.resolveProjectFile(project.id, job.gcodePath)
    const sha = await sha256File(abs)
    if (sha !== job.gcodeSha256) throw new JobError('gcode_changed', 'Файл G-code изменился. Запуск запрещён.')
    const token = randomUUID()
    const expiresAt = Date.now() + 2 * 60_000
    this.tokens.set(token, {
      jobId: job.id,
      deviceId: job.deviceId,
      gcodeSha256: job.gcodeSha256,
      remoteName: job.remoteName,
      expiresAt
    })
    const printer = getPrinter(slice.printerId)
    const material = getMaterial(slice.materialId)
    const multiColor = (slice.materialColors?.length ?? 0) > 1
    const amsText = multiColor && job.amsMapping?.length
      ? `Запуск многокрасочный: ${slice.materialColors!.length} цвета, AMS mapping ${job.amsMapping.map((slot) => slot + 1).join(' → ')} (use_ams=true).`
      : job.amsSlotIndex != null
        ? `Запуск с AMS: слот ${job.amsSlotIndex + 1} (use_ams=true).`
        : 'Запуск с внешней катушки (use_ams=false): в AMS не найден подходящий загруженный слот.'
    return {
      token,
      expiresAt: new Date(expiresAt).toISOString(),
      job,
      device,
      safetySummary: [
        `Устройство: ${device.name} (${device.model}), IP ${device.host ?? '—'}, серийный номер ${device.serial ?? '—'}.`,
        multiColor
          ? `Принтер: ${printer.name}; материал: ${material.name} (${material.type}); цвета: ${slice.materialColors!.join(', ')}.`
          : `Принтер: ${printer.name}; материал: ${material.name} (${material.type}); цвет ${slice.materialColor ?? material.color}.`,
        `Файл: ${job.remoteName}; размер ${(job.gcodeSizeBytes / 1024).toFixed(1)} КиБ; SHA-256 ${job.gcodeSha256.slice(0, 16)}…`,
        `Проверка G-code: без ошибок; слоёв ${slice.stats?.layerCount ?? '—'}; оценка ${slice.stats?.timeSeconds != null ? Math.round(slice.stats.timeSeconds / 60) + ' мин' : '—'}.`,
        'Это команда физического запуска печати. Приложение отправит project_file только указанному устройству.',
        amsText,
        'После отправки приложение ждёт подтверждения нового состояния PREPARE/RUNNING. Без подтверждения успех не заявляется.'
      ]
    }
  }

  async confirmStart(token: string, _confirmationText: string): Promise<PrintJob> {
    const record = this.tokens.get(token)
    if (!record) throw new JobError('approval_not_found', 'Подтверждение не найдено или уже использовано. Запросите запуск заново.')
    this.tokens.delete(token)
    if (Date.now() > record.expiresAt) throw new JobError('approval_expired', 'Подтверждение истекло. Запросите запуск заново.')
    const project = this.projects.getActive()
    const job = project.jobs.find((item) => item.id === record.jobId)
    if (!job) throw new JobError('job_not_found', 'Задание не найдено.')
    const device = this.devices.get(record.deviceId)
    this.verifyBinding(job, device, project)
    if (job.deviceId !== record.deviceId || job.gcodeSha256 !== record.gcodeSha256 || job.remoteName !== record.remoteName) {
      throw new JobError('approval_binding_changed', 'Задание или устройство изменились после подтверждения. Запуск отменён.')
    }
    if (device.connection !== 'online') throw new JobError('device_offline', 'Принтер отключился до запуска.')
    if (job.status !== 'uploaded' && job.status !== 'completed') throw new JobError('job_not_uploaded', 'Задание не готово к запуску.')
    const slice = project.slices.find((item) => item.id === job.sliceId)
    if (!slice || slice.validation?.status !== 'valid') throw new JobError('gcode_not_valid', 'G-code не прошёл проверку.')
    if (job.materialId !== project.materialId) throw new JobError('job_material_stale', 'Материал проекта изменился — запуск запрещён.')
    const abs = this.projects.resolveProjectFile(project.id, job.gcodePath)
    if ((await sha256File(abs)) !== job.gcodeSha256) throw new JobError('gcode_changed', 'G-code изменился — запуск запрещён.')

    const previousState = device.telemetry?.gcodeState?.toUpperCase() ?? null
    const starting: PrintJob = {
      ...job,
      status: 'starting',
      updatedAt: new Date().toISOString(),
      error: null
    }
    await this.projects.saveJob(project.id, starting)
    this.onChanged()
    try {
      await this.devices.startPrint(device.id, record.remoteName, job.amsMapping?.length ? { useAms: true, amsMapping: job.amsMapping, filamentColors: job.materialColors ?? [] } : { useAms: false, amsMapping: [] })
    } catch (error) {
      const failed: PrintJob = {
        ...starting,
        status: 'failed',
        error: error instanceof Error ? error.message : String(error),
        updatedAt: new Date().toISOString()
      }
      await this.projects.saveJob(project.id, failed)
      this.onChanged()
      throw new JobError('start_command_failed', failed.error || 'Принтер не принял команду запуска.')
    }
    const result = await this.devices.waitForPrintStart(device.id, previousState)
    const hms = result.telemetry?.hmsCodes ?? []
    const mqttBlocked = hms.includes('0500_0500_0001_0007')
    const startError = mqttBlocked
      ? 'Принтер отклонил MQTT-команду (HMS 0500_0500_0001_0007). Включите на принтере LAN/Developer Mode: в облачном режиме Bambu блокирует сторонние команды запуска. После включения переподключите принтер и повторите.'
      : 'Команда project_file отправлена, но принтер не подтвердил новое состояние PREPARE/RUNNING. Проверьте принтер вручную — печать могла не начаться.'
    const next: PrintJob = {
      ...starting,
      status: result.started ? 'printing' : 'attention',
      startedAt: result.started ? new Date().toISOString() : null,
      telemetryState: result.state,
      error: result.started ? null : startError,
      updatedAt: new Date().toISOString()
    }
    await this.projects.saveJob(project.id, next)
    this.onChanged()
    return next
  }

  async dispatch(sliceId: string, deviceIds: string[], upload = false): Promise<JobDispatchResult> {
    let project = this.projects.getActive()
    const slice = project.slices.find((item) => item.id === sliceId)
    if (!slice || slice.status !== 'completed' || !(slice.threeMfPath ?? slice.gcodePath)) {
      throw new JobError('slice_not_ready', 'Нужен завершённый слайсинг с файлом печати.')
    }
    const ids = [...new Set(deviceIds)].filter(Boolean).slice(0, 16)
    if (ids.length === 0) throw new JobError('no_targets', 'Не выбрано ни одного принтера.')
    const printPath = printJobFilePath(slice)
    if (!printPath) throw new JobError('slice_not_ready', 'У слайса нет файла для печати.')
    const gcodePath = this.projects.resolveProjectFile(project.id, printPath)
    const gcodeInfo = await stat(gcodePath)
    const gcodeSha = await sha256File(gcodePath)
    const created: PrintJob[] = []
    const uploaded: PrintJob[] = []
    const skipped: JobDispatchResult['skipped'] = []
    const errors: JobDispatchResult['errors'] = []
    for (const deviceId of ids) {
      let device: PrinterDevice
      try { device = this.devices.get(deviceId) } catch {
        skipped.push({ deviceId, deviceName: deviceId, reason: 'Устройство не найдено.' })
        continue
      }
      if (device.source === 'profile') {
        skipped.push({ deviceId, deviceName: device.name, reason: 'Это профиль, а не физическое устройство.' })
        continue
      }
      if (device.virtual) {
        skipped.push({ deviceId, deviceName: device.name, reason: 'Виртуальный AMS-принтер: только тест интерфейса, физическая печать запрещена.' })
        continue
      }
      if (device.nozzleDiameter !== slice.settings.nozzleDiameter || !samePrintSettings(device.settings, slice.settings)) {
        skipped.push({ deviceId, deviceName: device.name, reason: 'G-code собран с другими настройками или соплом. Сделайте отдельный слайс под этот принтер.' })
        continue
      }
      if (!device.profileId || device.profileId !== slice.printerId) {
        skipped.push({ deviceId, deviceName: device.name, reason: `G-code собран для профиля ${slice.printerId}; у устройства ${device.profileId ?? 'нет профиля'}. Нужен отдельный слайс для этого профиля.` })
        continue
      }
      let job = project.jobs.find((item) => item.sliceId === slice.id && item.deviceId === device.id)
      if (!job) {
        const ams = resolveAmsMapping(device, slice, project.materialColor)
        if ((slice.materialColors?.length ?? 0) > 1 && !ams.mapping) {
          skipped.push({ deviceId, deviceName: device.name, reason: `В AMS нет всех цветов: ${ams.missing.join(', ')}` })
          continue
        }
        const model = project.models.find((item) => item.id === slice.modelId)
        job = {
          id: randomUUID(),
          projectId: project.id,
          sliceId: slice.id,
          modelId: slice.modelId,
          modelName: model?.name ?? 'Модель',
          deviceId: device.id,
          profileId: slice.printerId,
          deviceName: device.name,
          amsSlotIndex: ams.mapping?.[0] ?? null,
          amsMapping: ams.mapping,
          materialId: slice.materialId,
          materialColors: slice.materialColors,
          gcodePath: printPath,
          gcodeSha256: gcodeSha,
          gcodeSizeBytes: gcodeInfo.size,
          status: 'prepared',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          remoteName: null,
          uploadedAt: null,
          startedAt: null,
          completedAt: null,
          error: null,
          telemetryState: null
        }
        project = await this.projects.saveJob(project.id, job)
        created.push(job)
      } else if (job.status === 'uploaded') {
        skipped.push({ deviceId, deviceName: device.name, reason: 'G-code уже загружен на этот принтер.' })
        uploaded.push(job)
        continue
      }
      if (!upload) {
        if (!created.some((item) => item.id === job!.id)) skipped.push({ deviceId, deviceName: device.name, reason: 'Задание уже существует для этого принтера.' })
        continue
      }
      if (!['prepared', 'failed', 'attention'].includes(job.status)) {
        skipped.push({ deviceId, deviceName: device.name, reason: `Задание в состоянии ${job.status} нельзя загрузить.` })
        continue
      }
      if (device.connection !== 'online') {
        errors.push({ deviceId, deviceName: device.name, message: 'Принтер не в сети; задание создано, но не загружено.' })
        continue
      }
      try {
        uploaded.push(await this.upload(job.id))
      } catch (error) {
        errors.push({ deviceId, deviceName: device.name, message: error instanceof Error ? error.message : String(error) })
      }
    }
    this.onChanged()
    return { created, uploaded, skipped, errors }
  }

  async delete(jobId: string): Promise<ProjectState> {
    const project = this.projects.getActive()
    const job = project.jobs.find((item) => item.id === jobId)
    if (!job) throw new JobError('job_not_found', 'Задание не найдено.')
    if (job.status === 'starting' || job.status === 'printing') {
      throw new JobError('job_active', 'Нельзя удалить активную печать. Сначала остановите её и дождитесь подтверждения принтера.')
    }
    for (const [token, record] of this.tokens.entries()) {
      if (record.jobId === jobId) this.tokens.delete(token)
    }
    const updated = await this.projects.removeJob(project.id, jobId)
    this.onChanged()
    return updated
  }

  async control(jobId: string, action: 'pause' | 'resume' | 'cancel', confirmationText?: string): Promise<PrintJob> {
    const project = this.projects.getActive()
    const job = project.jobs.find((item) => item.id === jobId)
    if (!job) throw new JobError('job_not_found', 'Задание не найдено.')
    const device = this.devices.get(job.deviceId)
    this.verifyBinding(job, device, project, false)
    if (device.connection !== 'online') throw new JobError('device_offline', 'Принтер не в сети.')
    if (action === 'cancel' && confirmationText?.trim().toUpperCase() !== 'ОСТАНОВИТЬ') {
      throw new JobError('confirmation_text_mismatch', 'Для остановки печати введите слово ОСТАНОВИТЬ.')
    }
    await this.devices.controlPrint(device.id, action)
    const next: PrintJob = {
      ...job,
      status: action === 'cancel' ? 'cancelled' : job.status,
      telemetryState: device.telemetry?.gcodeState ?? job.telemetryState,
      updatedAt: new Date().toISOString(),
      error: action === 'cancel' ? 'Остановка отправлена пользователем; подтверждение завершения придёт от принтера.' : job.error
    }
    await this.projects.saveJob(project.id, next)
    this.onChanged()
    return next
  }

  async syncFromDevice(device: PrinterDevice): Promise<void> {
    const project = this.projects.getActive()
    let changed = false
    const activeName = (device.telemetry?.jobFile || device.telemetry?.jobName || '').trim().replace(/^.*[\\/]/, '')
    const stem = (value: string): string => value.replace(/\.(3mf|gcode)$/i, '').toLowerCase()
    const isCurrentJob = (job: PrintJob): boolean => {
      if (!activeName) return true
      if (!job.remoteName) return false
      return stem(job.remoteName) === stem(activeName)
    }
    const jobs: PrintJob[] = project.jobs.map((job) => {
      if (job.deviceId !== device.id || !['printing', 'starting', 'attention', 'uploaded'].includes(job.status)) return job
      const state = device.telemetry?.gcodeState?.toUpperCase() ?? null
      if (!state) return job
      // The printer reports one active file. Do not promote old jobs to
      // "printing" just because the same device is busy with another job.
      if ((job.status === 'printing' || job.status === 'starting') && activeName && job.remoteName && !isCurrentJob(job)) {
        changed = true
        return {
          ...job,
          status: 'completed',
          telemetryState: 'SUPERSEDED',
          completedAt: job.completedAt ?? new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          error: 'Принтер уже печатает другое задание; это задание больше не активно.'
        }
      }
      if (state === 'FINISH' || (state === 'IDLE' && job.status === 'printing')) {
        this.lastState.set(job.id, state)
        changed = true
        return { ...job, status: 'completed', telemetryState: state, completedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), error: null }
      }
      if (this.lastState.get(job.id) === state) return job
      this.lastState.set(job.id, state)
      changed = true
      if (state === 'FAILED' || state === 'CANCELLED') {
        // An uploaded file is not the failed print: the printer may still
        // report FAILED from the previous job. Only fail jobs that were
        // actually starting/printing or whose file is the active one.
        if (job.status !== 'uploaded' && job.status !== 'attention') {
          return { ...job, status: state === 'FAILED' ? 'failed' : 'cancelled', telemetryState: state, updatedAt: new Date().toISOString() }
        }
        if (activeName && isCurrentJob(job)) {
          return { ...job, status: state === 'FAILED' ? 'failed' : 'cancelled', telemetryState: state, updatedAt: new Date().toISOString() }
        }
        return job
      }
      if (state === 'RUNNING' || state === 'PAUSE' || state === 'PREPARE') {
        if (job.status === 'printing' || job.status === 'starting') {
          return { ...job, status: state === 'RUNNING' || state === 'PAUSE' ? 'printing' : job.status, telemetryState: state, updatedAt: new Date().toISOString() }
        }
        if (isCurrentJob(job)) {
          return { ...job, status: 'printing', telemetryState: state, updatedAt: new Date().toISOString() }
        }
        return job
      }
      return job
    })
    if (changed) {
      project.jobs = jobs
      await this.projects.save(project).then(() => this.onChanged()).catch(() => undefined)
    }
  }

  private verifyBinding(job: PrintJob, device: PrinterDevice, project: ProjectState, checkSettings = true): void {
    if (job.deviceId !== device.id) throw new JobError('wrong_device', 'Задание привязано к другому принтеру. Отправка отменена.')
    if (!device.profileId || job.profileId !== device.profileId) throw new JobError('device_profile_mismatch', 'Профиль устройства не совпадает с G-code.')
    if (!device.host) throw new JobError('host_missing', 'У устройства не задан сетевой адрес.')
    const slice = project.slices.find((item) => item.id === job.sliceId)
    if (checkSettings && (!slice || device.nozzleDiameter !== slice.settings.nozzleDiameter || !samePrintSettings(device.settings, slice.settings))) {
      throw new JobError('device_settings_mismatch', 'Настройки этого принтера изменились после слайсинга. Переслайсьте модель для этого принтера.')
    }
  }
}

async function sha256File(path: string): Promise<string> {
  const buffer = await readFile(path)
  return createHash('sha256').update(buffer).digest('hex')
}
