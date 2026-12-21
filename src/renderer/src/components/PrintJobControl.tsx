import { useEffect, useState } from 'react'
import { AlertCircle, CheckCircle2, FileCode2, LoaderCircle, Play, Printer, RefreshCw, ShieldCheck, Upload, X } from 'lucide-react'
import type { BootstrapData, JobStartPreview, PrintJob, PrinterDevice, SliceRecord } from '../../../shared/types'
import { beginJobUpload, useJobUploading } from '../lib/jobUploads'

interface PrintJobControlProps {
  job: PrintJob | null
  device?: PrinterDevice
  slice?: SliceRecord | null
  onBootstrap: (data: BootstrapData) => void
  notify: (tone: 'success' | 'error' | 'info', text: string) => void
  className?: string
  compact?: boolean
}

/**
 * One-window print flow for the main AI screen:
 * prepared G-code -> upload to the selected physical printer -> explicit confirmation -> launch.
 * It never opens OrcaSlicer and never starts a print without the confirmation button.
 */
export function PrintJobControl({ job, device, slice, onBootstrap, notify, className = 'rail-primary', compact = false }: PrintJobControlProps) {
  const [busy, setBusy] = useState<'prepare' | null>(null)
  const [preview, setPreview] = useState<JobStartPreview | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [resliceNeeded, setResliceNeeded] = useState<{ message: string; resume: 'upload' | 'start' } | null>(null)
  const [reslicing, setReslicing] = useState(false)
  const uploading = useJobUploading(job?.id)

  useEffect(() => {
    if (!uploading) void refresh()
  }, [uploading])

  useEffect(() => {
    setResliceNeeded(null)
  }, [job?.id])

  if (!job) {
    return <button className={className} disabled title="После подготовки G-code задание создаётся автоматически"><FileCode2 size={16} /> Нет задания на печать</button>
  }

  const online = device?.connection === 'online'
  const telemetryState = device?.telemetry?.gcodeState?.toUpperCase() ?? null
  const remotelyFinished = (job.status === 'starting' || job.status === 'printing') && (telemetryState === 'FINISH' || telemetryState === 'IDLE')
  const validationOk = slice?.validation?.status === 'valid'
  const uploadable = ['prepared', 'failed', 'attention'].includes(job.status)
  const startable = job.status === 'uploaded' || job.status === 'completed'
  const active = online && (job.status === 'starting' || job.status === 'printing') && !remotelyFinished
  const effectivelyCompleted = job.status === 'completed' || remotelyFinished
  const offlineHint = !device
    ? 'Устройство задания не найдено'
    : device.source === 'profile'
      ? 'Это профиль, а не физический принтер. Выберите реальное устройство в «Принтерах» и переслайсьте модель.'
      : !online
        ? 'Принтер не в сети. Подключите его в разделе «Принтеры».'
        : null

  async function refresh(): Promise<void> {
    try { onBootstrap(await window.api.refreshBootstrap()) } catch { /* next bootstrap */ }
  }

  async function upload(): Promise<void> {
    if (uploading || busy || !job) return
    try {
      const result = await beginJobUpload(job.id)
      if (!result.ok) {
        const message = result.error ?? 'Не удалось загрузить G-code на принтер.'
        if (/переслайс/i.test(message)) { setResliceNeeded({ message, resume: 'upload' }); return }
        notify('error', message)
        return
      }
      await refresh()
      notify('success', 'G-code загружен на принтер. Теперь можно запустить печать.')
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error))
    }
  }

  async function prepareStart(): Promise<void> {
    if (busy || !job) return
    setBusy('prepare')
    try {
      const result = await window.api.prepareJobStart(job.id)
      if (!result.ok || !result.data) {
        const message = result.error ?? 'Запуск невозможен: проверьте подключение и проверку G-code.'
        if (/переслайс/i.test(message)) { setResliceNeeded({ message, resume: 'start' }); return }
        notify('error', message)
        return
      }
      setPreview(result.data)
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(null)
    }
  }

  async function confirmStart(): Promise<void> {
    if (!preview || confirming) return
    setConfirming(true)
    try {
      const result = await window.api.confirmJobStart(preview.token, '')
      setPreview(null)
      await refresh()
      if (!result.ok || !result.data) {
        notify('error', result.error ?? 'Принтер не подтвердил запуск.')
        return
      }
      if (result.data.status === 'printing') notify('success', 'Принтер подтвердил запуск печати.')
      else if (result.data.error) notify('error', result.data.error)
      else notify('info', 'Команда принята, но принтер ещё не подтвердил печать.')
    } catch (error) {
      setPreview(null)
      notify('error', error instanceof Error ? error.message : String(error))
    } finally {
      setConfirming(false)
    }
  }

  async function reslice(): Promise<void> {
    if (reslicing) return
    setReslicing(true)
    try {
      const result = await window.api.prepareModel({})
      if (!result.ok || !result.data) {
        notify('error', result.error ?? 'Не удалось переслайсить модель.')
        return
      }
      const prepared = result.data
      onBootstrap(await window.api.refreshBootstrap())
      const freshJob = prepared.project.jobs.find((item) => item.sliceId === prepared.slice.id)
      setResliceNeeded(null)
      if (!freshJob) {
        notify('success', 'G-code пересчитан. Теперь можно загрузить его на принтер.')
        return
      }
      if (resliceNeeded?.resume === 'start') {
        notify('success', 'G-code пересчитан. Проверьте параметры и подтвердите запуск печати.')
        return
      }
      // Continue the action the user started: upload the fresh G-code.
      const uploaded = await beginJobUpload(freshJob.id)
      if (!uploaded.ok) {
        notify('error', uploaded.error ?? 'G-code пересчитан, но загрузить его не удалось.')
        return
      }
      onBootstrap(await window.api.refreshBootstrap())
      notify('success', 'G-code пересчитан и загружен на принтер. Теперь можно запустить печать.')
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error))
    } finally {
      setReslicing(false)
    }
  }

  let label = compact ? 'Загрузить' : 'Загрузить G-code на принтер'
  let icon = <Upload size={16} />
  let action: () => void = () => void upload()
  let disabled = !uploadable || !online || Boolean(offlineHint)
  let title = offlineHint ?? undefined
  if (startable) {
    label = compact ? 'Печать' : job.status === 'completed' ? 'Печать' : 'Запустить печать'
    icon = <Play size={16} />
    action = () => void prepareStart()
    disabled = !online || !validationOk
    title = offlineHint ?? (!validationOk ? 'G-code не прошёл проверку — запуск запрещён.' : job.status === 'completed' ? 'Файл уже на принтере. Подтвердите повторный запуск.' : undefined)
  } else if (active) {
    label = compact ? 'Печать' : job.status === 'starting' ? 'Запускается…' : 'Печать идёт'
    icon = <LoaderCircle size={16} className="spin" />
    disabled = true
  } else if (!online && (job.status === 'starting' || job.status === 'printing') && !remotelyFinished) {
    label = compact ? 'Нет связи' : 'Нет связи с принтером'
    icon = <AlertCircle size={16} />
    disabled = true
  } else if (job.status === 'completed' || effectivelyCompleted) {
    label = compact ? 'Готово' : 'Печать завершена'
    icon = <CheckCircle2 size={16} />
    disabled = true
  }

  const busyUpload = uploading

  return (
    <>
      <button className={className} onClick={action} disabled={disabled || Boolean(busy) || uploading} title={title}>
        {busyUpload ? <LoaderCircle size={16} className="spin" /> : icon} {busyUpload ? 'Загружаю…' : busy === 'prepare' ? 'Готовлю подтверждение…' : label}
      </button>
      {!compact && title && <div className="main-print-hint">{title}</div>}
      {resliceNeeded && (
        <div className="main-print-stale" role="alert">
          <div className="main-print-stale-copy">
            <AlertCircle size={16} />
            <div>
              <strong>Нужно переслайсить</strong>
              <span>{resliceNeeded.message}</span>
            </div>
          </div>
          <button className="primary-button small" onClick={() => void reslice()} disabled={reslicing}>
            {reslicing ? <LoaderCircle size={15} className="spin" /> : <RefreshCw size={15} />}
            {reslicing ? 'Пересчитываю G-code…' : resliceNeeded.resume === 'upload' ? 'Переслайсить и загрузить' : 'Переслайсить'}
          </button>
        </div>
      )}
      {preview && (
        <div className="main-print-modal-backdrop" role="dialog" aria-modal="true">
          <div className="main-print-modal">
            <div className="main-print-modal-head">
              <div>
                <span className="eyebrow">Физический запуск печати</span>
                <h2>Подтвердите запуск</h2>
              </div>
              <button className="icon-button" onClick={() => setPreview(null)} title="Закрыть"><X size={17} /></button>
            </div>
            <div className="main-print-device"><Printer size={17} /><div><strong>{preview.device.name}</strong><small>{preview.device.model} · IP {preview.device.host ?? '—'}</small></div></div>
            <ul className="main-print-safety">
              {preview.safetySummary.slice(0, 5).map((line, index) => <li key={index}>{line}</li>)}
            </ul>
            <div className="main-print-warning"><ShieldCheck size={15} /> Загрузка файла не запускает печать. Принтер получит команду только после нажатия «Подтвердить печать».</div>
            <div className="main-print-modal-actions">
              <button className="secondary-button" onClick={() => setPreview(null)} disabled={confirming}>Отмена</button>
              <button className="primary-button" onClick={() => void confirmStart()} disabled={confirming}>
                {confirming ? <LoaderCircle size={15} className="spin" /> : <Play size={15} />} Подтвердить печать
              </button>
            </div>
            <div className="main-print-modal-note"><AlertCircle size={13} /> Проверьте стол, материал и отсутствие посторонних предметов. Печать считается начатой только после статуса «Печать» от принтера.</div>
          </div>
        </div>
      )}
    </>
  )
}
