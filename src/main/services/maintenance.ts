import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  DiagnosticRecord,
  MaintenanceDashboard,
  MaintenanceProcedure,
  MaintenanceRecord,
  MaintenanceTaskDefinition,
  MaintenanceTaskState,
  MaintenanceTaskStatus,
  PendingMaintenanceRecord,
  PrinterDevice
} from '../../shared/types'
import type { DeviceManager } from './devices'
import type { KnowledgeRepository } from './knowledge'
import type { ProjectService } from './projects'

interface DeviceMaintenanceStore {
  manualHours: number | null
  manualHoursAt: string | null
  records: MaintenanceRecord[]
  pending: PendingMaintenanceRecord[]
  diagnostics: DiagnosticRecord[]
}

interface MaintenanceStore {
  schemaVersion: 1
  devices: Record<string, DeviceMaintenanceStore>
}

export interface MaintenanceRecordInput {
  note?: string
  parts?: string[]
  attachmentIds?: string[]
  procedureId?: string | null
  sourceUrl?: string
  hoursAtService?: number | null
}

export class MaintenanceService {
  private store: MaintenanceStore | null = null

  constructor(
    private readonly root: string,
    private readonly devices: DeviceManager,
    private readonly projects: ProjectService,
    private readonly knowledge: KnowledgeRepository,
    private readonly onChange?: () => void
  ) {}

  private storePath(): string {
    return join(this.root, 'maintenance.json')
  }

  private async loadStore(): Promise<MaintenanceStore> {
    if (!this.store) {
      try {
        const parsed = JSON.parse(await readFile(this.storePath(), 'utf8')) as MaintenanceStore
        this.store = parsed?.schemaVersion === 1 && parsed.devices ? parsed : { schemaVersion: 1, devices: {} }
      } catch {
        this.store = { schemaVersion: 1, devices: {} }
      }
    }
    return this.store
  }

  private async saveStore(): Promise<void> {
    const store = await this.loadStore()
    await mkdir(this.root, { recursive: true })
    const path = this.storePath()
    const temp = `${path}.${process.pid}.tmp`
    await writeFile(temp, JSON.stringify(store, null, 2), 'utf8')
    await rename(temp, path)
  }

  private deviceStore(store: MaintenanceStore, deviceId: string): DeviceMaintenanceStore {
    const existing = store.devices[deviceId]
    if (existing) {
      if (!Array.isArray(existing.diagnostics)) existing.diagnostics = []
      return existing
    }
    return (store.devices[deviceId] = { manualHours: null, manualHoursAt: null, records: [], pending: [], diagnostics: [] })
  }

  private device(deviceId: string): PrinterDevice {
    return this.devices.get(deviceId)
  }

  private async deviceHours(deviceId: string): Promise<{ hours: number; source: MaintenanceDashboard['hoursSource']; note: string; jobsCount: number }> {
    const store = await this.loadStore()
    const local = this.deviceStore(store, deviceId)
    if (local.manualHours != null && Number.isFinite(local.manualHours) && local.manualHours >= 0) {
      return {
        hours: Number(local.manualHours.toFixed(2)),
        source: 'manual',
        note: `Введено вручную${local.manualHoursAt ? ` ${new Date(local.manualHoursAt).toLocaleDateString('ru-RU')}` : ''}; это не счётчик производителя.`,
        jobsCount: 0
      }
    }
    let jobsCount = 0
    let seconds = 0
    let usedStats = false
    try {
      const summaries = await this.projects.listProjects()
      for (const summary of summaries) {
        const project = await this.projects.readProject(summary.id)
        for (const job of project.jobs) {
          if (job.deviceId !== deviceId) continue
          if (job.status !== 'completed' && job.status !== 'printing') continue
          jobsCount += 1
          const slice = project.slices.find((item) => item.id === job.sliceId)
          if (job.status === 'completed' && slice?.stats?.timeSeconds) {
            seconds += slice.stats.timeSeconds
            usedStats = true
          } else if (job.startedAt) {
            const started = Date.parse(job.startedAt)
            if (Number.isFinite(started)) seconds += Math.max(0, (Date.now() - started) / 1000)
          }
        }
      }
    } catch {
      // The print log is optional; manual hours remain available.
    }
    const hours = Number((seconds / 3600).toFixed(2))
    return {
      hours,
      source: jobsCount > 0 ? 'print_log' : 'none',
      note: jobsCount > 0
        ? `Оценка по журналу печати 3dprintAI${usedStats ? ' (время из статистики слайсинга)' : ''}; не показание счётчика принтера. При необходимости введите наработку вручную.`
        : 'Наработка недоступна: принтер не передаёт счётчик, а в журнале нет завершённых печатей. Введите часы вручную.',
      jobsCount
    }
  }

