import { useEffect, useMemo, useState } from 'react'
import {
  ArrowLeft, ArrowRight, BadgeCheck, BookOpen, Camera, Check, CheckCircle2, Clock3, ExternalLink, FileText,
  History, Info, LoaderCircle, ShieldAlert, Video, Wrench, X
} from 'lucide-react'
import type {
  BootstrapData,
  KnowledgeSource,
  MaintenanceDashboard,
  MaintenanceProcedure,
  MaintenanceTaskStatus
} from '../../../shared/types'
import type { VisionReport } from '../../../shared/types'

type ProcedureSummary = {
  id: string
  title: string
  printerModels: string[]
  category: string
  summary: string
  source: KnowledgeSource
}

type ProcedureInvite = {
  deviceId: string
  procedureId: string
  title: string
  sourceUrl: string
}

const STATUS_LABEL: Record<MaintenanceTaskStatus['status'], string> = {
  overdue: 'Просрочено',
  due_soon: 'Скоро',
  scheduled: 'Запланировано',
  not_done: 'Не выполнялось',
  condition: 'По состоянию'
}

const STATUS_CLASS: Record<MaintenanceTaskStatus['status'], string> = {
  overdue: 'bad',
  due_soon: 'warn',
  scheduled: 'ok',
  not_done: 'muted',
  condition: 'muted'
}

