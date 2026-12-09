import { useMemo, useState } from 'react'
import { BadgeCheck, ChevronRight, Clock3, History, ShieldAlert, Wrench } from 'lucide-react'
import type { BootstrapData, MaintenanceTaskState } from '../../../shared/types'

type ProcedureInvite = {
  deviceId: string
  procedureId: string
  title: string
  sourceUrl: string
}

const STATUS_LABEL: Record<MaintenanceTaskState, string> = {
  overdue: 'Просрочено',
  due_soon: 'Скоро',
  scheduled: 'Запланировано',
  not_done: 'Не выполнялось',
  condition: 'По состоянию'
}

const STATUS_TONE: Record<MaintenanceTaskState, string> = {
  overdue: 'bad',
  due_soon: 'warn',
  scheduled: 'ok',
  not_done: 'muted',
  condition: 'muted'
}

export function MaintenancePanel({
  data,
  onOpenProcedure,
  onOpenAll,
  onBootstrap,
  notify
}: {
  data: BootstrapData
  onOpenProcedure: (invite: ProcedureInvite) => void
  onOpenAll: () => void
  onBootstrap: (data: BootstrapData) => void
  notify: (tone: 'success' | 'error' | 'info', text: string) => void
}) {
  const dashboard = data.maintenance
  const [hoursDraft, setHoursDraft] = useState('')
  const [editingHours, setEditingHours] = useState(false)
  const [busy, setBusy] = useState('')

  const profileName = useMemo(
    () => dashboard?.printerProfileId ? data.printers.find((printer) => printer.id === dashboard.printerProfileId)?.name ?? dashboard.printerProfileId : null,
    [dashboard?.printerProfileId, data.printers]
  )
  const counts = useMemo(() => {
    const result = { overdue: 0, due: 0, condition: 0 }
    for (const task of dashboard?.tasks ?? []) {
      if (task.status === 'overdue') result.overdue++
      if (task.status === 'due_soon' || task.status === 'not_done') result.due++
      if (task.status === 'condition') result.condition++
    }
    return result
  }, [dashboard])

  const nearest = useMemo(() => {
    if (!dashboard) return null
    const candidates = dashboard.tasks
      .filter((task) => task.nextDueHours != null && task.hoursAtLastService != null)
      .sort((left, right) => (left.nextDueHours ?? 0) - (right.nextDueHours ?? 0))
    const task = candidates[0]
    if (!task || task.nextDueHours == null || task.hoursAtLastService == null) return null
    const total = Math.max(0.1, task.nextDueHours - task.hoursAtLastService)
    return {
      title: task.task.title,
      remaining: Math.max(0, task.nextDueHours - dashboard.hours),
      percent: Math.max(0, Math.min(100, ((dashboard.hours - task.hoursAtLastService) / total) * 100))
    }
  }, [dashboard])

  if (!dashboard) {
    return (
      <section className="maintenance-rail">
        <div className="maintenance-rail-head"><span><Wrench size={14} /> Обслуживание</span></div>
        <p className="maintenance-rail-empty">Выберите физический принтер, чтобы видеть его техническую историю и регламент.</p>
      </section>
    )
  }

  async function refresh(): Promise<void> {
    try {
      const fresh = await window.api.refreshBootstrap()
      onBootstrap(fresh)
    } catch {
      // The next bootstrap tick will retry.
    }
  }

  async function saveHours(): Promise<void> {
    const value = Number(hoursDraft.replace(',', '.'))
    if (!Number.isFinite(value) || value < 0) {
      notify('error', 'Введите наработку числом в часах.')
      return
    }
    setBusy('hours')
    const result = await window.api.setMaintenanceHours(dashboard!.deviceId, value)
    setBusy('')
    if (!result.ok) { notify('error', result.error ?? 'Не удалось сохранить наработку.'); return }
    setEditingHours(false)
    notify('success', 'Наработка сохранена как ручное значение.')
    await refresh()
  }

  async function confirmPending(pendingId: string): Promise<void> {
    setBusy(pendingId)
    const result = await window.api.confirmMaintenanceRecord(dashboard!.deviceId, pendingId)
    setBusy('')
    if (!result.ok) { notify('error', result.error ?? 'Не удалось подтвердить запись.'); return }
    notify('success', 'Обслуживание записано в историю.')
    await refresh()
  }

  const topTasks = dashboard.tasks.slice(0, 4)

  return (
    <section className="maintenance-rail">
      <div className="maintenance-rail-head">
        <span><Wrench size={14} /> Обслуживание</span>
        <button onClick={onOpenAll}>Все <ChevronRight size={12} /></button>
      </div>
      <div className="maintenance-rail-device">
        <strong>{dashboard.deviceName}</strong>
        {profileName && <small>{profileName}</small>}
      </div>
      <div className="maintenance-hours">
        <div><Clock3 size={13} /><span>Наработка</span></div>
        <strong>{dashboard.hours.toFixed(1)} ч</strong>
        {editingHours ? (
          <span className="maintenance-hours-edit">
            <input type="number" min="0" step="0.1" value={hoursDraft} onChange={(event) => setHoursDraft(event.target.value)} aria-label="Наработка в часах" />
            <button onClick={() => void saveHours()} disabled={busy === 'hours'}>OK</button>
            <button onClick={() => setEditingHours(false)}>×</button>
          </span>
        ) : (
          <button onClick={() => { setHoursDraft(String(dashboard.hours)); setEditingHours(true) }}>изменить</button>
        )}
      </div>
      <div className="maintenance-source">{dashboard.hoursSource === 'manual' ? 'ручное значение' : dashboard.hoursSource === 'print_log' ? 'оценка по журналу' : 'нет счётчика'}</div>
      {dashboard.hoursNote && <p className="maintenance-hours-note">{dashboard.hoursNote}</p>}
      {nearest && (
        <div className="maintenance-rail-progress">
          <div className="maintenance-rail-progress-head"><span>{nearest.title}</span><b>{nearest.remaining.toFixed(1)} ч</b></div>
          <div className={`maintenance-progress-bar ${nearest.remaining <= 0 ? 'overdue' : ''}`}><span style={{ width: `${nearest.percent}%` }} /></div>
        </div>
      )}
      <div className="maintenance-summary">
        <span className={counts.overdue ? 'bad' : ''}><b>{counts.overdue}</b> просрочено</span>
        <span><b>{counts.due}</b> скоро/не выполнено</span>
        <span><b>{counts.condition}</b> по состоянию</span>
      </div>
      {dashboard.pending.length > 0 && (
        <div className="maintenance-pending">
          <div className="maintenance-pending-title"><ShieldAlert size={13} /> Ожидает подтверждения</div>
          {dashboard.pending.map((pending) => (
            <div className="maintenance-pending-row" key={pending.id}>
              <span>{pending.title}</span>
              <button className="mini-primary" onClick={() => void confirmPending(pending.id)} disabled={busy === pending.id}>Подтвердить</button>
            </div>
          ))}
        </div>
      )}
      <div className="maintenance-tasks">
        {topTasks.map((task) => (
          <button
            key={task.task.id}
            className="maintenance-task"
            onClick={() => onOpenProcedure({ deviceId: dashboard.deviceId, procedureId: task.task.procedureId, title: task.task.title, sourceUrl: task.task.sourceUrl })}
          >
            <span className={`maintenance-status ${STATUS_TONE[task.status]}`}>{STATUS_LABEL[task.status]}</span>
            <span className="maintenance-task-copy">
              <strong>{task.task.title}</strong>
              <small>{task.lastRecord ? `Последнее: ${new Date(task.lastRecord.performedAt).toLocaleDateString('ru-RU')}` : task.task.kind === 'manufacturer' ? 'Регламент производителя' : 'Рекомендация 3dprintAI'}</small>
            </span>
            <ChevronRight size={13} />
          </button>
        ))}
        {topTasks.length === 0 && <p className="maintenance-rail-empty">Для этой модели нет зарегистрированных регламентных задач.</p>}
      </div>
      {dashboard.history.length > 0 && (
        <button className="maintenance-history-link" onClick={onOpenAll}>
          <History size={12} /> История: {dashboard.history.length} записей
        </button>
      )}
      {dashboard.diagnostics.length > 0 && (
        <button className="maintenance-history-link" onClick={onOpenAll}>
          <History size={12} /> Диагностики: {dashboard.diagnostics.length}
        </button>
      )}
      <div className="maintenance-rail-foot">
        <BadgeCheck size={12} /> Запись работы — только после подтверждения
      </div>
    </section>
  )
}