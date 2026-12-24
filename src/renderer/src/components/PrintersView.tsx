import { useEffect, useMemo, useState } from 'react'
import { beginJobUpload, useJobUploading } from '../lib/jobUploads'
import type { JSX, ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import {
  Activity, AlertCircle, AlertTriangle, CheckCircle2, ClipboardList, Clock3, CopyPlus, FileCode2, Info, KeyRound,
  Layers3, LoaderCircle, Network, Pause, Pencil, Play, Plus, Printer, Radar, RefreshCw, Save, Settings2, ShieldAlert,
  ShieldCheck, Square, Thermometer, Trash2, Upload, Usb, Wifi, WifiOff, Wrench, X
} from 'lucide-react'
import type {
  BootstrapData, DeviceConnectionState, DeviceDiscoveryResult, DeviceFilament, DeviceSource, DiscoveredDevice,
  JobStartPreview, MaintenanceDashboard, MaterialInfo, PrintJob, PrintJobStatus, PrinterDevice, ProjectState, SliceRecord
} from '../../../shared/types'
import { formatDate, formatDuration, formatNumber, plural } from '../lib/format'
import { PrintJobControl } from './PrintJobControl'
import { DispatchJobsModal } from './DispatchJobsModal'
import a1Photo from '../assets/printers/a1.png'
import a1MiniPhoto from '../assets/printers/a1-mini.png'
import x1cPhoto from '../assets/printers/x1c.png'
import { OctoPrintPanel } from './OctoPrintPanel'
import { BambuLanGuide } from './BambuLanGuide'
import './PrintersView.css'

export interface PrintersViewProps {
  data: BootstrapData
  project: ProjectState
  busy: boolean
  onBootstrap: (data: BootstrapData) => void
  onProject: (project: ProjectState) => void
  notify: (tone: 'success' | 'error' | 'info', text: string) => void
  onOpenMaintenance: (deviceId: string) => void
  onOpenSettings: (deviceId: string) => void
}

type BadgeTone = 'good' | 'warn' | 'bad' | 'info' | 'neutral'

interface DeviceEditDraft {
  name: string
  accessCode: string
  defaultMaterialId: string
}

interface ManualDraft {
  name: string
  profileId: string
  host: string
  serial: string
  accessCode: string
}

const PRINTER_PHOTOS: Record<string, string> = {
  'bambu-a1': a1Photo,
  'bambu-a1-mini': a1MiniPhoto,
  'bambu-x1c': x1cPhoto
}

const SOURCE_LABELS: Record<DeviceSource, string> = {
  profile: 'Профиль',
  auto: 'Авто (SSDP)',
  manual: 'Вручную',
  usb: 'USB'
}

const SOURCE_ICONS: Record<DeviceSource, LucideIcon> = {
  profile: Layers3,
  auto: Network,
  manual: Pencil,
  usb: Usb
}

const CONNECTION_META: Record<DeviceConnectionState, { label: string; tone: BadgeTone }> = {
  online: { label: 'В сети', tone: 'good' },
  offline: { label: 'Не в сети', tone: 'neutral' },
  connecting: { label: 'Подключение…', tone: 'info' },
  auth_required: { label: 'Нужен код', tone: 'warn' },
  error: { label: 'Ошибка', tone: 'bad' },
  unsupported: { label: 'Не поддерживается', tone: 'bad' }
}

const FILAMENT_SOURCE_LABELS: Record<DeviceFilament['source'], string> = {
  printer: 'Принтер',
  ams: 'AMS',
  rfid: 'RFID',
  profile: 'Профиль',
  manual: 'Вручную'
}

const JOB_STATUS_META: Record<PrintJobStatus, { label: string; tone: BadgeTone }> = {
  prepared: { label: 'Подготовлено', tone: 'neutral' },
  uploaded: { label: 'Загружено', tone: 'info' },
  starting: { label: 'Запускается', tone: 'warn' },
  printing: { label: 'Печать', tone: 'good' },
  completed: { label: 'Завершено', tone: 'good' },
  failed: { label: 'Ошибка', tone: 'bad' },
  cancelled: { label: 'Отменено', tone: 'neutral' },
  attention: { label: 'Требует внимания', tone: 'warn' }
}

const SCAN_STATUS_LABELS: Record<string, string> = {
  discovery_available: 'Поиск завершён',
  discovery_timeout: 'Время поиска истекло',
  discovery_interface_unavailable: 'Нет IPv4-интерфейсов',
  discovery_unavailable: 'UDP-обнаружение недоступно',
  discovery_error: 'Ошибка обнаружения',
  discovery_in_progress: 'Поиск уже выполняется'
}



const CAPABILITY_ITEMS: Array<{ key: 'mqtt' | 'ftps' | 'camera' | 'ams' | 'status' | 'jobControl'; label: string }> = [
  { key: 'mqtt', label: 'MQTT' },
  { key: 'ftps', label: 'FTPS' },
  { key: 'camera', label: 'Камера' },
  { key: 'ams', label: 'AMS' },
  { key: 'status', label: 'Статус' },
  { key: 'jobControl', label: 'Управление' }
]

export function PrintersView(props: PrintersViewProps): JSX.Element {
  const { data, project, busy, onBootstrap, onProject, notify, onOpenMaintenance, onOpenSettings } = props

  const [scanning, setScanning] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [discovery, setDiscovery] = useState<DeviceDiscoveryResult | null>(null)
  const [discoveryCodes, setDiscoveryCodes] = useState<Record<string, string>>({})
  const [savingCandidateId, setSavingCandidateId] = useState<string | null>(null)
  const [manualOpen, setManualOpen] = useState(false)
  const [manualDraft, setManualDraft] = useState<ManualDraft>(() => ({
    name: '',
    profileId: data.printers[0]?.id ?? '',
    host: '',
    serial: '',
    accessCode: ''
  }))
  const [manualError, setManualError] = useState<string | null>(null)
  const [manualSaving, setManualSaving] = useState(false)
  const [editingDeviceId, setEditingDeviceId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState<DeviceEditDraft | null>(null)
  const [deviceAction, setDeviceAction] = useState<string | null>(null)
  const [jobAction, setJobAction] = useState<string | null>(null)
  const [startPreview, setStartPreview] = useState<JobStartPreview | null>(null)
  const [confirmingStart, setConfirmingStart] = useState(false)
  const [stopJob, setStopJob] = useState<PrintJob | null>(null)
  const [stoppingJob, setStoppingJob] = useState(false)
  const [dispatchSource, setDispatchSource] = useState<PrintJob | null | undefined>(undefined)
  const [pushedDevices, setPushedDevices] = useState<PrinterDevice[] | null>(null)
  const [maintenanceByDevice, setMaintenanceByDevice] = useState<Record<string, MaintenanceDashboard | null>>({})

  const devices = pushedDevices ?? data.devices
  const materialById = useMemo(() => new Map(data.materials.map((material) => [material.id, material])), [data.materials])
  const profileById = useMemo(() => new Map(data.printers.map((printer) => [printer.id, printer])), [data.printers])
  const deviceById = useMemo(() => new Map(devices.map((device) => [device.id, device])), [devices])
  const sliceById = useMemo(() => new Map(project.slices.map((slice) => [slice.id, slice])), [project.slices])

  const sortedJobs = useMemo(
    () => [...project.jobs].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
    [project.jobs]
  )

  const latestJobByDevice = useMemo(() => {
    const map = new Map<string, PrintJob>()
    for (const job of [...project.jobs].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))) {
      const current = map.get(job.deviceId)
      const active = job.status === 'printing' || job.status === 'starting'
      const currentActive = current?.status === 'printing' || current?.status === 'starting'
      if (!current || (active && !currentActive)) map.set(job.deviceId, job)
    }
    return map
  }, [project.jobs])

  const onlineCount = devices.filter((device) => device.connection === 'online').length
  const printingCount = devices.filter(isPrintingDevice).length
  const activeJobCount = project.jobs.filter((job) => job.status === 'printing' || job.status === 'starting').length
  const activeDevice = project.deviceId ? deviceById.get(project.deviceId) : undefined
  const physicalProfileIds = new Set(devices.filter((device) => device.source !== 'profile' && device.profileId).map((device) => device.profileId))
  const visibleDevices = devices.filter((device) =>
    device.source !== 'profile' ||
    project.deviceId === device.id ||
    !device.profileId ||
    !physicalProfileIds.has(device.profileId)
  )
  const profileDeviceCount = devices.filter((device) => device.source === 'profile').length
  const scanNewCount = discovery ? discovery.devices.filter((device) => !device.alreadyAdded).length : 0
  const scanCodeCount = discovery
    ? discovery.devices.filter((device) => device.source === 'ssdp' && device.requiresAccessCode).length
    : 0

  useEffect(() => {
    void pullBootstrap()
  }, [])

  useEffect(() => {
    let canceled = false
    const ids = devices.map((device) => device.id).join('|')
    if (!ids) {
      setMaintenanceByDevice({})
      return
    }
    void Promise.all(devices.map(async (device) => {
      const result = await window.api.getMaintenanceDashboard(device.id)
      return [device.id, result.ok && result.data ? result.data : null] as const
    })).then((entries) => {
      if (!canceled) setMaintenanceByDevice(Object.fromEntries(entries))
    })
    return () => { canceled = true }
  }, [devices.map((device) => device.id).join('|'), data.maintenance?.lastCalculatedAt, project.deviceId])

  useEffect(() => {
    const remove = window.api.onDevicesUpdated((incoming) => setPushedDevices(incoming))
    return remove
  }, [])

  useEffect(() => {
    // Bootstrap is authoritative after explicit refreshes and project changes.
    setPushedDevices(null)
  }, [data.devices])

  useEffect(() => {
    setManualDraft((current) => {
      if (data.printers.some((printer) => printer.id === current.profileId)) return current
      return { ...current, profileId: data.printers[0]?.id ?? '' }
    })
  }, [data.printers])

  useEffect(() => {
    if (editingDeviceId && !devices.some((device) => device.id === editingDeviceId)) {
      setEditingDeviceId(null)
      setEditDraft(null)
    }
  }, [devices, editingDeviceId])

  async function pullBootstrap(): Promise<BootstrapData | null> {
    try {
      const fresh = await window.api.refreshBootstrap()
      onBootstrap(fresh)
      return fresh
    } catch {
      return null
    }
  }

  function beginEdit(device: PrinterDevice): void {
    setEditingDeviceId(device.id)
    setEditDraft({
      name: device.name,
      accessCode: '',
      defaultMaterialId: device.defaultMaterialId ?? ''
    })
  }

  function cancelEdit(): void {
    setEditingDeviceId(null)
    setEditDraft(null)
  }

  function updateEditDraft(patch: Partial<DeviceEditDraft>): void {
    setEditDraft((current) => current ? { ...current, ...patch } : current)
  }

  async function saveDeviceEdit(): Promise<void> {
    if (!editingDeviceId || !editDraft) return
    const name = editDraft.name.trim()
    if (!name) {
      notify('error', 'Имя принтера не может быть пустым.')
      return
    }
    const code = editDraft.accessCode.trim()
    if (code && !isAccessCodeValid(code)) {
      notify('error', 'Код доступа должен быть одной строкой длиной 4–64 символа.')
      return
    }
    setDeviceAction(`save:${editingDeviceId}`)
    try {
      const patch: { name?: string; defaultMaterialId?: string | null; accessCode?: string } = {
        name,
        defaultMaterialId: editDraft.defaultMaterialId || null
      }
      if (code) patch.accessCode = code
      const result = await window.api.updateDevice(editingDeviceId, patch)
      if (!result.ok || !result.data) {
        notify('error', result.error ?? 'Не удалось сохранить настройки принтера.')
        return
      }
      cancelEdit()
      await pullBootstrap()
      notify('success', code ? 'Настройки принтера сохранены, новый код доступа записан.' : 'Настройки принтера сохранены.')
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setDeviceAction(null)
    }
  }

  async function connect(device: PrinterDevice): Promise<void> {
    if (deviceAction) return
    setDeviceAction(`connect:${device.id}`)
    try {
      const result = await window.api.connectDevice(device.id)
      await pullBootstrap()
      if (result.ok && result.data) {
        if (result.data.connection === 'online') {
          notify('success', `Принтер «${result.data.name}» подключён. Телеметрия получена.`)
        } else {
          notify('info', result.data.connectionMessage ?? `Устройство сохранено, но подключение не подтверждено (${CONNECTION_META[result.data.connection].label.toLowerCase()}).`)
        }
      } else {
        notify('error', result.error ?? 'Не удалось подключиться к принтеру.')
      }
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setDeviceAction(null)
    }
  }

  async function disconnect(device: PrinterDevice): Promise<void> {
    if (deviceAction) return
    setDeviceAction(`disconnect:${device.id}`)
    try {
      const result = await window.api.disconnectDevice(device.id)
      await pullBootstrap()
      if (result.ok) notify('info', `Принтер «${device.name}» отключён.`)
      else notify('error', result.error ?? 'Не удалось отключить принтер.')
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setDeviceAction(null)
    }
  }

  async function selectActive(device: PrinterDevice): Promise<void> {
    if (deviceAction) return
    setDeviceAction(`select:${device.id}`)
    try {
      const result = await window.api.selectDevice(device.id)
      if (result.ok && result.data) {
        onProject(result.data)
        notify('success', `Устройство «${device.name}» выбрано активным.`)
      } else {
        notify('error', result.error ?? 'Не удалось выбрать устройство.')
      }
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setDeviceAction(null)
    }
  }

  async function removeDevice(device: PrinterDevice): Promise<void> {
    if (deviceAction) return
    const active = project.deviceId === device.id
    const message = active
      ? `Удалить активное устройство «${device.name}»? Оно исчезнет из списка принтеров; проект останется без выбранного физического устройства.`
      : `Удалить устройство «${device.name}» из 3dprintAI?`
    if (!window.confirm(message)) return
    setDeviceAction(`remove:${device.id}`)
    try {
      const result = await window.api.removeDevice(device.id)
      if (!result.ok) {
        notify('error', result.error ?? 'Не удалось удалить устройство.')
        return
      }
      if (editingDeviceId === device.id) cancelEdit()
      await pullBootstrap()
      notify('success', `Устройство «${device.name}» удалено.`)
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setDeviceAction(null)
    }
  }

  async function runDiscovery(): Promise<void> {
    if (scanning || refreshing) return
    setScanning(true)
    try {
      const result = await window.api.discoverDevices()
      if (!result.ok || !result.data) {
        notify('error', result.error ?? 'Не удалось выполнить поиск принтеров.')
        return
      }
      if (result.data.status === 'discovery_in_progress') {
        notify('info', 'Поиск уже выполняется. Дождитесь завершения и повторите сканирование.')
        return
      }
      setDiscovery(result.data)
      const found = result.data.devices
      const fresh = found.filter((device) => !device.alreadyAdded).length
      const added = found.length - fresh
      await pullBootstrap()
      const statusLabel = SCAN_STATUS_LABELS[result.data.status] ?? result.data.status
      if (found.length === 0) {
        notify('info', `${statusLabel}: устройств не найдено. Причины и ограничения показаны в результатах.`)
      } else {
        notify('info', `${statusLabel}: ${found.length} ${plural(found.length, 'устройство', 'устройства', 'устройств')}, новых — ${fresh}, уже добавлено — ${added}.`)
      }
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setScanning(false)
    }
  }

  async function refreshDeviceState(): Promise<void> {
    if (refreshing || scanning) return
    setRefreshing(true)
    try {
      const result = await window.api.refreshDevices()
      await pullBootstrap()
      if (result.ok && result.data) {
        const online = result.data.filter((device) => device.connection === 'online').length
        notify('info', `Состояние устройств обновлено: ${online} из ${result.data.length} в сети.`)
      } else {
        notify('error', result.error ?? 'Не удалось обновить состояние устройств.')
      }
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setRefreshing(false)
    }
  }

  function updateDiscoveryCode(candidateId: string, value: string): void {
    setDiscoveryCodes((current) => ({ ...current, [candidateId]: value }))
  }

  async function saveDiscoveredAndConnect(candidate: DiscoveredDevice): Promise<void> {
    if (savingCandidateId) return
    const code = (discoveryCodes[candidate.candidateId] ?? '').trim()
    if (!isAccessCodeValid(code)) {
      notify('error', 'Введите код доступа с экрана принтера (4–64 символа).')
      return
    }
    setSavingCandidateId(candidate.candidateId)
    try {
      const add = await window.api.addDiscoveredDevice({
        candidateId: candidate.candidateId,
        accessCode: code,
        name: candidate.name ?? candidate.model
      })
      if (!add.ok || !add.data) {
        notify('error', add.error ?? 'Не удалось сохранить обнаруженное устройство.')
        return
      }
      const device = add.data
      setDiscovery((current) => current ? {
        ...current,
        devices: current.devices.map((item) => item.candidateId === candidate.candidateId
          ? { ...item, alreadyAdded: true, requiresAccessCode: !device.hasAccessCode }
          : item)
      } : current)
      setDiscoveryCodes((current) => {
        const next = { ...current }
        delete next[candidate.candidateId]
        return next
      })
      const connection = await window.api.connectDevice(device.id)
      await pullBootstrap()
      if (connection.ok && connection.data) {
        if (connection.data.connection === 'online') {
          notify('success', `Принтер «${connection.data.name}» сохранён и подключён. Телеметрия получена.`)
        } else {
          notify('info', connection.data.connectionMessage ?? 'Устройство сохранено, но подключение ещё не подтверждено.')
        }
      } else {
        notify('error', `Устройство сохранено, но подключиться не удалось: ${connection.error ?? 'неизвестная ошибка'}`)
      }
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setSavingCandidateId(null)
    }
  }

  function openManual(): void {
    setManualError(null)
    setManualOpen(true)
  }

  function updateManualDraft(patch: Partial<ManualDraft>): void {
    setManualError(null)
    setManualDraft((current) => ({ ...current, ...patch }))
  }

  async function addManualDevice(): Promise<void> {
    if (manualSaving || busy) return
    const profile = data.printers.find((printer) => printer.id === manualDraft.profileId)
    if (!profile) {
      setManualError('Выберите профиль принтера.')
      return
    }
    const name = manualDraft.name.trim()
    if (!name) {
      setManualError('Укажите имя принтера.')
      return
    }
    const host = manualDraft.host.trim()
    if (!isIpv4(host)) {
      setManualError('Укажите IPv4-адрес принтера, например 192.168.1.42.')
      return
    }
    const serial = manualDraft.serial.trim()
    if (!isSerialValid(serial)) {
      setManualError('Серийный номер должен содержать только буквы, цифры, точку, дефис или подчёркивание (до 128 символов).')
      return
    }
    const accessCode = manualDraft.accessCode.trim()
    if (accessCode && !isAccessCodeValid(accessCode)) {
      setManualError('Код доступа должен быть одной строкой длиной 4–64 символа.')
      return
    }
    setManualSaving(true)
    setManualError(null)
    try {
      const result = await window.api.addManualDevice({
        name,
        profileId: profile.id,
        host,
        serial,
        accessCode
      })
      if (!result.ok || !result.data) {
        const message = result.error ?? 'Не удалось добавить принтер вручную.'
        setManualError(message)
        notify('error', message)
        return
      }
      const added = result.data
      setManualOpen(false)
      setManualDraft({ name: '', profileId: profile.id, host: '', serial: '', accessCode: '' })
      await pullBootstrap()
      notify('success', added.hasAccessCode
        ? `Принтер «${added.name}» добавлен. Код доступа сохранён — можно подключаться.`
        : `Принтер «${added.name}» добавлен без кода доступа. Подключение станет доступно после сохранения кода.`)
    } catch (error) {
      const message = errorMessage(error)
      setManualError(message)
      notify('error', message)
    } finally {
      setManualSaving(false)
    }
  }

  async function uploadJobGcode(job: PrintJob): Promise<void> {
    if (jobAction) return
    setJobAction(`upload:${job.id}`)
    try {
      const result = await beginJobUpload(job.id)
      if (!result.ok || !result.data) {
        notify('error', result.error ?? 'Не удалось загрузить G-code на принтер.')
        await pullBootstrap()
        return
      }
      const updated = result.data
      await pullBootstrap()
      if (updated.status === 'uploaded') {
        notify('success', 'G-code загружен на принтер. Печать ещё не запущена.')
      } else {
        notify('info', `Статус задания после загрузки: ${JOB_STATUS_META[updated.status].label.toLowerCase()}.`)
      }
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setJobAction(null)
    }
  }

  async function deleteJob(job: PrintJob): Promise<void> {
    if (jobAction) return
    const message = job.status === 'uploaded'
      ? `Удалить задание «${job.modelName}» из списка? Локальная запись исчезнет; загруженный на принтер файл автоматически не удаляется.`
      : `Удалить задание «${job.modelName}» из списка? G-code и модель останутся в проекте.`
    if (!window.confirm(message)) return
    setJobAction(`delete:${job.id}`)
    try {
      const result = await window.api.deleteJob(job.id)
      if (!result.ok) {
        notify('error', result.error ?? 'Не удалось удалить задание.')
        return
      }
      await pullBootstrap()
      notify('success', 'Задание удалено из списка.')
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setJobAction(null)
    }
  }

  async function cancelPreparedJob(job: PrintJob): Promise<void> {
    if (jobAction) return
    const message = job.status === 'uploaded'
      ? `Отменить задание «${job.modelName}»? Локальное задание будет удалено; загруженный на принтер файл сам не удаляется и печать не начиналась.`
      : `Отменить задание «${job.modelName}»? Локальное задание будет удалено; печать не начиналась.`
    if (!window.confirm(message)) return
    setJobAction(`cancel:${job.id}`)
    try {
      const result = await window.api.deleteJob(job.id)
      if (!result.ok) {
        notify('error', result.error ?? 'Не удалось отменить задание.')
        return
      }
      await pullBootstrap()
      notify('success', 'Задание отменено и удалено из списка.')
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setJobAction(null)
    }
  }

  async function requestJobStart(job: PrintJob): Promise<void> {
    if (jobAction) return
    setJobAction(`prepare:${job.id}`)
    try {
      const result = await window.api.prepareJobStart(job.id)
      if (result.ok && result.data) {
        setStartPreview(result.data)
      } else {
        notify('error', result.error ?? 'Запуск невозможен: проверьте подключение и проверку G-code.')
        await pullBootstrap()
      }
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setJobAction(null)
    }
  }

  async function confirmPrintStart(text: string): Promise<void> {
    if (!startPreview || confirmingStart) return
    setConfirmingStart(true)
    try {
      const result = await window.api.confirmJobStart(startPreview.token, text)
      if (!result.ok || !result.data) {
        setStartPreview(null)
        await pullBootstrap()
        notify('error', result.error ?? 'Не удалось подтвердить запуск печати.')
        return
      }
      const job = result.data
      setStartPreview(null)
      await pullBootstrap()
      if (job.status === 'printing') {
        notify('success', 'Принтер подтвердил запуск печати.')
      } else if (job.error) {
        notify('error', job.error)
      } else if (job.status === 'failed' || job.status === 'attention') {
        notify('error', 'Принтер не подтвердил запуск. Печать не считается начатой.')
      } else {
        notify('info', `Команда принята. Статус задания: ${JOB_STATUS_META[job.status].label.toLowerCase()}. Печать не подтверждена.`)
      }
    } catch (error) {
      setStartPreview(null)
      notify('error', errorMessage(error))
    } finally {
      setConfirmingStart(false)
    }
  }

  async function controlPrint(job: PrintJob, action: 'pause' | 'resume'): Promise<void> {
    if (jobAction) return
    setJobAction(`${action}:${job.id}`)
    try {
      const result = await window.api.controlJob(job.id, action)
      await pullBootstrap()
      if (result.ok) {
        notify('info', action === 'pause'
          ? 'Команда паузы отправлена. Принтер подтвердит состояние в телеметрии.'
          : 'Команда продолжения отправлена. Принтер подтвердит состояние в телеметрии.')
      } else {
        notify('error', result.error ?? 'Принтер не принял команду.')
      }
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setJobAction(null)
    }
  }

  async function confirmStopPrint(text: string): Promise<void> {
    if (!stopJob || stoppingJob) return
    const job = stopJob
    setStoppingJob(true)
    try {
      const result = await window.api.controlJob(job.id, 'cancel', text)
      setStopJob(null)
      await pullBootstrap()
      if (result.ok) {
        notify('info', 'Команда остановки отправлена. Печать считается остановленной только после подтверждения принтера.')
      } else {
        notify('error', result.error ?? 'Не удалось отправить команду остановки.')
      }
    } catch (error) {
      setStopJob(null)
      notify('error', errorMessage(error))
    } finally {
      setStoppingJob(false)
    }
  }

  function requestDeviceEdit(device: PrinterDevice): void {
    if (editingDeviceId === device.id) {
      cancelEdit()
      return
    }
    beginEdit(device)
  }

  return (
    <main className="page-view printers-page">
      <header className="page-header">
        <div>
          <h1>Принтеры</h1>
          <p>LAN-обнаружение Bambu Lab и несколько устройств: подключения, материалы и очередь заданий</p>
        </div>
        <div className="page-actions printers-page-actions">
          <button className="primary-button" onClick={() => void runDiscovery()} disabled={busy || scanning || refreshing} title={busy ? 'Дождитесь завершения текущей операции.' : undefined}>
            {scanning ? <LoaderCircle size={16} className="spin" /> : <Radar size={16} />} {scanning ? 'Сканирую…' : 'Найти принтеры'}
          </button>
          <button className="secondary-button" onClick={() => void refreshDeviceState()} disabled={busy || refreshing || scanning} title={busy ? 'Дождитесь завершения текущей операции.' : undefined}>
            {refreshing ? <LoaderCircle size={16} className="spin" /> : <RefreshCw size={16} />} {refreshing ? 'Обновляю…' : 'Обновить'}
          </button>
          <button className="secondary-button" onClick={openManual} disabled={busy || scanning} title={busy ? 'Дождитесь завершения текущей операции.' : undefined}>
            <Plus size={16} /> Добавить вручную
          </button>
        </div>
      </header>

      <div className="printers-scope-note">
        <ShieldAlert size={21} />
        <div>
          <strong>Запуск печати — только Bambu Lab в локальной сети</strong>
          <p>Для реального запуска нужны IP-адрес, серийный номер и код доступа. Профильные и USB-записи не управляют принтером; запуск подтверждается отдельно кнопкой «Подтвердить запуск» и считается начатым только после статуса printing.</p>
        </div>
      </div>

      <div className="printers-summary">
        <div className="printers-summary-card">
          <span className="printers-summary-icon"><Printer size={19} /></span>
          <span className="printers-summary-copy"><strong>{visibleDevices.length}</strong><span>Всего устройств</span><small>{profileDeviceCount} {plural(profileDeviceCount, 'профильная запись', 'профильные записи', 'профильных записей')} · профили не управляют печатью</small></span>
        </div>
        <div className="printers-summary-card">
          <span className="printers-summary-icon printers-summary-icon-online"><Wifi size={19} /></span>
          <span className="printers-summary-copy"><strong>{onlineCount}</strong><span>В сети</span><small>по подтверждённому LAN-подключению</small></span>
        </div>
        <div className="printers-summary-card">
          <span className="printers-summary-icon printers-summary-icon-print"><Activity size={19} /></span>
          <span className="printers-summary-copy"><strong>{printingCount}</strong><span>Печатают</span><small>онлайн-телеметрия RUNNING / PREPARE / PAUSE</small></span>
        </div>
        <div className="printers-summary-card">
          <span className="printers-summary-icon printers-summary-icon-jobs"><ClipboardList size={19} /></span>
          <span className="printers-summary-copy"><strong>{project.jobs.length}</strong><span>Заданий</span><small>{activeJobCount} в работе</small></span>
        </div>
      </div>

      {discovery && (
        <section className="printers-section printers-scan">
          <BambuLanGuide compact />
          <div className="printers-section-head">
            <div>
              <span className="eyebrow">Сканирование</span>
              <h2>Найденные устройства</h2>
              <p>SSDP-поиск Bambu Lab по LAN и USB-устройства из Windows PnP. Результаты не означают, что принтер уже подключён.</p>
            </div>
            <div className="printers-section-meta printers-scan-meta">
              <Badge tone={scanTone(discovery.status)}>{SCAN_STATUS_LABELS[discovery.status] ?? discovery.status}</Badge>
              <span>{formatDate(discovery.scannedAt)}</span>
              <span>{discovery.devices.length} найдено · {scanNewCount} новых · {scanCodeCount} без кода</span>
            </div>
          </div>

          {discovery.interfaces && discovery.interfaces.length > 0 && (
            <div className="printers-scan-interfaces">
              <Network size={13} /><span>IPv4-интерфейсы: {discovery.interfaces.join(', ')}</span>
            </div>
          )}

          {discovery.devices.length === 0 ? (
            <div className="printers-scan-empty">
              <Radar size={25} />
              <strong>Устройства не найдены</strong>
              <p>Автоматически обнаруживаются только Bambu Lab в LAN. Убедитесь, что принтер включён, находится в той же сети и включён LAN-режим; ограничения ниже относятся к результату сканирования.</p>
            </div>
          ) : (
            <div className="printers-candidate-grid">
              {discovery.devices.map((candidate) => (
                <DiscoveredCandidate
                  key={candidate.candidateId}
                  candidate={candidate}
                  profileName={candidate.profileId ? profileById.get(candidate.profileId)?.name ?? null : null}
                  code={discoveryCodes[candidate.candidateId] ?? ''}
                  saving={savingCandidateId === candidate.candidateId}
                  blocked={scanning || savingCandidateId !== null || busy}
                  onCodeChange={(value) => updateDiscoveryCode(candidate.candidateId, value)}
                  onSaveConnect={() => void saveDiscoveredAndConnect(candidate)}
                />
              ))}
            </div>
          )}

          {discovery.limitations.length > 0 && (
            <div className="printers-limitations">
              <div className="printers-limitations-title"><AlertTriangle size={14} /> Ограничения обнаружения</div>
              {discovery.limitations.map((limitation, index) => (
                <div className="printers-note" key={`scan-limitation-${index}`}><span>{limitation}</span></div>
              ))}
            </div>
          )}
        </section>
      )}

      <section className="printers-section printers-farm-section">
        <div className="printers-section-head">
          <div>
            <span className="eyebrow">Печать</span>
            <h2>Принтеры</h2>
            <p>Компактные карточки: состояние, температуры, текущий файл и управление печатью в реальном времени.</p>
          </div>
          <div className="printers-section-meta">
            <span>{visibleDevices.length} устройств · {onlineCount} в сети</span>
          </div>
        </div>
        <div className="printer-tile-grid">
          {visibleDevices.map((device) => {
            const job = latestJobByDevice.get(device.id) ?? null
            return (
              <PrinterTile
                key={`tile-${device.id}`}
                device={device}
                active={project.deviceId === device.id}
                job={job}
                slice={job ? sliceById.get(job.sliceId) : undefined}
                maintenance={maintenanceByDevice[device.id] ?? null}
                busy={deviceAction === `connect:${device.id}`}
                onConnect={() => void connect(device)}
                onSelect={() => void selectActive(device)}
                onMaintenance={() => onOpenMaintenance(device.id)}
                onSettings={() => onOpenSettings(device.id)}
                onRemove={() => void removeDevice(device)}
                onPause={(job) => void controlPrint(job, 'pause')}
                onResume={(job) => void controlPrint(job, 'resume')}
                onStop={(job) => setStopJob(job)}
                onCancel={(job) => void cancelPreparedJob(job)}
                onBootstrap={onBootstrap}
                notify={notify}
              />
            )
          })}
        </div>
      </section>

      <details className="printers-section printers-device-details">
        <summary className="printers-details-summary">
          <span><Wrench size={14} /> Подключение и настройка устройств</span>
          <span>{visibleDevices.length} {plural(visibleDevices.length, 'устройство', 'устройства', 'устройств')}</span>
        </summary>
        <div className="printers-devices-section">
        <div className="printers-section-head">
          <div>
            <span className="eyebrow">Подключения</span>
            <h2>Устройства проекта</h2>
            <p>Реальные устройства проекта с состоянием подключения, телеметрией и филаментами. Если принтер не передал данные, интерфейс покажет «нет данных», а не подставит значения.</p>
          </div>
          <div className="printers-section-meta">
            {activeDevice && <Badge tone="info"><CheckCircle2 size={12} /> Активное: {activeDevice.name}</Badge>}
            <span>{visibleDevices.length} {plural(visibleDevices.length, 'устройство', 'устройства', 'устройств')}</span>
          </div>
        </div>

        {visibleDevices.length === 0 ? (
          <div className="printers-empty">
            <Printer size={28} />
            <strong>В списке нет принтеров</strong>
            <p>Найдите устройство в LAN или добавьте его вручную. Для запуска понадобится Bambu Lab с IP, серийным номером и кодом доступа.</p>
            <button className="primary-button" onClick={openManual} disabled={busy || scanning}><Plus size={16} /> Добавить вручную</button>
          </div>
        ) : (
          <div className="printers-device-grid">
            {visibleDevices.map((device) => (
              <DeviceCard
                key={device.id}
                device={device}
                active={project.deviceId === device.id}
                profileName={device.profileId ? profileById.get(device.profileId)?.name ?? null : null}
                material={device.defaultMaterialId ? materialById.get(device.defaultMaterialId) : undefined}
                materials={data.materials}
                editDraft={editingDeviceId === device.id ? editDraft : null}
                savingEdit={deviceAction === `save:${device.id}`}
                actionBusy={deviceAction}
                canRemove={devices.length > 1}
                maintenance={maintenanceByDevice[device.id] ?? null}
                onMaintenance={() => onOpenMaintenance(device.id)}
                onSettings={() => onOpenSettings(device.id)}
                onConnect={() => void connect(device)}
                onDisconnect={() => void disconnect(device)}
                onSelect={() => void selectActive(device)}
                onEdit={() => requestDeviceEdit(device)}
                onCancelEdit={cancelEdit}
                onSaveEdit={() => void saveDeviceEdit()}
                onRemove={() => void removeDevice(device)}
                onDraftChange={updateEditDraft}
              />
            ))}
          </div>
        )}
        </div>
      </details>

      <section className="printers-section printers-jobs-section">
        <div className="printers-section-head">
          <div>
            <span className="eyebrow">Задания</span>
            <h2>Задания проекта</h2>
            <p>Загрузка файла и запуск — разные действия. Физический запуск требует отдельного подтверждения кнопкой.</p>
          </div>
          <div className="printers-section-meta">
            <span>{project.jobs.length} {plural(project.jobs.length, 'задание', 'задания', 'заданий')}</span>
            <span>{activeJobCount} в работе</span>
            <button className="printers-dispatch-open" onClick={() => setDispatchSource(null)} disabled={project.jobs.length === 0}>
              <CopyPlus size={13} /> На несколько
            </button>
          </div>
        </div>

        {sortedJobs.length === 0 ? (
          <div className="printers-empty">
            <ClipboardList size={28} />
            <strong>Заданий пока нет</strong>
            <p>Сначала подготовьте G-code в разделе моделей или через AI-технолога. После подготовки здесь появится задание для отправки на принтер.</p>
          </div>
        ) : (
          <div className="printers-jobs">
            {sortedJobs.map((job) => (
              <JobRow
                key={job.id}
                job={job}
                device={deviceById.get(job.deviceId)}
                material={materialById.get(job.materialId)}
                slice={sliceById.get(job.sliceId)}
                projectMaterialId={project.materialId}
                actionBusy={jobAction}
                onUpload={() => void uploadJobGcode(job)}
                onPrepareStart={() => void requestJobStart(job)}
                onPause={() => void controlPrint(job, 'pause')}
                onResume={() => void controlPrint(job, 'resume')}
                onStop={() => setStopJob(job)}
                onDelete={() => void deleteJob(job)}
                onDispatch={() => setDispatchSource(job)}
              />
            ))}
          </div>
        )}
      </section>

      {dispatchSource !== undefined && (
        <DispatchJobsModal
          initialJob={dispatchSource}
          jobs={sortedJobs}
          slices={project.slices}
          devices={visibleDevices}
          existingJobs={project.jobs}
          onClose={() => setDispatchSource(undefined)}
          onBootstrap={onBootstrap}
          notify={notify}
        />
      )}

      {startPreview && (
        <StartPrintModal
          preview={startPreview}
          project={project}
          material={materialById.get(startPreview.job.materialId)}
          saving={confirmingStart}
          onClose={() => setStartPreview(null)}
          onConfirm={(text) => void confirmPrintStart(text)}
        />
      )}

      {stopJob && (
        <StopPrintModal
          job={stopJob}
          saving={stoppingJob}
          onClose={() => setStopJob(null)}
          onConfirm={(text) => void confirmStopPrint(text)}
        />
      )}

      <OctoPrintPanel devices={data.octoprintDevices} notify={notify} onBootstrap={onBootstrap} />

      {manualOpen && (
        <ManualDeviceModal
          draft={manualDraft}
          printers={data.printers}
          error={manualError}
          saving={manualSaving}
          pageBusy={busy}
          onChange={updateManualDraft}
          onClose={() => setManualOpen(false)}
          onSubmit={() => void addManualDevice()}
        />
      )}
    </main>
  )
}