  async getDashboard(deviceId: string): Promise<MaintenanceDashboard> {
    const device = this.device(deviceId)
    const store = await this.loadStore()
    const local = this.deviceStore(store, deviceId)
    const runtime = await this.deviceHours(deviceId)
    const tasks = device.profileId ? await this.knowledge.getTasks(device.profileId) : []
    const now = Date.now()
    const statuses: MaintenanceTaskStatus[] = tasks.map((task) => this.taskStatus(task, local, runtime.hours, now))
    statuses.sort((left, right) => {
      const rank: Record<MaintenanceTaskState, number> = { overdue: 0, due_soon: 1, not_done: 2, scheduled: 3, condition: 4 }
      return rank[left.status] - rank[right.status] || left.task.title.localeCompare(right.task.title, 'ru')
    })
    return {
      deviceId,
      deviceName: device.name,
      printerProfileId: device.profileId,
      hours: runtime.hours,
      hoursSource: runtime.source,
      hoursNote: runtime.note,
      jobsCount: runtime.jobsCount,
      tasks: statuses,
      history: [...local.records].sort((left, right) => right.performedAt.localeCompare(left.performedAt)),
      diagnostics: [...local.diagnostics].sort((left, right) => right.createdAt.localeCompare(left.createdAt)),
      pending: [...local.pending].sort((left, right) => right.requestedAt.localeCompare(left.requestedAt)),
      lastCalculatedAt: new Date().toISOString()
    }
  }

  private taskStatus(task: MaintenanceTaskDefinition, local: DeviceMaintenanceStore, currentHours: number, now: number): MaintenanceTaskStatus {
    const records = local.records
      .filter((record) => record.taskId === task.id)
      .sort((left, right) => right.performedAt.localeCompare(left.performedAt))
    const lastRecord = records[0] ?? null
    if (!task.interval || task.interval.spools || task.condition) {
      return {
        task,
        status: 'condition',
        lastRecord,
        nextDueAt: null,
        nextDueHours: null,
        dueNote: task.condition || 'По состоянию / по указанию производителя',
        hoursAtLastService: lastRecord?.hoursAtService ?? null
      }
    }
    if (!lastRecord) {
      return {
        task,
        status: 'not_done',
        lastRecord: null,
        nextDueAt: null,
        nextDueHours: null,
        dueNote: 'Выполнение ещё не зафиксировано в 3dprintAI',
        hoursAtLastService: null
      }
    }
    let nextDueAt: string | null = null
    if (task.interval.months || task.interval.days) {
      const due = new Date(lastRecord.performedAt)
      if (task.interval.months) due.setMonth(due.getMonth() + task.interval.months)
      if (task.interval.days) due.setDate(due.getDate() + task.interval.days)
      nextDueAt = due.toISOString()
    }
    let nextDueHours: number | null = null
    if (task.interval.hours) {
      nextDueHours = lastRecord.hoursAtService == null ? null : Number((lastRecord.hoursAtService + task.interval.hours).toFixed(2))
    }
    const dueByDate = nextDueAt ? Date.parse(nextDueAt) : null
    const dateOverdue = dueByDate != null && now > dueByDate
    const dateSoon = dueByDate != null && dueByDate - now <= 14 * 24 * 3600 * 1000
    const hoursOverdue = nextDueHours != null && currentHours >= nextDueHours
    const hoursSoon = nextDueHours != null && currentHours >= nextDueHours - Math.max(5, (task.interval.hours ?? 0) * 0.1)
    let status: MaintenanceTaskState = 'scheduled'
    if (dateOverdue || hoursOverdue) status = 'overdue'
    else if (dateSoon || hoursSoon) status = 'due_soon'
    return {
      task,
      status,
      lastRecord,
      nextDueAt,
      nextDueHours,
      dueNote: task.interval.note || (task.kind === 'manufacturer' ? 'Периодичность из официального регламента' : 'Профилактическая рекомендация 3dprintAI'),
      hoursAtLastService: lastRecord.hoursAtService
    }
  }

  async setManualHours(deviceId: string, hours: number): Promise<MaintenanceDashboard> {
    const device = this.device(deviceId)
    if (!Number.isFinite(hours) || hours < 0 || hours > 100000) throw new Error('Наработка должна быть числом от 0 до 100000 часов.')
    const store = await this.loadStore()
    const local = this.deviceStore(store, deviceId)
    local.manualHours = Number(hours.toFixed(2))
    local.manualHoursAt = new Date().toISOString()
    await this.saveStore()
    this.onChange?.()
    return this.getDashboard(device.id)
  }