export function MaintenanceDialog({
  open,
  data,
  initial,
  initialDeviceId,
  onClose,
  onBootstrap,
  notify
}: {
  open: boolean
  data: BootstrapData
  initial: ProcedureInvite | null
  initialDeviceId?: string | null
  onClose: () => void
  onBootstrap: (data: BootstrapData) => void
  notify: (tone: 'success' | 'error' | 'info', text: string) => void
}) {
  const [dashboard, setDashboard] = useState<MaintenanceDashboard | null>(initialDeviceId ? null : data.maintenance)
  const [mode, setMode] = useState<'overview' | 'procedure'>('overview')
  const [procedure, setProcedure] = useState<MaintenanceProcedure | null>(null)
  const [procedures, setProcedures] = useState<ProcedureSummary[]>([])
  const [loading, setLoading] = useState(false)
  const [stepIndex, setStepIndex] = useState(0)
  const [completed, setCompleted] = useState<Set<string>>(new Set())
  const [safetyAcknowledged, setSafetyAcknowledged] = useState(false)
  const [showFinish, setShowFinish] = useState(false)
  const [note, setNote] = useState('')
  const [parts, setParts] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [saving, setSaving] = useState(false)
  const [photoIds, setPhotoIds] = useState<string[]>([])
  const [photoPreviews, setPhotoPreviews] = useState<string[]>([])
  const [photoReport, setPhotoReport] = useState<VisionReport | null>(null)
  const [checkingPhoto, setCheckingPhoto] = useState(false)

  const matchingTask = procedure ? dashboard?.tasks.find((task) => task.task.procedureId === procedure.id) : null

  useEffect(() => {
    if (!open) return
    let canceled = false
    const target = initialDeviceId ?? null
    if (!target) {
      setDashboard(data.maintenance)
      return
    }
    if (data.maintenance?.deviceId === target) {
      setDashboard(data.maintenance)
      return
    }
    setDashboard(null)
    void window.api.getMaintenanceDashboard(target).then((result) => {
      if (!canceled && result.ok && result.data) setDashboard(result.data)
    })
    return () => { canceled = true }
  }, [open, initialDeviceId, data.maintenance?.deviceId, data.maintenance?.lastCalculatedAt])

  useEffect(() => {
    if (!open) return
    setStepIndex(0)
    setCompleted(new Set())
    setSafetyAcknowledged(false)
    setShowFinish(false)
    setNote('')
    setParts('')
    setConfirm(false)
    setPhotoIds([])
    setPhotoPreviews([])
    setPhotoReport(null)
    if (initial) {
      setMode('procedure')
      void loadProcedure(initial.procedureId)
    } else {
      setMode('overview')
      setProcedure(null)
    }
  }, [open, initial?.procedureId, initialDeviceId])

  async function loadProcedures(): Promise<void> {
    const targetProfile = dashboard?.printerProfileId ?? data.project.printerId
    setLoading(true)
    const result = await window.api.listMaintenanceProcedures(targetProfile)
    setLoading(false)
    if (result.ok && result.data) setProcedures(result.data)
  }

  useEffect(() => {
    if (!open || mode !== 'overview' || !dashboard) return
    void loadProcedures()
  }, [open, mode, dashboard?.deviceId, dashboard?.printerProfileId])

  async function loadProcedure(procedureId: string): Promise<void> {
    setLoading(true)
    const result = await window.api.getMaintenanceProcedure(procedureId)
    setLoading(false)
    if (!result.ok || !result.data) {
      notify('error', result.error ?? 'Не удалось открыть процедуру.')
      setMode('overview')
      return
    }
    setProcedure(result.data)
    setMode('procedure')
    setStepIndex(0)
  }

  async function quickMarkDone(task: MaintenanceTaskStatus): Promise<void> {
    if (!dashboard || saving) return
    setSaving(true)
    try {
      const requested = await window.api.requestMaintenanceRecord({
        deviceId: dashboard.deviceId,
        taskId: task.task.id,
        note: 'Отмечено пользователем: работа выполнена.',
        parts: [],
        attachmentIds: []
      })
      if (!requested.ok || !requested.data) throw new Error(requested.error ?? 'Не удалось подготовить запись.')
      const confirmed = await window.api.confirmMaintenanceRecord(dashboard.deviceId, requested.data.id)
      if (!confirmed.ok) throw new Error(confirmed.error ?? 'Не удалось подтвердить запись.')
      notify('success', `«${task.task.title}» отмечено выполненным. Отсчёт начат заново.`)
      await refresh()
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  function hoursProgress(task: MaintenanceTaskStatus): { percent: number; remaining: number; total: number } | null {
    if (!dashboard) return null
    const interval = task.task.interval?.hours
    const start = task.hoursAtLastService ?? 0
    const due = task.nextDueHours ?? (interval != null ? start + interval : null)
    if (due == null) return null
    const total = Math.max(0.1, due - start)
    const remaining = Math.max(0, due - dashboard.hours)
    const percent = Math.max(0, Math.min(100, ((dashboard.hours - start) / total) * 100))
    return { percent, remaining, total }
  }

  async function refresh(): Promise<void> {
    try {
      const target = dashboard?.deviceId ?? initialDeviceId ?? null
      if (target) {
        const local = await window.api.getMaintenanceDashboard(target)
        if (local.ok && local.data) setDashboard(local.data)
      }
      onBootstrap(await window.api.refreshBootstrap())
    } catch { /* next bootstrap */ }
  }

  function completeStep(): void {
    if (!procedure) return
    setCompleted((current) => new Set(current).add(procedure.steps[stepIndex].id))
  }

  const allCompleted = Boolean(procedure && procedure.steps.length > 0 && procedure.steps.every((step) => completed.has(step.id)))

  async function attachPhoto(): Promise<void> {
    const picked = await window.api.pickPhotos()
    if (!picked.ok || !picked.data?.length) {
      if (!picked.ok) notify('error', picked.error ?? 'Не удалось добавить фото.')
      return
    }
    const added = picked.data
    const ids = added.map((photo) => photo.id)
    setPhotoIds((current) => [...current, ...ids])
    for (const photo of added) {
      const preview = await window.api.getAttachmentPreview(photo.id)
      if (preview.ok && preview.data?.dataUrl) setPhotoPreviews((current) => [...current, preview.data!.dataUrl])
    }
    await checkPhoto(ids)
  }

  async function checkPhoto(ids: string[]): Promise<void> {
    if (!procedure || !dashboard) return
    setCheckingPhoto(true)
    const result = await window.api.checkProcedurePhoto(dashboard.deviceId, procedure.id, stepIndex, ids)
    setCheckingPhoto(false)
    if (!result.ok || !result.data) {
      notify('error', result.error ?? 'Vision не смог проверить фото шага.')
      return
    }
    setPhotoReport(result.data.report)
  }

  async function submitMaintenance(): Promise<void> {
    if (!procedure || !dashboard) return
    if (!safetyAcknowledged) {
      notify('error', 'Подтвердите ознакомление с мерами безопасности.')
      return
    }
    if (!matchingTask) {
      notify('error', 'Для этой процедуры нет регламентной задачи. Выберите задачу в общем списке обслуживания.')
      return
    }
    if (!confirm) {
      notify('error', 'Подтвердите, что работа действительно выполнена.')
      return
    }
    setSaving(true)
    try {
      const requested = await window.api.requestMaintenanceRecord({
        deviceId: dashboard.deviceId,
        taskId: matchingTask.task.id,
        note,
        parts: parts.split(',').map((part) => part.trim()).filter(Boolean),
        attachmentIds: photoIds
      })
      if (!requested.ok || !requested.data) throw new Error(requested.error ?? 'Не удалось подготовить запись.')
      const confirmed = await window.api.confirmMaintenanceRecord(dashboard.deviceId, requested.data.id)
      if (!confirmed.ok) throw new Error(confirmed.error ?? 'Не удалось подтвердить запись.')
      notify('success', 'Обслуживание записано в историю с подтверждением.')
      await refresh()
      setShowFinish(false)
      onClose()
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  if (!open) return null

  return (
    <div className="modal-backdrop maintenance-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div className="modal maintenance-modal" role="dialog" aria-modal="true" aria-label="Техническое обслуживание принтера">
        <div className="maintenance-modal-head">
          <div>
            <span className="eyebrow">Техническая история · {dashboard?.deviceName ?? 'принтер'}</span>
            <h2>{mode === 'procedure' && procedure ? procedure.title : 'Обслуживание и регламент'}</h2>
            {dashboard && <p>{dashboard.hours.toFixed(1)} ч · {dashboard.hoursSource === 'manual' ? 'ручная наработка' : dashboard.hoursSource === 'print_log' ? 'оценка по журналу' : 'источник наработки отсутствует'}</p>}
          </div>
          <button className="icon-button" onClick={onClose} aria-label="Закрыть"><X size={19} /></button>
        </div>

        {!dashboard && <div className="maintenance-empty-modal"><ShieldAlert size={24} /><p>Выберите физический принтер в проекте. Для профиля без устройства регламент не определён.</p></div>}

        {dashboard && mode === 'overview' && (
          <div className="maintenance-overview">
            <div className="maintenance-modal-summary">
              <span><b>{dashboard.tasks.filter((task) => task.status === 'overdue').length}</b> просрочено</span>
              <span><b>{dashboard.tasks.filter((task) => task.status === 'due_soon').length}</b> скоро</span>
              <span><b>{dashboard.tasks.filter((task) => task.status === 'not_done').length}</b> не выполнялось</span>
              <span><b>{dashboard.history.length}</b> записей в истории</span>
            </div>
            <section className="maintenance-modal-section">
              <div className="maintenance-section-title"><Wrench size={15} /> Регламентные работы</div>
              {dashboard.tasks.length === 0 && <p className="muted-text">Для этой модели пока нет зарегистрированных задач.</p>}
              {dashboard.tasks.map((task) => {
                const progress = hoursProgress(task)
                return (
                <div className="maintenance-modal-task" key={task.task.id}>
                  <div className={`maintenance-modal-status ${STATUS_CLASS[task.status]}`}>{STATUS_LABEL[task.status]}</div>
                  <div className="maintenance-modal-task-copy">
                    <strong>{task.task.title}</strong>
                    <p>{task.task.description}</p>
                    <small>{task.task.kind === 'manufacturer' ? 'Регламент производителя' : 'Рекомендация 3dprintAI'} · {task.dueNote}</small>
                    {progress ? (
                      <div className="maintenance-progress">
                        <div className={`maintenance-progress-bar ${progress.percent >= 100 ? 'overdue' : ''}`}><span style={{ width: `${progress.percent}%` }} /></div>
                        <small>Осталось {progress.remaining.toFixed(1)} ч из {progress.total.toFixed(0)} ч</small>
                      </div>
                    ) : task.task.interval?.hours ? (
                      <small className="maintenance-progress-empty">Отсчёт начнётся после первой отметки · интервал {task.task.interval.hours} ч</small>
                    ) : null}
                  </div>
                  <div className="maintenance-modal-task-actions">
                    <button className="secondary-button" onClick={() => void window.api.openExternal(task.task.sourceUrl)}><ExternalLink size={13} /> Источник</button>
                    <button className="secondary-button" onClick={() => void quickMarkDone(task)} disabled={saving}><Check size={13} /> Сделал</button>
                    <button className="primary-button" onClick={() => void loadProcedure(task.task.procedureId)}>Пройти</button>
                  </div>
                </div>
                )
              })}
            </section>
            <section className="maintenance-modal-section">
              <div className="maintenance-section-title"><BookOpen size={15} /> Официальные процедуры и калибровки</div>
              {loading ? <LoaderCircle size={18} className="spin" /> : (
                <div className="maintenance-procedure-list">
                  {procedures.map((item) => (
                    <button key={item.id} className="maintenance-procedure-item" onClick={() => void loadProcedure(item.id)}>
                      <span>{item.title}</span>
                      <small>{item.source.publisher}{item.source.official ? ' · официально' : ' · внутренняя рекомендация'}</small>
                    </button>
                  ))}
                </div>
              )}
            </section>
            <section className="maintenance-modal-section">
              <div className="maintenance-section-title"><Camera size={15} /> История диагностик</div>
              {!dashboard.diagnostics || dashboard.diagnostics.length === 0 ? <p className="muted-text">Сохранённых диагностик пока нет. Они появляются после Vision-анализа фото в чате.</p> : (
                <div className="maintenance-diagnostics">
                  {dashboard.diagnostics.slice(0, 8).map((record) => (
                    <div className="maintenance-diagnostic-row" key={record.id}>
                      <span className={`diagnostic-subject ${record.subject}`}>{record.subject === 'equipment' ? 'оборудование' : record.subject === 'text' ? 'текст' : 'изделие'}</span>
                      <div>
                        <strong>{record.summary}</strong>
                        <small>{new Date(record.createdAt).toLocaleString('ru-RU')} · AI-наблюдение, не подтверждено</small>
                        {record.causes.length > 0 && <p>Возможные причины: {record.causes.slice(0, 3).join('; ')}.</p>}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
            <section className="maintenance-modal-section">
              <div className="maintenance-section-title"><History size={15} /> История обслуживания</div>
              {dashboard.history.length === 0 ? <p className="muted-text">Подтверждённых записей пока нет.</p> : (
                <div className="maintenance-history">
                  {dashboard.history.map((record) => (
                    <div className="maintenance-history-row" key={record.id}>
                      <CheckCircle2 size={14} />
                      <span><strong>{record.title}</strong><small>{new Date(record.performedAt).toLocaleString('ru-RU')} · {record.hoursAtService?.toFixed(1) ?? '—'} ч</small></span>
                      <button className="link-button" onClick={() => void window.api.openExternal(record.sourceUrl)}><ExternalLink size={12} /></button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {dashboard && mode === 'procedure' && procedure && (
          <div className="maintenance-procedure">
            <div className="maintenance-procedure-meta">
              <button className="link-button" onClick={() => { setMode('overview'); setProcedure(null); void loadProcedures() }}><ArrowLeft size={13} /> К списку</button>
              <span className={`source-badge ${procedure.source.official ? 'official' : 'internal'}`}>
                {procedure.source.official ? 'Официальный источник' : 'Внутренняя рекомендация'}
              </span>
              <button className="link-button" onClick={() => void window.api.openExternal(procedure.source.url)}>{procedure.source.publisher} <ExternalLink size={12} /></button>
              <span className="maintenance-procedure-date">Проверено: {procedure.source.lastChecked}</span>
            </div>
            <p className="maintenance-revision-note"><Info size={13} /> Процедура заявлена для модели принтера, а не для всех аппаратных ревизий. Сверьте ревизию узла/детали с официальной страницей; если она отличается, не переносите шаги без проверки.</p>
            <div className="maintenance-procedure-safety">
              <ShieldAlert size={17} />
              <div>
                <strong>Безопасность</strong>
                <ul>{procedure.safety.map((item, index) => <li key={index}>{item}</li>)}</ul>
                <label className="maintenance-ack">
                  <input type="checkbox" checked={safetyAcknowledged} onChange={(event) => setSafetyAcknowledged(event.target.checked)} />
                  Я прочитал(а) меры безопасности и понимаю риск процедуры
                </label>
              </div>
            </div>
            <div className="maintenance-tools">
              <span><Wrench size={12} /> {procedure.tools.join(' · ') || 'Инструменты не указаны'}</span>
              {procedure.parts.length > 0 && <span><FileText size={12} /> {procedure.parts.join(' · ')}</span>}
            </div>
            <div className="maintenance-stepper">
              {procedure.steps.map((step, index) => (
                <button
                  key={step.id}
                  className={`maintenance-step-dot ${index === stepIndex ? 'active' : ''} ${completed.has(step.id) ? 'done' : ''}`}
                  onClick={() => { setStepIndex(index); setShowFinish(false); setPhotoReport(null) }}
                  disabled={index > 0 && procedure.safety.length > 0 && !safetyAcknowledged}
                  aria-label={`Шаг ${index + 1}: ${step.title}`}
                >{completed.has(step.id) ? <Check size={12} /> : index + 1}</button>
              ))}
            </div>
            <div className="maintenance-step">
              <div className="maintenance-step-head">
                <span>Шаг {stepIndex + 1} из {procedure.steps.length}</span>
                <h3>{procedure.steps[stepIndex].title}</h3>
              </div>
              <p className="maintenance-step-body">{procedure.steps[stepIndex].body}</p>
              {procedure.steps[stepIndex].images.length > 0 && (
                <div className="maintenance-step-images">
                  {procedure.steps[stepIndex].images.map((image, index) => (
                    <figure key={index}>
                      {image.dataUrl ? <img src={image.dataUrl} alt={image.caption} /> : <div className="maintenance-image-missing">Изображение недоступно</div>}
                      <figcaption>{image.caption}</figcaption>
                    </figure>
                  ))}
                </div>
              )}
              {procedure.steps[stepIndex].images.length === 0 && procedure.steps[stepIndex].videoUrl && (
                <button className="secondary-button maintenance-video" onClick={() => void window.api.openExternal(procedure.steps[stepIndex].videoUrl!)}>
                  <Video size={14} /> Официальное видео шага
                </button>
              )}
              {procedure.steps[stepIndex].check && <div className="maintenance-step-check"><CheckCircle2 size={14} /> Проверка: {procedure.steps[stepIndex].check}</div>}
              <div className="maintenance-step-photo">
                <button className="secondary-button" onClick={() => void attachPhoto()} disabled={checkingPhoto}>
                  {checkingPhoto ? <LoaderCircle size={14} className="spin" /> : <Camera size={14} />} Прикрепить фото шага
                </button>
                <span>AI проверит видимые признаки, но не подтвердит внутренний дефект по фото.</span>
              </div>
              {photoPreviews.length > 0 && <div className="maintenance-photo-previews">{photoPreviews.map((src, index) => <img key={index} src={src} alt="Фото шага" />)}</div>}
              {photoReport && (
                <div className="maintenance-photo-report">
                  <strong>Проверка фото: {photoReport.summary}</strong>
                  {photoReport.visibleCondition && photoReport.visibleCondition.length > 0 && <ul>{photoReport.visibleCondition.map((item, index) => <li key={index}>{item}</li>)}</ul>}
                  {photoReport.findings.slice(0, 3).map((finding) => <p key={finding.id}><b>{finding.title}</b> — {finding.visibleEvidence}</p>)}
                  {photoReport.additionalPhotos && photoReport.additionalPhotos.length > 0 && (
                    <p><b>Нужен дополнительный ракурс:</b> {photoReport.additionalPhotos.join('; ')}</p>
                  )}
                  <small>Это визуальные наблюдения, а не подтверждённый внутренний дефект.</small>
                </div>
              )}
              <div className="maintenance-step-actions">
                <button className="secondary-button" onClick={() => setStepIndex((index) => Math.max(0, index - 1))} disabled={stepIndex === 0}><ArrowLeft size={14} /> Назад</button>
                {!completed.has(procedure.steps[stepIndex].id) ? (
                  <button className="primary-button" onClick={completeStep} disabled={stepIndex === 0 && procedure.safety.length > 0 && !safetyAcknowledged}><Check size={14} /> Подтвердить этап</button>
                ) : stepIndex < procedure.steps.length - 1 ? (
                  <button className="primary-button" onClick={() => setStepIndex((index) => Math.min(procedure.steps.length - 1, index + 1))}>Следующий шаг <ArrowRight size={14} /></button>
                ) : (
                  <button className="primary-button" onClick={() => setShowFinish(true)} disabled={!allCompleted || (procedure.safety.length > 0 && !safetyAcknowledged)}><BadgeCheck size={14} /> Завершить</button>
                )}
              </div>
            </div>
            {showFinish && (
              <div className="maintenance-finish">
                <div className="maintenance-section-title"><BadgeCheck size={15} /> Подтверждение выполненной работы</div>
                <p>Запись появится в истории только после вашего подтверждения. AI не отмечает работу выполненной автоматически.</p>
                <label className="field-label">Что сделано / замечания<textarea value={note} onChange={(event) => setNote(event.target.value)} rows={2} /></label>
                <label className="field-label">Заменённые детали (через запятую)<input value={parts} onChange={(event) => setParts(event.target.value)} placeholder="например, сопло 0.4" /></label>
                {!matchingTask && <p className="maintenance-warning">Для этой процедуры нет регламентной задачи. Выберите регламентную работу в списке обслуживания.</p>}
                <label className="maintenance-ack">
                  <input type="checkbox" checked={confirm} onChange={(event) => setConfirm(event.target.checked)} />
                  Я действительно выполнил(а) работу и подтверждаю запись в техническую историю
                </label>
                <div className="maintenance-finish-actions">
                  <button className="secondary-button" onClick={() => setShowFinish(false)}>Отмена</button>
                  <button className="primary-button" onClick={() => void submitMaintenance()} disabled={saving || !confirm || !matchingTask}>
                    {saving ? <LoaderCircle size={14} className="spin" /> : <BadgeCheck size={14} />} Записать с подтверждением
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {loading && <div className="maintenance-loading"><LoaderCircle size={18} className="spin" /> Загружаю официальную процедуру…</div>}
      </div>
    </div>
  )
}