interface PrinterTileProps {
  device: PrinterDevice
  active: boolean
  job: PrintJob | null
  slice: SliceRecord | undefined
  maintenance: MaintenanceDashboard | null
  busy: boolean
  onConnect: () => void
  onSelect: () => void
  onMaintenance: () => void
  onSettings: () => void
  onRemove: () => void
  onPause: (job: PrintJob) => void
  onResume: (job: PrintJob) => void
  onStop: (job: PrintJob) => void
  onCancel: (job: PrintJob) => void
  onBootstrap: (data: BootstrapData) => void
  notify: (tone: 'success' | 'error' | 'info', text: string) => void
}

function PrinterTile(props: PrinterTileProps): JSX.Element {
  const { device, active, job, slice, maintenance, busy, onConnect, onSelect, onMaintenance, onSettings, onRemove, onPause, onResume, onStop, onCancel, onBootstrap, notify } = props
  const telemetry = device.telemetry
  const state = telemetry?.gcodeState?.toUpperCase() ?? null
  const online = device.connection === 'online'
  const activePrint = state != null && ['PREPARE', 'RUNNING', 'PAUSE'].includes(state)
  const paused = state === 'PAUSE'
  const progress = activePrint && telemetry?.progress != null ? clampPercent(telemetry.progress) : null
  const photo = device.profileId ? PRINTER_PHOTOS[device.profileId] : null
  const status = !online
    ? 'Не в сети'
    : state === 'IDLE'
      ? 'Готов'
      : state === 'PAUSE'
        ? 'Пауза'
        : activePrint
          ? 'Печать'
          : state === 'FINISH'
            ? 'Завершено'
            : state === 'FAILED'
              ? 'Ошибка'
              : device.connection === 'auth_required'
                ? 'Нужен код'
                : 'Подключён'
  const overdue = maintenance?.tasks.filter((task) => task.status === 'overdue').length ?? 0
  const attention = maintenance?.tasks.filter((task) => task.status === 'due_soon' || task.status === 'not_done').length ?? 0
  const nozzle = telemetry?.nozzleTemp != null ? `${Math.round(telemetry.nozzleTemp)}° / ${telemetry.nozzleTarget != null ? Math.round(telemetry.nozzleTarget) : '—'}°` : '—'
  const bed = telemetry?.bedTemp != null ? `${Math.round(telemetry.bedTemp)}° / ${telemetry.bedTarget != null ? Math.round(telemetry.bedTarget) : '—'}°` : '—'
  const fileName = telemetry?.jobFile ?? job?.remoteName ?? job?.modelName ?? null
  const remaining = telemetry?.remainingSeconds != null ? formatDuration(telemetry.remainingSeconds) : null
  const layer = telemetry?.layer != null ? `${telemetry.layer}${telemetry.totalLayers != null ? ` / ${telemetry.totalLayers}` : ''}` : '—'

  return (
    <article className={`printer-tile${active ? ' active' : ''}${activePrint ? ' printing' : ''}`}>
      <div className="printer-tile-head">
        <div>
          <h3>{device.name}</h3>
          <small>{device.model} · сопло {device.nozzleDiameter} мм{device.virtual ? ` · ${device.amsType === 'ams_lite' ? 'AMS Lite' : 'AMS'} · ${device.slots.length} слота` : ''}</small>
        </div>
        <div className="printer-tile-head-actions">
          <span className={`printer-tile-status${activePrint ? ' live' : !online ? ' offline' : ''}`}><i />{status}</span>
          <button className="printer-tile-maint" onClick={onMaintenance} title="Обслуживание">
            <Wrench size={12} />{overdue > 0 ? <b className="bad">{overdue}</b> : attention > 0 ? <b className="warn">{attention}</b> : null}
          </button>
          <button className="printer-tile-maint" onClick={onSettings} title="Настройки печати этого принтера">
            <Settings2 size={12} />
          </button>
          <button className="printer-tile-maint danger" onClick={onRemove} title="Удалить принтер">
            <Trash2 size={12} />
          </button>
        </div>
      </div>

      <div className="printer-tile-body">
        <div className="printer-tile-photo">
          {photo ? <img src={photo} alt={`${device.model} — фото принтера`} title="Фото: Bambu Lab / OrcaSlicer" /> : <Printer size={38} />}
        </div>
        <div className="printer-tile-data">
          <div className="printer-tile-temp"><span>Темп. сопла</span><strong>{nozzle}</strong></div>
          <div className="printer-tile-temp"><span>Стол</span><strong>{bed}</strong></div>
          <div className="printer-tile-temp"><span>Слой</span><strong>{layer}</strong></div>
          <div className="printer-tile-temp"><span>Осталось</span><strong>{remaining ?? '—'}</strong></div>
        </div>
      </div>

      <div className="printer-tile-file" title={fileName ?? undefined}>{fileName ?? 'Нет активного файла'}</div>

      <div className="printer-tile-progress">
        <div><span>{activePrint ? 'Печать' : job ? `Задание: ${job.plateLabel ?? job.modelName}` : 'Текущее состояние'}</span><strong>{progress == null ? status : `${Math.round(progress)}%`}</strong></div>
        <div className="printer-tile-progress-track"><div style={{ width: `${progress ?? 0}%` }} /></div>
      </div>

      <div className="printer-tile-controls">
        {activePrint && job ? (
          <>
            <button className="printer-tile-btn pause" onClick={() => paused ? onResume(job) : onPause(job)} disabled={!online} title={!online ? 'Нет LAN-подключения' : undefined}>
              {paused ? <Play size={13} /> : <Pause size={13} />}{paused ? 'Продолжить' : 'Пауза'}
            </button>
            <button className="printer-tile-btn stop" onClick={() => onStop(job)} disabled={!online} title={!online ? 'Нет LAN-подключения' : undefined}><Square size={13} /> Стоп</button>
          </>
        ) : job ? (
          <>
            <PrintJobControl job={job} device={device} slice={slice} onBootstrap={onBootstrap} notify={notify} className="printer-tile-btn primary" compact />
            {(job.status === 'prepared' || job.status === 'uploaded') && (
              <button className="printer-tile-btn cancel" onClick={() => onCancel(job)} title="Отменить до запуска">
                <X size={13} /> Отменить
              </button>
            )}
          </>
        ) : activePrint ? (
          <span className="printer-tile-nojob">Печать идёт, но задание создано вне 3dprintAI — управление из приложения недоступно</span>
        ) : (
          <span className="printer-tile-nojob">{online ? 'Нет задания для этого принтера' : 'Подключите принтер и выберите задание'}</span>
        )}
      </div>

      <div className="printer-tile-footer">
        {!online && <button className="printer-tile-link" onClick={onConnect} disabled={busy}>{busy ? 'Подключение…' : 'Подключить'}</button>}
        {!active && <button className="printer-tile-link" onClick={onSelect}>Сделать активным</button>}
        {overdue > 0 && <span className="printer-tile-alert">{overdue} просрочено</span>}
        {overdue === 0 && attention > 0 && <span className="printer-tile-note">{attention} по регламенту</span>}
      </div>
    </article>
  )
}