  async listProcedures(printerId?: string): Promise<MaintenanceProcedure[]> {
    return this.knowledge.listProcedures(printerId)
  }

  async getProcedure(procedureId: string): Promise<MaintenanceProcedure> {
    const procedure = await this.knowledge.getProcedure(procedureId)
    if (!procedure) throw new Error('Инструкция не найдена в технической базе.')
    return procedure
  }

  async requestRecord(deviceId: string, taskId: string, input: MaintenanceRecordInput = {}): Promise<PendingMaintenanceRecord> {
    const device = this.device(deviceId)
    if (!device.profileId) throw new Error('Для принтера не определён профиль; регламент недоступен.')
    const task = (await this.knowledge.getTasks(device.profileId)).find((item) => item.id === taskId)
    if (!task) throw new Error('Задача обслуживания не найдена для этой модели принтера.')
    const store = await this.loadStore()
    const local = this.deviceStore(store, deviceId)
    if (local.pending.some((item) => item.taskId === taskId)) throw new Error('Для этой задачи уже ожидает подтверждение. Подтвердите или отмените его.')
    const runtime = await this.deviceHours(deviceId)
    const pending: PendingMaintenanceRecord = {
      id: randomUUID(),
      deviceId,
      taskId,
      title: task.title,
      requestedAt: new Date().toISOString(),
      hoursAtService: input.hoursAtService ?? runtime.hours,
      note: String(input.note ?? '').trim().slice(0, 2000),
      parts: Array.isArray(input.parts) ? input.parts.map((part) => String(part).trim()).filter(Boolean).slice(0, 20) : [],
      sourceUrl: String(input.sourceUrl || task.sourceUrl),
      procedureId: input.procedureId ?? task.procedureId ?? null,
      attachmentIds: Array.isArray(input.attachmentIds) ? input.attachmentIds.map(String).slice(0, 8) : []
    }
    local.pending.push(pending)
    await this.saveStore()
    this.onChange?.()
    return pending
  }

  async recordDiagnostic(deviceId: string, input: {
    subject: DiagnosticRecord['subject']
    summary: string
    causes?: string[]
    recommendations?: string[]
    photoIds?: string[]
    sourceUrl?: string | null
  }): Promise<DiagnosticRecord> {
    const device = this.device(deviceId)
    const store = await this.loadStore()
    const local = this.deviceStore(store, deviceId)
    const record: DiagnosticRecord = {
      id: randomUUID(),
      deviceId,
      createdAt: new Date().toISOString(),
      subject: input.subject,
      summary: String(input.summary || '').trim().slice(0, 4000),
      causes: (input.causes ?? []).map(String).map((item) => item.trim()).filter(Boolean).slice(0, 20),
      recommendations: (input.recommendations ?? []).map(String).map((item) => item.trim()).filter(Boolean).slice(0, 20),
      confirmed: false,
      photoIds: (input.photoIds ?? []).map(String).slice(0, 8),
      sourceUrl: input.sourceUrl ? String(input.sourceUrl).slice(0, 500) : null
    }
    if (!record.summary) throw new Error('Диагностика без описания не записывается.')
    local.diagnostics.push(record)
    if (local.diagnostics.length > 100) local.diagnostics = local.diagnostics.slice(-100)
    await this.saveStore()
    this.onChange?.()
    return record
  }

  async confirmRecord(deviceId: string, pendingId: string): Promise<MaintenanceDashboard> {
    const device = this.device(deviceId)
    const store = await this.loadStore()
    const local = this.deviceStore(store, deviceId)
    const index = local.pending.findIndex((item) => item.id === pendingId)
    if (index < 0) throw new Error('Ожидающая запись обслуживания не найдена.')
    const pending = local.pending[index]
    const record: MaintenanceRecord = {
      id: pending.id,
      deviceId,
      taskId: pending.taskId,
      title: pending.title,
      performedAt: new Date().toISOString(),
      hoursAtService: pending.hoursAtService,
      note: pending.note,
      parts: pending.parts,
      sourceUrl: pending.sourceUrl,
      procedureId: pending.procedureId,
      confirmedByUser: true,
      attachmentIds: pending.attachmentIds
    }
    local.pending.splice(index, 1)
    local.records.push(record)
    await this.saveStore()
    this.onChange?.()
    return this.getDashboard(device.id)
  }

  async cancelRecord(deviceId: string, pendingId: string): Promise<MaintenanceDashboard> {
    const device = this.device(deviceId)
    const store = await this.loadStore()
    const local = this.deviceStore(store, deviceId)
    local.pending = local.pending.filter((item) => item.id !== pendingId)
    await this.saveStore()
    this.onChange?.()
    return this.getDashboard(device.id)
  }
}