import { useEffect, useState, type ReactElement } from 'react'
import { AlertTriangle, CheckCircle2, Import, LoaderCircle, Scissors, SplitSquareVertical } from 'lucide-react'
import type { BootstrapData, CutConnection, CutPlan, ProjectState } from '../../../shared/types'

interface CutPlanPanelProps {
  project: ProjectState
  onBootstrap: (data: BootstrapData) => void
  notify: (kind: 'success' | 'error' | 'info', text: string) => void
}

const CONNECTION_NAMES: Record<CutConnection, string> = {
  flat: 'Плоский срез + клей',
  pins: 'Штифты и отверстия',
  dovetail: 'Dovetail',
  snap: 'Snap',
  manual: 'Вручную в Orca'
}

export function CutPlanPanel({ project, onBootstrap, notify }: CutPlanPanelProps): ReactElement | null {
  const model = project.models.find((item) => item.id === project.activeModelId)
  const version = model?.versions.find((item) => item.id === model.activeVersionId)
  const plan = project.cutPlans?.[project.cutPlans.length - 1]
  const [parts, setParts] = useState(plan?.requestedParts ?? 2)
  const [axis, setAxis] = useState<'x' | 'y' | 'z'>(plan?.planes[0]?.axis ?? 'z')
  const [connection, setConnection] = useState<CutConnection>(plan?.connection ?? 'flat')
  const [busy, setBusy] = useState<'plan' | 'handoff' | 'import' | null>(null)
  const [showEditor, setShowEditor] = useState(false)

  useEffect(() => {
    if (!plan) return
    setParts(plan.requestedParts ?? 2)
    setAxis(plan.planes[0]?.axis ?? 'z')
    setConnection(plan.connection)
    setShowEditor(false)
  }, [plan?.id])



  if (!model || !version) return null

  async function propose(force: boolean): Promise<void> {
    setBusy('plan')
    try {
      const result = await window.api.proposeCutPlan({ parts, axis, connection, force })
      if (!result.ok || !result.data) {
        notify('error', result.error ?? 'Не удалось построить план разделения.')
        return
      }
      onBootstrap(await window.api.getBootstrap())
      notify('info', result.data.summary)
    } finally {
      setBusy(null)
    }
  }

  async function handoff(): Promise<void> {
    if (!plan) return
    setBusy('handoff')
    try {
      const result = await window.api.prepareCutHandoff(plan.id)
      if (!result.ok || !result.data) {
        notify('error', result.error ?? 'Не удалось подготовить рабочую копию.')
        return
      }
      onBootstrap(await window.api.getBootstrap())
      notify(result.data.opened ? 'success' : 'info', result.data.message)
    } finally {
      setBusy(null)
    }
  }

  async function importParts(): Promise<void> {
    if (!plan) return
    setBusy('import')
    try {
      const result = await window.api.pickAndImportCutResult(plan.id)
      if (!result.ok) {
        notify('error', result.error ?? 'Не удалось импортировать части.')
        return
      }
      if (!result.data) return
      onBootstrap(await window.api.getBootstrap())
      notify(result.data.plan.status === 'failed' ? 'error' : 'success', `Импортировано частей: ${result.data.importedParts}. Проверка: объём ${result.data.validation.partsVolumeMm3.toFixed(1)} мм³, расхождение ${result.data.validation.volumeDeltaPercent.toFixed(2)}%.`)
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="cut-plan-card">
      <div className="cut-plan-head">
        <div><Scissors size={15} /><strong>Разделение модели</strong></div>
        {plan && <span className={`cut-plan-status ${plan.status}`}>{plan.status === 'not_needed' ? 'не требуется' : plan.status === 'proposed' ? 'план' : plan.status === 'handoff' ? 'в Orca' : plan.status === 'imported' ? 'части импортированы' : plan.status === 'failed' ? 'нужна проверка' : 'готовится'}</span>}
      </div>
      <p className="cut-plan-note">Оригинал не изменяется. Сначала план и рабочая копия, затем ручной Cut в Orca и проверка результата.</p>

      {!plan && (
        <div className="cut-plan-actions">
          <button className="secondary-button small" onClick={() => void propose(false)} disabled={busy != null}>{busy === 'plan' ? <LoaderCircle size={13} className="spin" /> : <Scissors size={13} />} Проверить необходимость</button>
          <button className="secondary-button small" onClick={() => void propose(true)} disabled={busy != null}>Разделить на 2</button>
        </div>
      )}

      {plan && plan.status === 'not_needed' && (
        <>
          <div className="cut-plan-ok"><CheckCircle2 size={14} /> Модель помещается на стол. Разделение не требуется.</div>
          <button className="secondary-button small" onClick={() => void propose(true)} disabled={busy != null}>Всё равно разделить на 2</button>
        </>
      )}

      {plan && plan.needsHandoff && (
        <>
          <div className="cut-plan-summary">
            <span><b>{plan.partsCount}</b> частей</span>
            <span><b>{CONNECTION_NAMES[plan.connection]}</b></span>
            <span>контакт: <b>{plan.estimatedContactAreaMm2 == null ? '—' : `${Math.round(plan.estimatedContactAreaMm2)} мм²`}</b></span>
          </div>
          <div className="cut-planes">
            {plan.planes.map((plane, index) => <span key={`${plane.axis}-${index}`}>{plane.axis.toUpperCase()} = {plane.positionMm.toFixed(1)} мм</span>)}
          </div>
          <div className="cut-plan-reason">{plan.connectionReason}</div>
          <div className="cut-plan-actions">
            <button className="secondary-button small" onClick={() => setShowEditor((value) => !value)} disabled={busy != null}>Изменить план</button>
            <button className="primary-button small" onClick={() => void handoff()} disabled={busy != null}>{busy === 'handoff' ? <LoaderCircle size={13} className="spin" /> : <SplitSquareVertical size={13} />} Открыть копию в Orca</button>
            <button className="secondary-button small" onClick={() => void importParts()} disabled={busy != null}>{busy === 'import' ? <LoaderCircle size={13} className="spin" /> : <Import size={13} />} Импортировать части</button>
          </div>
          {showEditor && (
            <div className="cut-plan-editor">
              <label>Частей <input type="number" min={2} max={12} value={parts} onChange={(event) => setParts(Number(event.target.value))} /></label>
              <label>Ось <select value={axis} onChange={(event) => setAxis(event.target.value as 'x' | 'y' | 'z')}><option value="x">X</option><option value="y">Y</option><option value="z">Z</option></select></label>
              <label>Соединение <select value={connection} onChange={(event) => setConnection(event.target.value as CutConnection)}>{Object.entries(CONNECTION_NAMES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
              <button className="primary-button small" onClick={() => void propose(true)} disabled={busy != null}>Пересчитать</button>
            </div>
          )}
        </>
      )}

      {plan?.validation && (
        <div className={`cut-validation ${plan.status === 'failed' ? 'failed' : 'ok'}`}>
          <div><strong>Проверка геометрии</strong><span>{plan.validation.allPartsFit ? 'помещаются' : 'не помещаются'} · {plan.validation.allPartsClosedAfterWeld ? 'замкнуты после сварки' : 'есть открытые границы'}</span></div>
          <small>Объём: {plan.validation.partsVolumeMm3.toFixed(1)} / {plan.validation.originalVolumeMm3.toFixed(1)} мм³ · расхождение {plan.validation.volumeDeltaPercent.toFixed(2)}%</small>
          {plan.validation.warnings.map((warning) => <small className="cut-warning" key={warning}><AlertTriangle size={11} /> {warning}</small>)}
        </div>
      )}
    </section>
  )
}