interface DeviceCardProps {
  device: PrinterDevice
  active: boolean
  profileName: string | null
  material: MaterialInfo | undefined
  materials: MaterialInfo[]
  editDraft: DeviceEditDraft | null
  savingEdit: boolean
  actionBusy: string | null
  canRemove: boolean
  maintenance: MaintenanceDashboard | null
  onMaintenance: () => void
  onSettings: () => void
  onConnect: () => void
  onDisconnect: () => void
  onSelect: () => void
  onEdit: () => void
  onCancelEdit: () => void
  onSaveEdit: () => void
  onRemove: () => void
  onDraftChange: (patch: Partial<DeviceEditDraft>) => void
}

function DeviceCard(props: DeviceCardProps): JSX.Element {
  const {
    device, active, profileName, material, materials, editDraft, savingEdit, actionBusy, canRemove, maintenance, onMaintenance, onSettings,
    onConnect, onDisconnect, onSelect, onEdit, onCancelEdit, onSaveEdit, onRemove, onDraftChange
  } = props

  const SourceIcon = SOURCE_ICONS[device.source]
  const isOnline = device.connection === 'online'
  const isConnecting = device.connection === 'connecting' || actionBusy === `connect:${device.id}`
  const shownConnection = actionBusy === `connect:${device.id}` && !isOnline ? 'connecting' : device.connection
  const connectBlocker = getConnectBlocker(device)
  const controlsLocked = actionBusy !== null
  const selectTitle = active
    ? 'Устройство уже активно в проекте.'
    : !device.profileId
      ? 'Для этого устройства нет профиля слайсинга.'
      : undefined
  const removeTitle = !canRemove ? 'Нельзя удалить единственное устройство.' : undefined
  const editing = editDraft !== null
  const maintenanceOverdue = maintenance?.tasks.filter((task) => task.status === 'overdue').length ?? 0
  const maintenanceSoon = maintenance?.tasks.filter((task) => task.status === 'due_soon' || task.status === 'not_done').length ?? 0
  const hourTask = maintenance?.tasks
    .filter((task) => Boolean(task.task.interval?.hours))
    .map((task) => {
      const interval = task.task.interval?.hours ?? 0
      const start = task.hoursAtLastService ?? 0
      const due = task.nextDueHours ?? start + interval
      return { task, start, due, total: Math.max(0.1, due - start) }
    })
    .sort((left, right) => (left.due - (maintenance?.hours ?? 0)) - (right.due - (maintenance?.hours ?? 0)))[0]
  const hourRemaining = hourTask ? Math.max(0, hourTask.due - (maintenance?.hours ?? 0)) : 0
  const hourPercent = hourTask ? Math.max(0, Math.min(100, (((maintenance?.hours ?? 0) - hourTask.start) / hourTask.total) * 100)) : 0

  return (
    <article className={`printers-device${active ? ' printers-device-active' : ''}`}>
      <div className="printers-device-head">
        <span className="printers-device-icon"><Printer size={20} /></span>
        <div className="printers-device-title">
          <h3 title={device.name}>{device.name}</h3>
          <p>{device.model}{device.manufacturer && device.manufacturer !== device.model ? ` · ${device.manufacturer}` : ''}</p>
          <div className="printers-device-badges">
            <Badge tone="neutral"><SourceIcon size={12} /> {SOURCE_LABELS[device.source]}</Badge>
            <ConnectionBadge state={shownConnection} />
            {active && <Badge tone="info"><CheckCircle2 size={12} /> Активно</Badge>}
            {device.hasAccessCode && <Badge tone="neutral"><KeyRound size={12} /> код сохранён</Badge>}
          </div>
        </div>
        <div className="printers-device-maintenance">
          <button className="printers-maintenance-button" onClick={onMaintenance}>
            <Wrench size={13} /> Обслуживание
            {maintenanceOverdue > 0 && <b className="bad">{maintenanceOverdue}</b>}
            {maintenanceOverdue === 0 && maintenanceSoon > 0 && <b className="warn">{maintenanceSoon}</b>}
          </button>
          <button className="printers-maintenance-button" onClick={onSettings}>
            <Settings2 size={13} /> Настройки
          </button>
          <small>
            {maintenance
              ? `${maintenance.tasks.length} работ · ${maintenanceOverdue > 0 ? `${maintenanceOverdue} просрочено` : maintenanceSoon > 0 ? `${maintenanceSoon} требуют внимания` : 'по регламенту'}`
              : 'регламент не загружен'}
          </small>
          {hourTask && (
            <div className="printers-hours-bar">
              <div className="printers-hours-bar-head"><span>Наработка {maintenance?.hours.toFixed(1)} ч</span><b>осталось {hourRemaining.toFixed(1)} ч</b></div>
              <div className={`maintenance-progress-bar ${hourPercent >= 100 ? 'overdue' : ''}`}><span style={{ width: `${hourPercent}%` }} /></div>
              <small>{hourTask.task.task.title} · {hourTask.total.toFixed(0)} ч</small>
            </div>
          )}
        </div>
      </div>
      {device.connectionMessage && (
        <div className={`printers-device-message${device.connection === 'error' || device.connection === 'auth_required' ? ' printers-device-message-warn' : ''}`}>
          <AlertCircle size={13} />
          <span>{device.connectionMessage}</span>
        </div>
      )}

      <div className="printers-meta-grid">
        <div className="printers-meta">
          <span>IP-адрес</span>
          <strong className={device.host ? 'printers-mono' : ''}>{device.host ?? 'нет данных'}</strong>
        </div>
        <div className="printers-meta">
          <span>Серийный номер</span>
          <strong className={device.serial ? 'printers-mono' : ''}>{device.serial ?? 'нет данных'}</strong>
        </div>
        <div className="printers-meta">
          <span>Сопло</span>
          <strong>{device.nozzleDiameter} мм</strong>
        </div>
        <div className="printers-meta">
          <span>Профиль</span>
          <strong>{device.profileId ? `${profileName ?? 'Неизвестный профиль'} · ${device.profileId}` : 'нет профиля'}</strong>
        </div>
        <div className="printers-meta">
          <span>Материал по умолчанию</span>
          <strong>{material ? `${material.name} (${material.type})` : device.defaultMaterialId ? `Неизвестный материал · ${device.defaultMaterialId}` : 'не задан'}</strong>
          {device.materialSource && <em className="printers-material-source">{device.materialSource === 'auto' ? 'определён из RFID/принтера' : device.materialSource === 'manual' ? 'выбран вручную' : 'из профиля'}</em>}
        </div>
        <div className="printers-meta">
          <span>Код доступа</span>
          <strong>{device.hasAccessCode ? 'сохранён' : 'не задан'}</strong>
        </div>
        <div className="printers-meta">
          <span>Последнее обнаружение</span>
          <strong>{device.lastSeenAt ? formatDate(device.lastSeenAt) : 'нет данных'}</strong>
        </div>
      </div>

      <div>
        <div className="printers-subhead"><span>Возможности</span><span>из профиля и текущего подключения</span></div>
        <div className="printers-caps">
          {CAPABILITY_ITEMS.map((item) => {
            const available = device.capabilities[item.key]
            const hint = item.key === 'camera'
              ? 'Камера доступна только если её поток передаёт прошивка; приложение не придумывает данные.'
              : item.key === 'jobControl' && !available
                ? 'Управление заданиями доступно только при подтверждённом подключении.'
                : available ? 'Флаг доступности в профиле или текущем состоянии.' : 'Недоступно по данным приложения.'
            return <span key={item.key} className={`printers-cap ${available ? 'printers-cap-on' : 'printers-cap-off'}`} title={hint}>{item.label}</span>
          })}
        </div>
        <p className="printers-caps-note">Флаги описывают профиль и текущее состояние; они не означают, что принтер уже подключён.</p>
      </div>

      {device.capabilities.notes.length > 0 && (
        <div className="printers-notes">
          {device.capabilities.notes.map((note, index) => (
            <div className="printers-note" key={`${device.id}-cap-note-${index}`}>
              <AlertTriangle size={12} /><span>{note}</span>
            </div>
          ))}
        </div>
      )}

      <TelemetryPanel device={device} />
      <FilamentsPanel device={device} />

      {editDraft && (
        <div className="printers-edit">
          <label className="printers-field printers-field-wide">Имя принтера
            <input value={editDraft.name} maxLength={80} onChange={(event) => onDraftChange({ name: event.target.value })} />
          </label>
          <label className="printers-field">Новый код доступа
            <input
              type="password"
              value={editDraft.accessCode}
              autoComplete="off"
              placeholder={device.hasAccessCode ? 'сохранён; пустое поле не меняет' : 'код с экрана принтера'}
              onChange={(event) => onDraftChange({ accessCode: event.target.value })}
            />
          </label>
          <label className="printers-field">Материал по умолчанию
            <select value={editDraft.defaultMaterialId} onChange={(event) => onDraftChange({ defaultMaterialId: event.target.value })}>
              <option value="">Не задан</option>
              {materials.map((item) => <option key={item.id} value={item.id}>{item.name} ({item.type})</option>)}
              {editDraft.defaultMaterialId && !materials.some((item) => item.id === editDraft.defaultMaterialId) && (
                <option value={editDraft.defaultMaterialId}>Неизвестный материал</option>
              )}
            </select>
          </label>
          <div className="printers-form-hint printers-field-wide">
            Код доступа — одна строка 4–64 символа. Оставьте поле пустым, чтобы не менять сохранённый код.
          </div>
          <div className="printers-edit-actions">
            <button className="secondary-button" onClick={onCancelEdit} disabled={savingEdit}>Отмена</button>
            <button className="primary-button" onClick={onSaveEdit} disabled={savingEdit || !editDraft.name.trim()}>
              {savingEdit ? <LoaderCircle size={14} className="spin" /> : <Save size={14} />} Сохранить
            </button>
          </div>
        </div>
      )}

      <div className="printers-device-actions">
        {isOnline ? (
          <button className="secondary-button" onClick={onDisconnect} disabled={controlsLocked}>
            {actionBusy === `disconnect:${device.id}` ? <LoaderCircle size={14} className="spin" /> : <WifiOff size={14} />} Отключить
          </button>
        ) : (
          <button
            className="primary-button"
            onClick={onConnect}
            disabled={controlsLocked || isConnecting || connectBlocker !== null}
            title={connectBlocker ?? (isConnecting ? 'Подключение уже выполняется.' : undefined)}
          >
            {isConnecting ? <LoaderCircle size={14} className="spin" /> : <Wifi size={14} />}
            {isConnecting ? 'Подключение…' : 'Подключить'}
          </button>
        )}
        <button
          className="secondary-button"
          onClick={onSelect}
          disabled={controlsLocked || active || !device.profileId}
          title={selectTitle}
        >
          {actionBusy === `select:${device.id}` ? <LoaderCircle size={14} className="spin" /> : <CheckCircle2 size={14} />} Сделать активным
        </button>
        <button className="secondary-button" onClick={onEdit} disabled={controlsLocked}>
          {editing ? <X size={14} /> : <Pencil size={14} />} {editing ? 'Закрыть' : 'Изменить'}
        </button>
        <button className="secondary-button printers-text-danger" onClick={onRemove} disabled={controlsLocked || !canRemove} title={removeTitle}>
          {actionBusy === `remove:${device.id}` ? <LoaderCircle size={14} className="spin" /> : <Trash2 size={14} />} Удалить
        </button>
      </div>

      {!isOnline && connectBlocker && (
        <div className="printers-blocker">
          <AlertCircle size={13} /><span>{connectBlocker}</span>
        </div>
      )}
    </article>
  )
}

