import { useEffect, useMemo, useState } from 'react'
import { AlertCircle, CheckCircle2, LoaderCircle, Printer, Upload, X } from 'lucide-react'
import type { BootstrapData, JobDispatchResult, PrintJob, PrinterDevice, PrintSettings, SliceRecord } from '../../../shared/types'

interface DispatchJobsModalProps {
  initialJob?: PrintJob | null
  jobs: PrintJob[]
  slices: SliceRecord[]
  devices: PrinterDevice[]
  existingJobs: PrintJob[]
  onClose: () => void
  onBootstrap: (data: BootstrapData) => void
  notify: (tone: 'success' | 'error' | 'info', text: string) => void
}

function settingsKey(settings: PrintSettings): string {
  const ordered: Record<string, unknown> = {}
  for (const key of Object.keys(settings).sort()) {
    const value = (settings as unknown as Record<string, unknown>)[key]
    if (value !== undefined) ordered[key] = value
  }
  return JSON.stringify(ordered)
}

const STATUS_LABEL: Record<string, string> = {
  prepared: 'подготовлено',
  uploaded: 'загружено',
  starting: 'запускается',
  printing: 'печать',
  completed: 'завершено',
  cancelled: 'отменено',
  failed: 'ошибка',
  attention: 'внимание'
}