function TelemetryPanel({ device }: { device: PrinterDevice }): JSX.Element {
  const telemetry = device.telemetry
  if (!telemetry) {
    return (
      <div className="printers-telemetry">
        <div className="printers-subhead"><span>Телеметрия</span><Badge tone="neutral">нет данных</Badge></div>
        <div className="printers-empty-note">
          {device.connection === 'online'
            ? 'Принтер подключён, но ещё не передал статус. Нажмите «Обновить» или дождитесь следующего сообщения.'
            : 'Нет данных: температуры, прогресс и задание появятся после LAN-подключения.'}
        </div>
      </div>
    )
  }

  const state = telemetry.gcodeState?.toUpperCase() ?? null
  const activePrint = state != null && ['PREPARE', 'RUNNING', 'PAUSE'].includes(state)
  const live = device.connection === 'online' && telemetry.freshness === 'live'
  const progress = activePrint && telemetry.progress != null ? clampPercent(telemetry.progress) : null
  const freshnessTone: BadgeTone = telemetry.freshness === 'live' ? 'good' : telemetry.freshness === 'stale' ? 'warn' : 'neutral'
  const freshnessLabel = telemetry.freshness === 'live' ? 'live' : telemetry.freshness === 'stale' ? 'устарело' : 'не приходила'

  return (
    <div className={`printers-telemetry${live ? '' : ' printers-telemetry-stale'}`}>
      <div className="printers-subhead">
        <span>Телеметрия</span>
        <Badge tone={freshnessTone}>{freshnessLabel}</Badge>
      </div>
      {!live && (
        <div className="printers-telemetry-note">
          Последние известные данные{device.connection !== 'online' ? '; принтер не в сети' : ''}. Не считайте их текущим состоянием печати.
        </div>
      )}
      <div className="printers-telemetry-grid">
        <div className="printers-telemetry-metric">
          <Thermometer size={13} />
          <div><span>Темп. сопла</span><strong>{formatTemperature(telemetry.nozzleTemp, telemetry.nozzleTarget)}</strong></div>
        </div>
        <div className="printers-telemetry-metric">
          <Layers3 size={13} />
          <div><span>Стол</span><strong>{formatTemperature(telemetry.bedTemp, telemetry.bedTarget)}</strong></div>
        </div>
        <div className="printers-telemetry-metric">
          <Activity size={13} />
          <div><span>Состояние</span><strong>{state ?? 'нет данных'}</strong></div>
        </div>
        <div className="printers-telemetry-metric">
          <Clock3 size={13} />
          <div><span>Осталось</span><strong>{activePrint && telemetry.remainingSeconds != null ? formatDuration(telemetry.remainingSeconds) : 'нет активной печати'}</strong></div>
        </div>
        <div className="printers-telemetry-metric printers-telemetry-wide">
          <FileCode2 size={13} />
          <div><span>Задание</span><strong>{telemetry.jobName ?? telemetry.jobFile ?? 'нет данных'}</strong></div>
        </div>
        <div className="printers-telemetry-metric">
          <Layers3 size={13} />
          <div><span>Слой</span><strong>{!activePrint ? 'нет активной печати' : telemetry.layer == null && telemetry.totalLayers == null ? 'нет данных' : `${telemetry.layer ?? '—'}${telemetry.totalLayers != null ? ` / ${telemetry.totalLayers}` : ''}`}</strong></div>
        </div>
      </div>
      <div className="printers-progress">
        <div className="printers-progress-label"><span>Прогресс</span><strong>{progress == null ? 'нет активной печати' : `${Math.round(progress)}%`}</strong></div>
        <div className="printers-progress-track">
          <div className="printers-progress-fill" style={{ width: `${progress ?? 0}%` }} />
        </div>
      </div>
      {(telemetry.errors.length > 0 || telemetry.hmsCodes.length > 0) && (
        <div className="printers-telemetry-errors">
          {telemetry.errors.map((error, index) => (
            <div className="printers-note" key={`telemetry-error-${index}`}><AlertCircle size={12} /><span>{error}</span></div>
          ))}
          {telemetry.hmsCodes.map((code) => (
            <div className="printers-note" key={`hms-${code}`}><AlertTriangle size={12} /><span>HMS: {code}</span></div>
          ))}
        </div>
      )}
      <div className="printers-telemetry-time">Получено: {formatDate(telemetry.receivedAt)}</div>
    </div>
  )
}