export function DispatchJobsModal({ initialJob = null, jobs, slices, devices, existingJobs, onClose, onBootstrap, notify }: DispatchJobsModalProps) {
  const [selectedJobId, setSelectedJobId] = useState<string>(() => initialJob?.id ?? jobs[0]?.id ?? '')
  const selectedJob = useMemo(() => jobs.find((job) => job.id === selectedJobId) ?? null, [jobs, selectedJobId])
  const slice = useMemo(() => selectedJob ? slices.find((item) => item.id === selectedJob.sliceId) ?? null : null, [selectedJob, slices])
  const compatible = useMemo(
    () => selectedJob && slice
      ? devices.filter((device) => !device.virtual && device.source !== 'profile' && device.profileId === slice.printerId && device.nozzleDiameter === slice.settings.nozzleDiameter && settingsKey(device.settings) === settingsKey(slice.settings))
      : [],
    [devices, selectedJob, slice]
  )
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<JobDispatchResult | null>(null)
  const busyDeviceIds = useMemo(
    () => new Set(existingJobs.filter((job) => ['prepared', 'uploaded', 'starting', 'printing'].includes(job.status)).map((job) => job.deviceId)),
    [existingJobs]
  )
  const freeDevice = useMemo(
    () => compatible.find((device) => device.connection === 'online' && !busyDeviceIds.has(device.id)) ?? null,
    [compatible, busyDeviceIds]
  )

  useEffect(() => {
    setResult(null)
    setSelected(new Set(compatible
      .filter((device) => !existingJobs.some((item) => item.sliceId === slice?.id && item.deviceId === device.id))
      .map((device) => device.id)))
  }, [selectedJobId, compatible, existingJobs, slice?.id])

  function toggle(deviceId: string): void {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(deviceId)) next.delete(deviceId)
      else next.add(deviceId)
      return next
    })
  }

  async function dispatch(upload: boolean, targetIds: string[] = [...selected]): Promise<void> {
    if (busy || !slice) return
    if (targetIds.length === 0) { notify('error', 'Выберите хотя бы один принтер.'); return }
    setBusy(true)
    try {
      const response = await window.api.dispatchJob(slice.id, targetIds, upload)
      if (!response.ok || !response.data) {
        notify('error', response.error ?? 'Не удалось отправить задание.')
        return
      }
      setResult(response.data)
      onBootstrap(await window.api.refreshBootstrap())
      const uploaded = response.data.uploaded.length
      const created = response.data.created.length
      const errors = response.data.errors.length + response.data.skipped.length
      notify(errors > 0 ? 'info' : 'success', `Создано заданий: ${created}, загружено: ${uploaded}${errors ? `, проблем: ${errors}` : ''}.`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="dispatch-backdrop" role="dialog" aria-modal="true">
      <div className="dispatch-modal dispatch-modal-wide">
        <div className="dispatch-head">
          <div>
            <span className="eyebrow">Задание → принтеры</span>
            <h2>Отправить на несколько принтеров</h2>
            <p>Сначала выберите готовое задание, затем отметьте принтеры с подходящим профилем.</p>
          </div>
          <button className="icon-button" onClick={onClose} disabled={busy} aria-label="Закрыть"><X size={18} /></button>
        </div>

        <label className="dispatch-job-select-label">Какое задание отправить
          <select
            className="dispatch-job-select"
            value={selectedJobId}
            disabled={busy || jobs.length === 0}
            onChange={(event) => setSelectedJobId(event.target.value)}
          >
            {jobs.map((job) => (
              <option key={job.id} value={job.id}>
                {job.modelName} · {job.deviceName} · {STATUS_LABEL[job.status] ?? job.status} · {new Date(job.createdAt).toLocaleString('ru-RU')}
              </option>
            ))}
          </select>
        </label>

        {selectedJob && slice && (
          <div className="dispatch-source">
            <span>G-code: <strong>{selectedJob.modelName}</strong></span>
            <span>Профиль: <strong>{slice.printerId}</strong></span>
            <span>Сопло: <strong>{slice.settings.nozzleDiameter ?? 0.4} мм</strong></span>
            <span>Материал: <strong>{slice.materialId}</strong></span>
            <span>Файл: <strong>{selectedJob.remoteName ?? 'ещё не загружен'}</strong></span>
          </div>
        )}

        {jobs.length === 0 ? (
          <div className="dispatch-empty"><AlertCircle size={22} /><p>В проекте нет заданий. Сначала подготовьте G-code.</p></div>
        ) : !selectedJob || !slice ? (
          <div className="dispatch-empty"><AlertCircle size={22} /><p>Для выбранного задания не найден завершённый слайс.</p></div>
        ) : compatible.length === 0 ? (
          <div className="dispatch-empty"><AlertCircle size={22} /><p>Нет физических принтеров с профилем {slice.printerId}, соплом {slice.settings.nozzleDiameter ?? 0.4} мм и такими же настройками. Для другого принтера нужен отдельный слайс.</p></div>
        ) : (
          <div className="dispatch-devices">
            {compatible.map((device) => {
              const existing = existingJobs.find((item) => item.sliceId === slice.id && item.deviceId === device.id)
              const disabled = Boolean(existing)
              return (
                <label className={`dispatch-device${disabled ? ' disabled' : ''}`} key={device.id}>
                  <input type="checkbox" checked={selected.has(device.id)} disabled={disabled || busy} onChange={() => toggle(device.id)} />
                  <Printer size={16} />
                  <span><strong>{device.name}</strong><small>{device.model} · {device.connection === 'online' ? 'в сети' : device.connection === 'auth_required' ? 'нужен код' : 'не в сети'}</small></span>
                  {existing && <em>{existing.status === 'uploaded' ? 'уже загружено' : existing.status === 'prepared' ? 'задание есть' : STATUS_LABEL[existing.status] ?? existing.status}</em>}
                </label>
              )
            })}
          </div>
        )}

        <div className="dispatch-note">
          <AlertCircle size={14} />
          <div>Один G-code можно отправить только на принтеры с тем же профилем, соплом и настройками печати. Загрузка не запускает печать: на каждом принтере нужно отдельное подтверждение кнопкой. Офлайн-принтерам задание создаётся, но файл не загружается.</div>
        </div>

        {result && (
          <div className="dispatch-result">
            <div><CheckCircle2 size={15} /> Создано: {result.created.length} · загружено: {result.uploaded.length}</div>
            {result.errors.map((error) => <p key={`e-${error.deviceId}`} className="bad"><strong>{error.deviceName}:</strong> {error.message}</p>)}
            {result.skipped.map((skip) => <p key={`s-${skip.deviceId}`}><strong>{skip.deviceName}:</strong> {skip.reason}</p>)}
          </div>
        )}

        <div className="dispatch-actions">
          {freeDevice && (
            <button className="secondary-button" onClick={() => void dispatch(true, [freeDevice.id])} disabled={busy || !slice}>
              <Printer size={15} /> На свободный: {freeDevice.name}
            </button>
          )}
          <button className="secondary-button" onClick={() => void dispatch(false)} disabled={busy || selected.size === 0 || !slice}>Только создать задания</button>
          <button className="primary-button" onClick={() => void dispatch(true)} disabled={busy || selected.size === 0 || !slice}>
            {busy ? <LoaderCircle size={15} className="spin" /> : <Upload size={15} />} Создать и загрузить
          </button>
        </div>
        {!freeDevice && compatible.length > 0 && (
          <div className="dispatch-note"><AlertCircle size={14} /><div>Свободных принтеров с этим профилем сейчас нет. Можно выбрать принтер вручную или подождать, пока освободится.</div></div>
        )}
      </div>
    </div>
  )
}