function FilamentsPanel({ device }: { device: PrinterDevice }): JSX.Element {
  const [backupBusy, setBackupBusy] = useState(false)
  const [backupError, setBackupError] = useState<string | null>(null)
  const [backupLocal, setBackupLocal] = useState<boolean | null>(() => {
    try {
      const raw = localStorage.getItem(`3dprintai.autoSwitchFilament.${device.id}`)
      return raw === null ? null : raw === '1'
    } catch { return null }
  })
  const autoBackup = device.telemetry?.autoSwitchFilament ?? backupLocal

  async function toggleAutoSwitch(enabled: boolean): Promise<void> {
    setBackupBusy(true)
    setBackupError(null)
    const result = await window.api.setAutoSwitchFilament(device.id, enabled)
    setBackupBusy(false)
    if (result.ok) {
      setBackupLocal(enabled)
      try { localStorage.setItem(`3dprintai.autoSwitchFilament.${device.id}`, enabled ? '1' : '0') } catch { /* optional */ }
    }
    else setBackupError(result.error ?? 'Не удалось переключить AMS filament backup.')
  }

  return (
    <div className="printers-filaments">
      <div className="printers-subhead">
        <span>Филаменты и AMS</span>
        <span>{device.filaments.length > 0 ? `${device.filaments.length} ${plural(device.filaments.length, 'слот', 'слота', 'слотов')}` : 'нет данных'}</span>
      </div>
      <label
        className="printers-ams-backup"
        title="AMS автоматически продолжит печать с другой катушки с тем же типом и цветом филамента, когда текущая закончится"
      >
        <input
          type="checkbox"
          checked={autoBackup === true}
          disabled={backupBusy || device.connection !== 'online'}
          onChange={(event) => void toggleAutoSwitch(event.target.checked)}
        />
        <span>
          <strong>AMS filament backup</strong>
          <small>Автопереключение на другую катушку с тем же филаментом, когда текущая заканчивается{autoBackup === null ? ' · состояние неизвестно' : ''}</small>
        </span>
      </label>
      {backupError && <div className="printers-note"><AlertTriangle size={12} /><span>{backupError}</span></div>}
      {device.filaments.length === 0 ? (
        <div className="printers-empty-note">
          {device.connection === 'online'
            ? 'Нет данных: принтер не передал филаменты или AMS. Приложение не угадывает материал и остаток.'
            : 'Нет данных: подключите принтер, чтобы получить слоты AMS/филаментов.'}
        </div>
      ) : (
        <div className="printers-filament-list">
          {device.filaments.map((filament) => {
            const swatch = filamentColor(filament.color)
            const remaining = filament.remainingPercent == null ? null : clampPercent(filament.remainingPercent)
            return (
              <div className="printers-filament" key={filament.id}>
                <span
                  className={`printers-swatch${swatch ? '' : ' printers-swatch-empty'}`}
                  style={swatch ? { backgroundColor: swatch } : undefined}
                  title={filament.colorName ?? filament.color ?? 'цвет не указан'}
                />
                <div className="printers-filament-copy">
                  <strong>{filament.type ?? 'тип: нет данных'}{filament.name ? ` · ${filament.name}` : ' · название не передано'}</strong>
                  <small>Слот {filament.slot} · {filament.colorName ?? filament.color ?? 'цвет: нет данных'}</small>
                </div>
                <div className="printers-filament-side">
                  <span className="printers-filament-source">источник: {FILAMENT_SOURCE_LABELS[filament.source]}</span>
                  {remaining == null ? (
                    <small>остаток: нет данных</small>
                  ) : (
                    <div className="printers-filament-remaining">
                      <div className="printers-progress-label"><span>остаток</span><strong>{Math.round(remaining)}%</strong></div>
                      <div className="printers-progress-track"><div className="printers-progress-fill" style={{ width: `${remaining}%` }} /></div>
                    </div>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

interface DiscoveredCandidateProps {
  candidate: DiscoveredDevice
  profileName: string | null
  code: string
  saving: boolean
  blocked: boolean
  onCodeChange: (value: string) => void
  onSaveConnect: () => void
}

function DiscoveredCandidate(props: DiscoveredCandidateProps): JSX.Element {
  const { candidate, profileName, code, saving, blocked, onCodeChange, onSaveConnect } = props
  const codeValid = isAccessCodeValid(code)
  return (
    <article className="printers-candidate">
      <div className="printers-candidate-head">
        <div>
          <h3>{candidate.name ?? candidate.model}</h3>
          <p>{candidate.manufacturer} · {candidate.model}{candidate.modelCode ? ` (${candidate.modelCode})` : ''}</p>
        </div>
        <Badge tone={candidate.source === 'ssdp' ? 'info' : 'neutral'}>
          {candidate.source === 'ssdp' ? <Wifi size={12} /> : <Usb size={12} />} {candidate.source.toUpperCase()}
        </Badge>
      </div>

      <div className="printers-candidate-badges">
        <Badge tone={candidate.alreadyAdded ? 'good' : 'neutral'}>{candidate.alreadyAdded ? 'Уже добавлено' : 'Новое'}</Badge>
        {candidate.requiresAccessCode && <Badge tone="warn"><KeyRound size={12} /> Нужен код доступа</Badge>}
        {!candidate.requiresAccessCode && candidate.source === 'ssdp' && <Badge tone="info">Код известен</Badge>}
      </div>

      <div className="printers-candidate-facts">
        <div><span>IP-адрес</span><strong>{candidate.host ?? 'нет данных'}</strong></div>
        <div><span>Серийный номер</span><strong>{candidate.serial ?? 'нет данных'}</strong></div>
        <div className="printers-field-wide"><span>Профиль</span><strong>{candidate.profileId ? `${profileName ?? 'Неизвестный профиль'} · ${candidate.profileId}` : 'не определён'}</strong></div>
      </div>

      {candidate.notes.length > 0 && (
        <div className="printers-candidate-notes">
          {candidate.notes.map((note, index) => <div className="printers-note" key={`${candidate.candidateId}-note-${index}`}><Info size={12} /><span>{note}</span></div>)}
        </div>
      )}

      {candidate.source === 'usb' ? (
        <div className="printers-usb-limit">
          <Usb size={14} />
          <span>USB найден через Windows PnP, но протокол 3D-принтера не подтверждён. Добавление и подключение через этот экран не выполняются: используйте LAN-подключение, если производитель его поддерживает.</span>
        </div>
      ) : candidate.requiresAccessCode ? (
        <div className="printers-candidate-action">
          <label className="printers-field">
            Код доступа
            <input
              type="password"
              value={code}
              autoComplete="off"
              placeholder="код с экрана принтера"
              disabled={saving || blocked}
              onChange={(event) => onCodeChange(event.target.value)}
            />
          </label>
          <button className="primary-button" onClick={onSaveConnect} disabled={saving || blocked || !codeValid}>
            {saving ? <LoaderCircle size={14} className="spin" /> : <Save size={14} />}
            {saving ? 'Сохраняю и подключаю…' : 'Сохранить и подключить'}
          </button>
          <div className="printers-form-hint">Код — одна строка 4–64 символа. Подключение может занять до 12 секунд.</div>
        </div>
      ) : (
        <div className="printers-candidate-ready">
          <CheckCircle2 size={14} />
          <span>{candidate.alreadyAdded
            ? 'Уже добавлено, код доступа известен. Управляйте подключением в карточке устройства ниже.'
            : 'Код доступа уже известен приложению. Обновите список устройств и подключитесь в карточке ниже.'}</span>
        </div>
      )}
    </article>
  )
}

interface JobRowProps {
  job: PrintJob
  device: PrinterDevice | undefined
  material: MaterialInfo | undefined
  slice: SliceRecord | undefined
  projectMaterialId: string
  actionBusy: string | null
  onUpload: () => void
  onPrepareStart: () => void
  onPause: () => void
  onResume: () => void
  onStop: () => void
  onDelete: () => void
  onDispatch: () => void
}

function JobRow(props: JobRowProps): JSX.Element {
  const { job, device, material, slice, projectMaterialId, actionBusy, onUpload, onPrepareStart, onPause, onResume, onStop, onDelete, onDispatch } = props
  const online = device?.connection === 'online'
  const paused = device?.telemetry?.gcodeState?.toUpperCase() === 'PAUSE' || job.telemetryState?.toUpperCase() === 'PAUSE'
  const statusMeta = JOB_STATUS_META[job.status]
  const sharedUploadBusy = useJobUploading(job.id)
  const uploadBusy = sharedUploadBusy || actionBusy === `upload:${job.id}`
  const prepareBusy = actionBusy === `prepare:${job.id}`
  const pauseBusy = actionBusy === `pause:${job.id}`
  const resumeBusy = actionBusy === `resume:${job.id}`

  let bindingBlocker: string | null = null
  if (!device) {
    bindingBlocker = 'Устройство задания не найдено в списке принтеров.'
  } else if (!device.profileId || device.profileId !== job.profileId) {
    bindingBlocker = 'Профиль устройства не совпадает с профилем G-code.'
  } else if (!device.host) {
    bindingBlocker = 'У устройства не задан IP-адрес для LAN-подключения.'
  } else if (device.connection !== 'online') {
    bindingBlocker = `Принтер «${device.name}» не в сети. Подключите его, чтобы отправлять файл и управлять печатью.`
  }

  const validation = slice?.validation
  let startBlocker: string | null = bindingBlocker
  if (!startBlocker && !slice) startBlocker = 'Слайс задания не найден.'
  if (!startBlocker && validation?.status !== 'valid') {
    startBlocker = validation
      ? `Проверка G-code не пройдена (${validation.status}). Запуск запрещён.`
      : 'G-code не проверен. Запуск запрещён.'
  }
  if (!startBlocker && job.materialId !== projectMaterialId) {
    startBlocker = 'Материал проекта изменился после слайсинга. Переслайсьте модель, чтобы не печатать с чужими параметрами.'
  }

  const statusExplanation = jobExplanation(job, paused)
  const actionHint = job.status === 'prepared' || job.status === 'attention' || job.status === 'failed'
    ? bindingBlocker
    : job.status === 'uploaded'
      ? startBlocker
      : job.status === 'printing'
        ? bindingBlocker
        : null
  const uploadHint = bindingBlocker
  const lock = actionBusy !== null || uploadBusy

  const uploadButton = (retry: boolean, hint: string | null) => (
    <button
      className={retry ? 'secondary-button' : 'primary-button'}
      onClick={onUpload}
      disabled={lock || hint !== null}
      title={hint ?? undefined}
    >
      {uploadBusy ? <LoaderCircle size={14} className="spin" /> : <Upload size={14} />}
      {uploadBusy ? 'Загружаю…' : retry ? 'Повторить загрузку' : 'Загрузить G-code'}
    </button>
  )

  return (
    <article className={`printers-job printers-job-${job.status}`}>
      <div className="printers-job-main">
        <span className="printers-job-name"><FileCode2 size={15} /><strong title={job.plateLabel ?? job.modelName}>{job.plateLabel ?? job.modelName}</strong></span>
        <div className="printers-job-sub">
          <span><Printer size={12} /> {job.deviceName}</span>
          <span><Layers3 size={12} /> {material ? `${material.name} (${material.type})` : `материал ${job.materialId}`}</span>
          {job.remoteName && <span className="printers-mono"><FileCode2 size={12} /> {job.remoteName}</span>}
        </div>
      </div>

      <div className="printers-job-facts">
        <span className="printers-job-fact"><span>Размер</span><strong>{formatBytes(job.gcodeSizeBytes)}</strong></span>
        <span className="printers-job-fact"><span>Создано</span><strong>{formatDate(job.createdAt)}</strong></span>
        <span className="printers-job-fact"><span>Обновлено</span><strong>{formatDate(job.updatedAt)}</strong></span>
      </div>

      <div className="printers-job-status">
        <Badge tone={statusMeta.tone}><span className="printers-status-dot" />{statusMeta.label}</Badge>
        <small>{job.completedAt ? `Завершено ${formatDate(job.completedAt)}` : job.startedAt ? `Начато ${formatDate(job.startedAt)}` : job.uploadedAt ? `Загружено ${formatDate(job.uploadedAt)}` : 'Ещё не отправлялось'}</small>
      </div>

      <div className="printers-job-actions">
        {job.status === 'prepared' && uploadButton(false, uploadHint)}
        {job.status === 'uploaded' && (
          <button className="primary-button" onClick={onPrepareStart} disabled={lock || startBlocker !== null} title={startBlocker ?? undefined}>
            {prepareBusy ? <LoaderCircle size={14} className="spin" /> : <Play size={14} />}
            {prepareBusy ? 'Готовлю подтверждение…' : 'Запустить печать'}
          </button>
        )}
        {job.status === 'printing' && (
          <>
            <button className="secondary-button" onClick={paused ? onResume : onPause} disabled={lock || !online} title={bindingBlocker ?? undefined}>
              {pauseBusy || resumeBusy ? <LoaderCircle size={14} className="spin" /> : paused ? <Play size={14} /> : <Pause size={14} />}
              {paused ? 'Продолжить' : 'Пауза'}
            </button>
            <button className="printers-stop-button" onClick={onStop} disabled={lock || !online} title={bindingBlocker ?? undefined}>
              <Square size={13} /> Остановить
            </button>
          </>
        )}
        {(job.status === 'attention' || job.status === 'failed') && uploadButton(true, uploadHint)}
        <button className="printers-job-dispatch" onClick={onDispatch} disabled={lock} title="Создать такое же задание для других принтеров с тем же профилем">
          <CopyPlus size={13} /> На несколько
        </button>
        <button
          className="printers-job-delete"
          onClick={onDelete}
          disabled={lock || job.status === 'starting' || job.status === 'printing'}
          title={job.status === 'starting' || job.status === 'printing' ? 'Нельзя удалить активную печать' : 'Удалить задание из списка'}
          aria-label="Удалить задание"
        >
          {actionBusy === `delete:${job.id}` ? <LoaderCircle size={14} className="spin" /> : <Trash2 size={14} />}
        </button>
      </div>

      <div className="printers-job-notices">
        {statusExplanation && <div className="printers-job-note"><Info size={13} /><span>{statusExplanation}</span></div>}
        {actionHint && actionHint !== statusExplanation && (
          <div className="printers-job-note printers-job-note-warn"><AlertTriangle size={13} /><span>{actionHint}</span></div>
        )}
        {job.error && (
          <div className={`printers-job-note${job.status === 'cancelled' ? '' : ' printers-job-note-error'}`}>
            {job.status === 'cancelled' ? <Info size={13} /> : <AlertCircle size={13} />}
            <span>{job.error}</span>
          </div>
        )}
        {job.status === 'uploaded' && !startBlocker && (
          <div className="printers-job-note"><ShieldCheck size={13} /><span>Проверка G-code: {validation?.status === 'valid' ? 'без ошибок' : 'не пройдена'}. Запуск всё равно требует подтверждения ниже.</span></div>
        )}
      </div>
    </article>
  )
}

interface StartPrintModalProps {
  preview: JobStartPreview
  project: ProjectState
  material: MaterialInfo | undefined
  saving: boolean
  onClose: () => void
  onConfirm: (text: string) => void
}

function StartPrintModal(props: StartPrintModalProps): JSX.Element {
  const { preview, project, material, saving, onClose, onConfirm } = props
  const [timeNow] = useState(() => Date.now())
  const canConfirm = !saving
  const slice = project.slices.find((item) => item.id === preview.job.sliceId)
  const validation = slice?.validation
  const validationLabel = validation
    ? validation.status === 'valid' ? 'Ошибок и предупреждений нет'
      : validation.status === 'warning' ? 'Есть предупреждения'
        : 'Есть ошибки'
    : 'Проверка не найдена'
  const expired = Date.parse(preview.expiresAt) <= timeNow

  useEscapeClose(() => {
    if (!saving) onClose()
  }, !saving)

  return (
    <ModalShell variant="start" label="Подтверждение физического запуска печати" closeDisabled={saving} onClose={onClose}>
      <div className="printers-modal-head">
        <div>
          <span className="eyebrow">Физический запуск</span>
          <h2>Подтвердить запуск печати?</h2>
          <p className="modal-sub">Принтер получит команду начать печать. Проверьте устройство, файл, материал и контрольную сумму.</p>
        </div>
        <button className="icon-button" onClick={onClose} disabled={saving} title="Закрыть"><X size={17} /></button>
      </div>

      <div className="printers-warning">
        <ShieldAlert size={19} />
        <div>
          <strong>Это команда физического запуска</strong>
          <p>Убедитесь, что стол свободен и на нём нет посторонних предметов. Запуск считается начатым только при статусе printing от принтера.</p>
        </div>
      </div>

      <div className="printers-facts">
        <div className="printers-fact">
          <span>Устройство</span>
          <strong>{preview.device.name}</strong>
          <small>{preview.device.model} · IP {preview.device.host ?? '—'} · SN {preview.device.serial ?? '—'}</small>
        </div>
        <div className="printers-fact">
          <span>Файл</span>
          <strong>{preview.job.remoteName ?? preview.job.gcodePath}</strong>
          <small>{formatBytes(preview.job.gcodeSizeBytes)}</small>
        </div>
        <div className="printers-fact">
          <span>Материал</span>
          <strong>{material ? `${material.name} (${material.type})` : preview.job.materialId}</strong>
          <small>{material?.colorName ?? slice?.materialColor ?? material?.color ?? 'цвет: нет данных'}</small>
        </div>
        <div className="printers-fact">
          <span>Проверка G-code</span>
          <strong className={validation?.status === 'valid' ? 'printers-good-text' : 'printers-warn-text'}>{validationLabel}</strong>
          <small>{validation ? `Проверено ${formatDate(validation.checkedAt)}` : 'Данные проверки отсутствуют'}</small>
        </div>
        <div className="printers-fact printers-field-wide">
          <span>SHA-256</span>
          <code className="printers-hash">{preview.job.gcodeSha256}</code>
        </div>
        <div className="printers-fact printers-field-wide">
          <span>Подтверждение действительно до</span>
          <strong className={expired ? 'printers-bad-text' : ''}>{formatDate(preview.expiresAt)}{expired ? ' — срок истёк, запросите запуск заново' : ''}</strong>
        </div>
      </div>

      <div className="printers-safety">
        <h3>Сводка безопасности</h3>
        <ul className="printers-safety-list">
          {preview.safetySummary.map((line, index) => <li key={`safety-${index}`}><ShieldCheck size={13} /><span>{line}</span></li>)}
        </ul>
      </div>

      <form className="printers-confirm-form" onSubmit={(event) => { event.preventDefault(); if (canConfirm) onConfirm('') }}>
        <div className="printers-modal-actions">
          <button type="button" className="secondary-button" onClick={onClose} disabled={saving}>Отмена</button>
          <button type="submit" className="danger-button" disabled={!canConfirm}>
            {saving ? <LoaderCircle size={15} className="spin" /> : <Play size={15} />}
            {saving ? 'Отправляю…' : 'Подтвердить запуск'}
          </button>
        </div>
      </form>
    </ModalShell>
  )
}

interface StopPrintModalProps {
  job: PrintJob
  saving: boolean
  onClose: () => void
  onConfirm: (text: string) => void
}

function StopPrintModal(props: StopPrintModalProps): JSX.Element {
  const { job, saving, onClose, onConfirm } = props
  const [text, setText] = useState('')
  const canConfirm = text.trim() === 'ОСТАНОВИТЬ' && !saving

  useEscapeClose(() => {
    if (!saving) onClose()
  }, !saving)

  return (
    <ModalShell variant="stop" label="Остановка печати" closeDisabled={saving} onClose={onClose}>
      <div className="printers-modal-head">
        <div>
          <span className="eyebrow">Остановка</span>
          <h2>Остановить печать?</h2>
          <p className="modal-sub">{job.modelName} · {job.deviceName}{job.remoteName ? ` · ${job.remoteName}` : ''}</p>
        </div>
        <button className="icon-button" onClick={onClose} disabled={saving} title="Закрыть"><X size={17} /></button>
      </div>

      <div className="printers-warning">
        <AlertTriangle size={19} />
        <div>
          <strong>Печать будет прервана</strong>
          <p>Команда отправляется принтеру. Приложение не считает печать остановленной, пока принтер не сообщит новое состояние; проверьте принтер после отправки.</p>
        </div>
      </div>

      <div className="printers-stop-details">
        <span>Задание</span>
        <strong>{job.modelName}</strong>
        <span>Файл</span>
        <strong className="printers-mono">{job.remoteName ?? job.gcodePath}</strong>
      </div>

      <form className="printers-confirm-form" onSubmit={(event) => { event.preventDefault(); if (canConfirm) onConfirm(text.trim()) }}>
        <label className="printers-confirm-label" htmlFor="printers-stop-confirm">
          Введите слово <span className="printers-confirm-word">ОСТАНОВИТЬ</span> заглавными буквами
        </label>
        <input
          id="printers-stop-confirm"
          className="printers-confirm-input"
          value={text}
          autoFocus
          autoComplete="off"
          spellCheck={false}
          placeholder="ОСТАНОВИТЬ"
          onChange={(event) => setText(event.target.value)}
        />
        <div className="printers-modal-actions">
          <button type="button" className="secondary-button" onClick={onClose} disabled={saving}>Отмена</button>
          <button type="submit" className="danger-button" disabled={!canConfirm}>
            {saving ? <LoaderCircle size={15} className="spin" /> : <Square size={15} />}
            {saving ? 'Отправляю…' : 'Остановить печать'}
          </button>
        </div>
      </form>
    </ModalShell>
  )
}

interface ManualDeviceModalProps {
  draft: ManualDraft
  printers: BootstrapData['printers']
  error: string | null
  saving: boolean
  pageBusy: boolean
  onChange: (patch: Partial<ManualDraft>) => void
  onClose: () => void
  onSubmit: () => void
}

function ManualDeviceModal(props: ManualDeviceModalProps): JSX.Element {
  const { draft, printers, error, saving, pageBusy, onChange, onClose, onSubmit } = props
  const selectedProfile = printers.find((printer) => printer.id === draft.profileId)
  const locked = saving || pageBusy
  const submitDisabled = locked || !draft.profileId || !draft.name.trim() || !draft.host.trim() || !draft.serial.trim()

  useEscapeClose(() => {
    if (!saving) onClose()
  }, !saving)

  return (
    <ModalShell variant="manual" label="Добавить принтер вручную" closeDisabled={saving} onClose={onClose}>
      <div className="printers-modal-head">
        <div>
          <span className="eyebrow">Ручное добавление</span>
          <h2>Добавить принтер вручную</h2>
          <p className="modal-sub">Подходит для Bambu Lab, если SSDP не нашёл устройство. Нужны профиль, IPv4-адрес и серийный номер.</p>
        </div>
        <button className="icon-button" onClick={onClose} disabled={saving} title="Закрыть"><X size={17} /></button>
      </div>

      {selectedProfile?.vendor === 'Bambu Lab' && <BambuLanGuide compact />}

      <form className="printers-form" onSubmit={(event) => { event.preventDefault(); onSubmit() }}>
        <div className="printers-form-grid">
          <label className="printers-field printers-field-wide">Имя принтера
            <input
              value={draft.name}
              autoFocus
              maxLength={80}
              placeholder="Например, P1S в мастерской"
              disabled={locked}
              onChange={(event) => onChange({ name: event.target.value })}
            />
          </label>
          <label className="printers-field printers-field-wide">Профиль принтера
            <select value={draft.profileId} disabled={locked || printers.length === 0} onChange={(event) => onChange({ profileId: event.target.value })}>
              {printers.length === 0 && <option value="">Нет доступных профилей</option>}
              {printers.map((printer) => <option key={printer.id} value={printer.id}>{printer.name} — {printer.vendor}</option>)}
            </select>
          </label>
          <label className="printers-field">IPv4-адрес
            <input value={draft.host} inputMode="decimal" placeholder="192.168.1.42" disabled={locked} onChange={(event) => onChange({ host: event.target.value })} />
          </label>
          <label className="printers-field">Серийный номер
            <input value={draft.serial} maxLength={128} placeholder="01S00A123456789" disabled={locked} onChange={(event) => onChange({ serial: event.target.value })} />
          </label>
          <div className="bambu-lan-modal-hint printers-field-wide">
            <Wifi size={14} />
            <span><strong>Для Bambu Lab:</strong> на экране принтера включите «Только локальная сеть» и «Режим разработчика». Инструкция — в блоке выше.</span>
          </div>
          <label className="printers-field printers-field-wide">Код доступа Bambu
            <input type="password" value={draft.accessCode} autoComplete="off" placeholder="можно оставить пустым" disabled={locked} onChange={(event) => onChange({ accessCode: event.target.value })} />
          </label>
          <div className="printers-form-hint printers-field-wide">
            Код доступа — одна строка 4–64 символа. Без кода устройство сохранится, но подключиться к нему будет нельзя до сохранения кода.
          </div>
        </div>

        {selectedProfile && !selectedProfile.profileReady && (
          <div className="printers-form-note">
            <AlertTriangle size={14} />
            <span>{selectedProfile.profileNote ?? 'Профиль слайсинга для этого принтера недоступен.'}</span>
          </div>
        )}

        {error && <div className="printers-form-error"><AlertCircle size={14} /><span>{error}</span></div>}

        <div className="printers-modal-actions">
          <button type="button" className="secondary-button" onClick={onClose} disabled={saving}>Отмена</button>
          <button type="submit" className="primary-button" disabled={submitDisabled}>
            {saving ? <LoaderCircle size={15} className="spin" /> : <Plus size={15} />}
            {saving ? 'Добавляю…' : 'Добавить принтер'}
          </button>
        </div>
      </form>
    </ModalShell>
  )
}

function ModalShell({ variant, label, closeDisabled, onClose, children }: {
  variant: 'start' | 'stop' | 'manual'
  label: string
  closeDisabled: boolean
  onClose: () => void
  children: ReactNode
}): JSX.Element {
  return (
    <div className="modal-backdrop" onClick={() => { if (!closeDisabled) onClose() }}>
      <div
        className={`modal printers-modal printers-modal-${variant}`}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        onClick={(event) => event.stopPropagation()}
      >
        {children}
      </div>
    </div>
  )
}

function ConnectionBadge({ state }: { state: DeviceConnectionState }): JSX.Element {
  const meta = CONNECTION_META[state]
  const icon = state === 'online' ? <Wifi size={12} />
    : state === 'offline' ? <WifiOff size={12} />
      : state === 'auth_required' ? <KeyRound size={12} />
        : state === 'connecting' ? <LoaderCircle size={12} className="spin" />
          : <AlertCircle size={12} />
  return <Badge tone={meta.tone}>{icon} {meta.label}</Badge>
}

function Badge({ tone, children, title }: { tone: BadgeTone; children: ReactNode; title?: string }): JSX.Element {
  return <span className={`printers-badge printers-badge-${tone}`} title={title}>{children}</span>
}

function useEscapeClose(onClose: () => void, enabled: boolean): void {
  useEffect(() => {
    const handler = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && enabled) onClose()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [enabled, onClose])
}

function getConnectBlocker(device: PrinterDevice): string | null {
  if (device.connection === 'online' || device.connection === 'connecting') return null
  if (device.connection === 'unsupported') return 'Устройство не поддерживается приложением: сетевой протокол не подтверждён.'
  if (!device.profileId) return 'Для этого устройства нет поддерживаемого профиля — подключение недоступно.'
  if (device.source === 'profile' && !device.host && !device.serial) return 'Это профиль печати, а не физическое устройство. Найдите принтер в LAN или добавьте его вручную.'
  if (!device.host) return 'Не задан IP-адрес — подключение по LAN невозможно. Добавьте устройство вручную или повторите поиск.'
  if (!device.serial) return 'Не задан серийный номер — он нужен для LAN-подключения Bambu.'
  if (!device.hasAccessCode) return 'Не сохранён код доступа. Откройте «Изменить» и сохраните код с экрана принтера.'
  return null
}

function jobExplanation(job: PrintJob, paused: boolean): string | null {
  switch (job.status) {
    case 'prepared':
      return 'G-code подготовлен, но на принтер не отправлен. Загрузка файла не начинает печать.'
    case 'uploaded':
      return 'Файл уже на принтере. Запуск печати требует отдельного подтверждения кнопкой.'
    case 'starting':
      return 'Команда запуска отправлена, но принтер ещё не подтвердил печать. Не считайте печать начатой до статуса printing.'
    case 'printing':
      return paused
        ? 'Печать на паузе по данным принтера. Продолжение и остановка доступны только при LAN-подключении.'
        : 'Печать идёт по данным принтера. Пауза и остановка выполняются только при подтверждённом подключении.'
    case 'completed':
      return job.completedAt ? `Печать завершена ${formatDate(job.completedAt)}.` : 'Печать завершена.'
    case 'failed':
      return 'Задание завершилось ошибкой. Допустима только повторная загрузка G-code; это не запускает печать.'
    case 'cancelled':
      return 'Задание отменено. Повторная загрузка из этого статуса недоступна — подготовьте новое задание.'
    case 'attention':
      return 'Принтер не подтвердил запуск. Печать не считается начатой. Можно повторно загрузить G-code, проверив принтер вручную.'
    default:
      return null
  }
}

function isPrintingDevice(device: PrinterDevice): boolean {
  if (device.connection !== 'online' || device.telemetry?.freshness !== 'live') return false
  const state = device.telemetry.gcodeState?.toUpperCase()
  return state === 'RUNNING' || state === 'PREPARE' || state === 'PAUSE'
}

function formatTemperature(current: number | null, target: number | null): string {
  if (current == null && target == null) return 'нет данных'
  return `${current == null ? '—' : formatNumber(current, 0)} / ${target == null ? '—' : formatNumber(target, 0)} °C`
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—'
  if (bytes >= 1024 * 1024) return `${formatNumber(bytes / (1024 * 1024), 1)} МБ`
  if (bytes >= 1024) return `${formatNumber(bytes / 1024, 1)} КБ`
  return `${formatNumber(bytes, 0)} Б`
}

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value))
}

function filamentColor(color: string | null): string | null {
  if (!color) return null
  const value = color.trim()
  return /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value) ? value : null
}

function isIpv4(value: string): boolean {
  const parts = value.split('.')
  if (parts.length !== 4) return false
  return parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255)
}

function isSerialValid(value: string): boolean {
  return /^[A-Za-z0-9._-]{1,128}$/.test(value)
}

function isAccessCodeValid(value: string): boolean {
  const trimmed = value.trim()
  return trimmed.length >= 4 && trimmed.length <= 64 && !/[\r\n]/.test(trimmed)
}

function scanTone(status: string): BadgeTone {
  if (status === 'discovery_available') return 'good'
  if (status === 'discovery_timeout' || status === 'discovery_in_progress') return 'warn'
  if (status === 'discovery_error') return 'bad'
  return 'info'
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
