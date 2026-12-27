import { useEffect, useMemo, useState } from 'react'
import {
  AlertCircle, ArrowUpRight, Box, Boxes, CheckCircle2, ChevronRight, Download, FileBox, FileCode2, FlipVertical2, FolderPlus,
  History, Info, Layers3, LoaderCircle, Pencil, RotateCcw, Sparkles, Trash2, Upload, WandSparkles
} from 'lucide-react'
import type { BootstrapData, ModelRecord, ModelVersion, ProjectState } from '../../../shared/types'
import { activeModel, activeVersion } from '../lib/project'
import { formatDate, formatDimensions, formatVolumeMm3, plural } from '../lib/format'
import { Viewer3D } from './Viewer3D'

interface ModelsViewProps {
  data: BootstrapData
  project: ProjectState
  onProject: (project: ProjectState) => void
  onBootstrap: (data: BootstrapData) => void
  notify: (tone: 'success' | 'error' | 'info', text: string) => void
  onOpenViewer: () => void
  onOpenGcode: () => void
}

export function ModelsView({ data, project, onProject, onBootstrap, notify, onOpenViewer, onOpenGcode }: ModelsViewProps) {
  const model = activeModel(project)
  const version = activeVersion(project)
  const [selectedVersionId, setSelectedVersionId] = useState<string | undefined>(version?.id)
  const [busy, setBusy] = useState<string | null>(null)
  const [transformOpen, setTransformOpen] = useState(false)
  const [newProjectOpen, setNewProjectOpen] = useState(false)
  const [lastAction, setLastAction] = useState<string | null>(null)
  const sortedModels = useMemo(
    () => [...project.models].sort((left, right) => right.createdAt.localeCompare(left.createdAt)),
    [project.models]
  )
  const [newProjectName, setNewProjectName] = useState('')
  const [projectDialog, setProjectDialog] = useState<'rename' | 'delete' | null>(null)
  const [projectNameDraft, setProjectNameDraft] = useState(project.name)
  const selectedVersion = useMemo(() => model?.versions.find((v) => v.id === selectedVersionId) ?? version, [model, selectedVersionId, version])
  const [zoneColors, setZoneColors] = useState<string[]>([])
  const zoneStats = useMemo(() => {
    const counts = new Map<number, number>()
    for (const value of selectedVersion?.triangleExtruders ?? []) counts.set(value, (counts.get(value) ?? 0) + 1)
    return counts
  }, [selectedVersion?.id, selectedVersion?.triangleExtruders])
  useEffect(() => {
    setZoneColors(selectedVersion?.materials?.colors ? [...selectedVersion.materials.colors] : [])
  }, [selectedVersion?.id, selectedVersion?.materials?.colors?.join(',')])
  const installedFilaments = useMemo(() => {
    const device = data.devices.find((item) => item.id === project.deviceId) ?? data.devices.find((item) => item.id === project.printerId)
    const seen = new Set<string>()
    const list: Array<{ color: string; label: string; short: string; slotIndex: number }> = []
    for (const slot of device?.slots ?? []) {
      if (slot.status !== 'loaded' || !slot.color) continue
      // Multicolour slicing currently builds every filament from the project material,
      // so only spools of that same material can be used for the zones.
      if (slot.materialId !== project.materialId) continue
      const color = slot.color.toUpperCase()
      if (seen.has(color)) continue
      seen.add(color)
      const tray = /Tray\s*\d+/i.exec(slot.label ?? '')?.[0]
      const short = tray ?? (slot.source === 'external' ? 'Внешняя катушка' : `Слот ${slot.index + 1}`)
      list.push({ color, short: `${short}${slot.type ? ` · ${slot.type}` : ''}`, label: `${slot.label || `Слот ${slot.index + 1}`} · ${slot.type ?? '—'} · ${slot.colorName ?? color}`, slotIndex: slot.index })
    }
    return list
  }, [data.devices, project.deviceId, project.printerId])
  const zoneColorsDirty = Boolean(
    selectedVersion?.materials?.colors &&
    zoneColors.some((color, index) => color.toUpperCase() !== (selectedVersion.materials?.colors?.[index] ?? '').toUpperCase())
  )
  // The orientation button doubles as a toggle: once the best orientation is
  // applied, pressing it again returns the previous orientation.
  const [orientationToggle, setOrientationToggle] = useState<{ modelId: string; bestVersionId: string; previousVersionId: string } | null>(() => {
    try { const raw = localStorage.getItem('3dprintai.orientationToggle'); return raw ? JSON.parse(raw) : null } catch { return null }
  })

  useEffect(() => {
    try {
      if (orientationToggle) localStorage.setItem('3dprintai.orientationToggle', JSON.stringify(orientationToggle))
      else localStorage.removeItem('3dprintai.orientationToggle')
    } catch { /* storage is optional */ }
  }, [orientationToggle])

  useEffect(() => {
    if (!orientationToggle) return
    if (model?.id !== orientationToggle.modelId) { setOrientationToggle(null); return }
    if (version?.id !== orientationToggle.bestVersionId && version?.id !== orientationToggle.previousVersionId) setOrientationToggle(null)
  }, [model?.id, version?.id])

  useEffect(() => {
    if (version?.id) setSelectedVersionId(version.id)
  }, [model?.id, model?.activeVersionId])

  useEffect(() => {
    setProjectNameDraft(project.name)
  }, [project.name])

  async function analyze(): Promise<void> {
    if (!model) return
    setBusy('analyze')
    const result = await window.api.analyzeModel(model.id)
    setBusy(null)
    if (result.ok && result.data) {
      onProject(result.data.project)
      notify('success', result.data.summary)
    } else notify('error', result.error ?? 'Не удалось проанализировать модель.')
  }

  async function saveZoneColors(): Promise<void> {
    if (!model || !selectedVersion?.materials) return
    setBusy('zone-colors')
    const result = await window.api.setModelExtruderColors(model.id, selectedVersion.id, zoneColors)
    setBusy(null)
    if (!result.ok || !result.data) {
      notify('error', result.error ?? 'Не удалось сохранить цвета зон.')
      return
    }
    onProject(result.data)
    notify('success', 'Цвета зон сохранены. Переслайсьте модель, чтобы они попали в G-code и сопоставление AMS.')
  }

  async function choosePrintColor(color: string): Promise<void> {
    if (busy !== null) return
    setBusy('print-color')
    const result = await window.api.selectMaterial(project.materialId, color)
    setBusy(null)
    if (result.ok && result.data) {
      onProject(result.data)
      notify('success', `Цвет для печати: ${color}. Переслайсьте модель.`)
    } else notify('error', result.error ?? 'Не удалось выбрать цвет.')
  }

  async function chooseSupportFilament(slot: number | null): Promise<void> {
    if (busy !== null) return
    setBusy('support-filament')
    const result = await window.api.updatePrintSettings({ supportFilamentSlot: slot })
    setBusy(null)
    if (result.ok && result.data) {
      onProject(result.data)
      notify('success', slot == null
        ? 'Поддержки будут печататься тем же филаментом, что и модель. Переслайсьте модель.'
        : 'Поддержки будут печататься выбранной катушкой. Переслайсьте модель.')
    } else notify('error', result.error ?? 'Не удалось выбрать катушку для поддержек.')
  }

  async function moveOnBed(delta: { x: number; y: number }): Promise<void> {
    if (busy !== null || !model) return
    const dx = Math.round(delta.x * 10) / 10
    const dy = Math.round(delta.y * 10) / 10
    if (Math.abs(dx) < 0.05 && Math.abs(dy) < 0.05) return
    setBusy('move')
    const result = await window.api.transformModel(model.id, { moveMm: { x: dx, y: dy, z: 0 } })
    setBusy(null)
    if (result.ok && result.data) {
      onProject(result.data.project)
      setSelectedVersionId(result.data.project.models.find((m) => m.id === model.id)?.activeVersionId)
      notify('success', `Модель сдвинута на ${dx} / ${dy} мм по столу.`)
    } else notify('error', result.error ?? 'Не удалось переместить модель.')
  }

  async function repair(): Promise<void> {
    if (!model) return
    setBusy('repair')
    const result = await window.api.repairModel(model.id)
    setBusy(null)
    if (result.ok && result.data) {
      onProject(result.data.project)
      setSelectedVersionId(result.data.project.models.find((m) => m.id === model.id)?.activeVersionId)
      notify('success', result.data.summary)
    }
    else notify('error', result.error ?? 'Не удалось исправить модель.')
  }

  async function orient(): Promise<void> {
    if (!model) return
    setBusy('orient')
    try {
      if (orientationToggle && orientationToggle.modelId === model.id) {
        const back = model.activeVersionId === orientationToggle.bestVersionId
        const targetId = back ? orientationToggle.previousVersionId : orientationToggle.bestVersionId
        const switched = await window.api.activateVersion(model.id, targetId)
        if (switched.ok && switched.data) {
          onProject(switched.data)
          setSelectedVersionId(targetId)
          const target = switched.data.models.find((m) => m.id === model.id)?.versions.find((v) => v.id === targetId)
          const summary = back
            ? `Возвращена прежняя ориентация: нависания ${target?.analysis.overhangPercent.toFixed(1) ?? '—'}%, высота ${target?.analysis.dimensions.z.toFixed(1) ?? '—'} мм. Нажмите «Ориентация» ещё раз для лучшей.`
            : `Снова лучшая ориентация: нависания ${target?.analysis.overhangPercent.toFixed(1) ?? '—'}%, высота ${target?.analysis.dimensions.z.toFixed(1) ?? '—'} мм.`
          setLastAction(summary)
          notify('success', summary)
        } else notify('error', switched.error ?? 'Не удалось сменить ориентацию.')
        return
      }
      const beforeVersionId = model.activeVersionId
      const result = await window.api.autoOrientModel(model.id)
      if (result.ok && result.data) {
        const nextModel = result.data.project.models.find((m) => m.id === model.id)
        const nextActive = nextModel?.activeVersionId
        if (!nextActive || nextActive === beforeVersionId) {
          // Already optimal: the same button returns the original orientation.
          const currentAnalysis = version?.analysis
          const fallback = model.versions.find((v) => v.label === 'Исходная модель' && v.id !== beforeVersionId &&
            (!currentAnalysis || Math.abs(v.analysis.overhangPercent - currentAnalysis.overhangPercent) > 0.2 ||
              v.analysis.dimensions.x !== currentAnalysis.dimensions.x ||
              v.analysis.dimensions.y !== currentAnalysis.dimensions.y ||
              v.analysis.dimensions.z !== currentAnalysis.dimensions.z))
          if (fallback) {
            setOrientationToggle({ modelId: model.id, bestVersionId: beforeVersionId, previousVersionId: fallback.id })
            const switched = await window.api.activateVersion(model.id, fallback.id)
            if (switched.ok && switched.data) {
              onProject(switched.data)
              setSelectedVersionId(fallback.id)
              const summary = `Возвращена исходная ориентация: нависания ${fallback.analysis.overhangPercent.toFixed(1)}%, высота ${fallback.analysis.dimensions.z.toFixed(1)} мм. Нажмите «Ориентация» ещё раз для лучшей.`
              setLastAction(summary)
              notify('success', summary)
              return
            }
          }
          const optimalHint = `${result.data.summary} Нужна другая сторона? Нажмите «Перевернуть».`
          setLastAction(optimalHint)
          notify('info', optimalHint)
          return
        }
        onProject(result.data.project)
        setSelectedVersionId(nextActive)
        setOrientationToggle({ modelId: model.id, bestVersionId: nextActive, previousVersionId: beforeVersionId })
        setLastAction(`${result.data.summary} Нажмите «Ориентация» ещё раз, чтобы вернуть прежнюю.`)
        notify('success', result.data.summary)
      } else notify('error', result.error ?? 'Не удалось подобрать ориентацию.')
    } finally {
      setBusy(null)
    }
  }

  async function center(): Promise<void> {
    if (!model) return
    setBusy('center')
    const result = await window.api.centerModel(model.id)
    setBusy(null)
    if (result.ok && result.data) {
      onProject(result.data.project)
      setSelectedVersionId(result.data.project.models.find((m) => m.id === model.id)?.activeVersionId)
      notify('success', result.data.summary)
    }
    else notify('error', result.error ?? 'Не удалось центрировать модель.')
  }

  async function sliceWithEmbeddedSettings(): Promise<void> {
    setBusy('embedded-slice')
    const result = await window.api.sliceEmbedded()
    setBusy(null)
    if (result.ok && result.data) {
      onProject(result.data.project)
      notify('success', `G-code создан с настройками из 3MF: ${result.data.slice.stats?.layerCount ?? '—'} слоёв.`)
      onOpenGcode()
    } else {
      notify('error', result.error ?? 'Не удалось нарезать 3MF с встроенными настройками.')
    }
  }

  async function flip(): Promise<void> {
    if (!model) return
    setBusy('flip')
    try {
      const result = await window.api.transformModel(model.id, { rotateDeg: { x: 180, y: 0, z: 0 } })
      if (result.ok && result.data) {
        onProject(result.data.project)
        setSelectedVersionId(result.data.project.models.find((m) => m.id === model.id)?.activeVersionId)
        setLastAction(`Модель перевёрнута. ${result.data.summary}`)
        notify('success', `Модель перевёрнута: ${result.data.summary}`)
      } else notify('error', result.error ?? 'Не удалось перевернуть модель.')
    } finally {
      setBusy(null)
    }
  }

  async function exportModel(): Promise<void> {
    if (!model) return
    const result = await window.api.exportModel(model.id)
    if (result.ok && result.data) notify('success', `Модель сохранена: ${result.data.path}`)
    else if (!result.ok) notify('error', result.error ?? 'Не удалось экспортировать модель.')
  }

  async function activateVersion(versionId: string): Promise<void> {
    if (!model) return
    setBusy(`version-${versionId}`)
    const result = await window.api.activateVersion(model.id, versionId)
    setBusy(null)
    if (result.ok && result.data) { onProject(result.data); setSelectedVersionId(versionId); notify('success', 'Версия сделана активной.') }
    else notify('error', result.error ?? 'Не удалось выбрать версию.')
  }

  async function deleteModel(): Promise<void> {
    if (!model) return
    if (!window.confirm(`Удалить модель «${model.name}» из проекта? Файлы версий останутся в папке проекта.`)) return
    setBusy('delete')
    const result = await window.api.deleteModel(model.id)
    setBusy(null)
    if (result.ok && result.data) { onProject(result.data); notify('success', 'Модель удалена из проекта.') }
    else notify('error', result.error ?? 'Не удалось удалить модель.')
  }

  async function createProject(): Promise<void> {
    const name = newProjectName.trim()
    if (!name) return
    const result = await window.api.createProject(name)
    if (result.ok && result.data) {
      onBootstrap(result.data)
      setNewProjectOpen(false)
      setNewProjectName('')
      notify('success', 'Проект создан. Добавьте STL или 3MF.')
    } else notify('error', result.error ?? 'Не удалось создать проект.')
  }

  async function switchProject(projectId: string): Promise<void> {
    if (projectId === project.id) return
    const result = await window.api.switchProject(projectId)
    if (result.ok && result.data) { onBootstrap(result.data); notify('success', 'Проект открыт.') }
    else notify('error', result.error ?? 'Не удалось открыть проект.')
  }

  async function importModel(): Promise<void> {
    setBusy('import')
    try {
      const result = await window.api.pickAndImportModels()
      if (!result.ok) notify('error', result.error ?? 'Не удалось импортировать модель.')
      else if (result.data) { onProject(result.data); notify('success', 'Модель импортирована и проанализирована.') }
    } finally {
      setBusy(null)
    }
  }

  async function selectModel(modelId: string): Promise<void> {
    if (modelId === project.activeModelId) return
    const result = await window.api.selectModel(modelId)
    if (result.ok && result.data) { onProject(result.data); setSelectedVersionId(result.data.models.find((m) => m.id === modelId)?.activeVersionId); notify('success', 'Выбрана активная модель проекта.') }
    else notify('error', result.error ?? 'Не удалось выбрать модель.')
  }

  async function renameActiveProject(): Promise<void> {
    const name = projectNameDraft.trim()
    if (!name) return
    const result = await window.api.renameProject(project.id, name)
    if (result.ok && result.data) { onBootstrap(result.data); setProjectDialog(null); notify('success', 'Проект переименован.') }
    else notify('error', result.error ?? 'Не удалось переименовать проект.')
  }

  async function deleteActiveProject(): Promise<void> {
    const result = await window.api.deleteProject(project.id)
    if (result.ok && result.data) { onBootstrap(result.data); setProjectDialog(null); notify('success', 'Проект удалён.') }
    else notify('error', result.error ?? 'Не удалось удалить проект.')
  }

  return (
    <main className="page-view">
      <header className="page-header">
        <div>
          <h1>Модели и подготовка</h1>
          <p>Проекты, версии моделей и реальные операции с геометрией</p>
        </div>
        <div className="page-actions">
          <button className="secondary-button" onClick={() => setNewProjectOpen(true)}><FolderPlus size={16} /> Новый проект</button>
          <button className="primary-button" onClick={importModel} disabled={busy !== null}><Upload size={16} /> Импорт STL / 3MF</button>
        </div>
      </header>
      {busy === 'import' && (
        <div className="models-action-result import-busy">
          <LoaderCircle size={16} className="spin" />
          <div><strong>Импортирую модель</strong><span>Большая модель обрабатывается — это может занять до минуты.</span></div>
        </div>
      )}
      {lastAction && (
        <div className="models-action-result">
          <CheckCircle2 size={16} />
          <div><strong>Последнее действие</strong><span>{lastAction}</span></div>
          <button className="icon-button" onClick={() => setLastAction(null)}>×</button>
        </div>
      )}

      <div className="models-grid">
        <section className="models-main">
          <div className="project-switcher">
            <span className="eyebrow">Текущий проект</span>
            <select value={project.id} onChange={(event) => void switchProject(event.target.value)}>
              {data.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <span className="project-switcher-meta">{project.models.length} {plural(project.models.length, 'модель', 'модели', 'моделей')} · {project.slices.length} {plural(project.slices.length, 'слайс', 'слайса', 'слайсов')}</span>
          </div>

          {model && selectedVersion ? (
            <>
              <article className="model-hero">
                <div className="model-hero-viewer">
                  <Viewer3D modelId={model.id} versionId={selectedVersion.id} color={data.materials.find((m) => m.id === project.materialId)?.color} palette={selectedVersion.triangleExtruders ? zoneColors : undefined} onExpand={onOpenViewer} onMove={(delta) => void moveOnBed(delta)} />
                </div>
                <div className="model-hero-info">
                  <div className="model-title-row">
                    <span className="file-badge large"><FileBox size={18} /></span>
                    <div><h2>{model.name}</h2><span>{model.format.toUpperCase()} · версия {selectedVersion.version} · {formatDate(selectedVersion.createdAt)}</span></div>
                  </div>
                  <div className="metric-grid">
                    <Metric label="Размеры" value={`${formatDimensions(selectedVersion.analysis.dimensions)} мм`} />
                    <Metric label="Объём" value={formatVolumeMm3(selectedVersion.analysis.volumeMm3)} />
                    <Metric label="Треугольники" value={selectedVersion.analysis.triangleCount.toLocaleString('ru-RU')} />
                    <Metric label="Оценка" value={`${selectedVersion.analysis.printabilityScore}/100`} tone={selectedVersion.analysis.printabilityScore >= 80 ? 'good' : 'warn'} />
                  </div>
                  <div className="model-health">
                    {selectedVersion.analysis.watertight ? <span className="health-pill good"><CheckCircle2 size={14} /> Герметична</span> : <span className="health-pill bad"><AlertCircle size={14} /> Не герметична</span>}
                    <span className="health-pill"><Layers3 size={14} /> {selectedVersion.analysis.shells} {plural(selectedVersion.analysis.shells, 'оболочка', 'оболочки', 'оболочек')}</span>
                    <span className="health-pill"><Info size={14} /> Нависания {selectedVersion.analysis.overhangPercent.toFixed(1)}%</span>
                    {selectedVersion.embeddedSettings && <span className="health-pill good"><FileCode2 size={14} /> Профиль 3MF: {selectedVersion.embeddedSettings.printerModel}</span>}
                  </div>
                  <div className="model-actions">
                    <button className="secondary-button" onClick={analyze} disabled={busy !== null}>{busy === 'analyze' ? <LoaderCircle size={16} className="spin" /> : <Sparkles size={16} />} Анализ</button>
                    <button className="secondary-button" onClick={repair} disabled={busy !== null}>{busy === 'repair' ? <LoaderCircle size={16} className="spin" /> : <WandSparkles size={16} />} Исправить</button>
                    <button className="secondary-button" onClick={orient} disabled={busy !== null}>{busy === 'orient' ? <LoaderCircle size={16} className="spin" /> : <RotateCcw size={16} />} Ориентация</button>
                    <button className="secondary-button" onClick={() => void flip()} disabled={busy !== null} title="Повернуть модель на 180° вокруг оси X — рисунок окажется на первом слое">{busy === 'flip' ? <LoaderCircle size={16} className="spin" /> : <FlipVertical2 size={16} />} Перевернуть</button>
                    <button className="secondary-button" onClick={() => setTransformOpen(true)} disabled={busy !== null}><ArrowUpRight size={16} /> Размер</button>
                    <button className="secondary-button icon-only" title="Центрировать на столе" onClick={center} disabled={busy !== null}>{busy === 'center' ? <LoaderCircle size={16} className="spin" /> : <Box size={16} />}</button>
                    {selectedVersion.embeddedSettings && (
                      <button className="primary-button" onClick={() => { void sliceWithEmbeddedSettings() }} disabled={busy !== null} title="Нарезать исходный 3MF с профилем принтера, встроенным в файл">
                        {busy === 'embedded-slice' ? <LoaderCircle size={16} className="spin" /> : <FileCode2 size={16} />} G-code из 3MF
                      </button>
                    )}
                    <button className="secondary-button icon-only" title="Экспорт STL" onClick={exportModel}><Download size={16} /></button>
                    <button className="secondary-button icon-only danger-icon" title="Удалить модель" onClick={deleteModel} disabled={busy !== null}><Trash2 size={16} /></button>
                  </div>
                </div>
              </article>

              {selectedVersion.materials && selectedVersion.materials.maxExtruder > 1 && (
                <article className="detail-card">
                  <div className="card-heading">
                    <div><h3>Цвета зон модели</h3><p>Многокрасочный 3MF: {selectedVersion.materials.maxExtruder} экструдера. Цвет зоны выбирается из установленных на принтере катушек того же материала. После выбора — переслайсь модель.</p></div>
                  </div>
                  {installedFilaments.length === 0 ? (
                    <p className="settings-dialog-note">На принтере нет загруженных филаментов: подключите принтер и загрузите катушки в AMS, тогда цвета появятся в списке.</p>
                  ) : (
                    <div className="zone-colors">
                      {selectedVersion.materials.colors.map((color, index) => {
                        const zoneTriangles = zoneStats.get(index + 1)
                        // After a cut the 3MF can keep an extruder whose triangles are gone.
                        if (zoneStats.size > 0 && !zoneTriangles) return null
                        const value = (zoneColors[index] ?? color).toUpperCase()
                        const inPalette = installedFilaments.some((item) => item.color === value)
                        return (
                          <div className="zone-color-card" key={`${selectedVersion.id}-${index}`}>
                            <div className="zone-color-head">
                              <span className="zone-color-num">{index + 1}</span>
                              <div className="zone-color-title">
                                Зона {index + 1}
                                <small>экструдер {index + 1}{zoneTriangles ? ` · ${zoneTriangles.toLocaleString('ru-RU')} треуг.` : ''}</small>
                              </div>
                              <code className="zone-color-hex">{value}</code>
                            </div>
                            <div className="zone-color-palette" role="radiogroup" aria-label={`Цвет зоны ${index + 1}`}>
                              {installedFilaments.map((item) => (
                                <button
                                  type="button"
                                  key={item.color}
                                  role="radio"
                                  aria-checked={value === item.color}
                                  className={`zone-color-chip${value === item.color ? ' active' : ''}`}
                                  title={item.label}
                                  onClick={() => setZoneColors((current) => current.map((zoneColor, zoneIndex) => zoneIndex === index ? item.color : zoneColor))}
                                >
                                  <i className="zone-color-dot" style={{ background: item.color }} />
                                  <span>{item.short}</span>
                                </button>
                              ))}
                              {!inPalette && (
                                <span className="zone-color-chip current" title="Цвет не из установленных катушек — выберите один из списка">
                                  <i className="zone-color-dot" style={{ background: value }} />
                                  <span>{value} — не из установленных</span>
                                </span>
                              )}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                  <div className="zone-color-actions">
                    <button className="primary-button small" onClick={() => void saveZoneColors()} disabled={busy !== null || installedFilaments.length === 0 || !zoneColorsDirty}>Сохранить цвета</button>
                    {zoneColorsDirty && <span className="zone-color-dirty">Есть несохранённые изменения</span>}
                  </div>
                </article>
              )}

              {(!selectedVersion.materials || selectedVersion.materials.maxExtruder <= 1) && (
                <article className="detail-card">
                  <div className="card-heading">
                    <div><h3>Цвет для печати (AMS)</h3><p>Одноцветная печать: выберите цвет установленной в AMS катушки — слайс и печать будут использовать её.</p></div>
                  </div>
                  {installedFilaments.length === 0 ? (
                    <p className="settings-dialog-note">На принтере нет загруженных катушек того же материала.</p>
                  ) : (
                    <div className="zone-color-palette" role="radiogroup" aria-label="Цвет для печати из AMS">
                      {installedFilaments.map((item) => {
                        const active = (project.materialColor ?? '').toUpperCase() === item.color
                        return (
                          <button
                            type="button"
                            key={item.color}
                            role="radio"
                            aria-checked={active}
                            className={`zone-color-chip${active ? ' active' : ''}`}
                            title={item.label}
                            onClick={() => void choosePrintColor(item.color)}
                            disabled={busy !== null}
                          >
                            <i className="zone-color-dot" style={{ background: item.color }} />
                            <span>{item.short}</span>
                          </button>
                        )
                      })}
                      {!installedFilaments.some((item) => item.color === (project.materialColor ?? '').toUpperCase()) && (
                        <span className="zone-color-chip current" title="Сейчас выбран цвет не из установленных катушек">
                          <i className="zone-color-dot" style={{ background: project.materialColor || '#999' }} />
                          <span>{project.materialColor ?? '—'} — не из установленных</span>
                        </span>
                      )}
                    </div>
                  )}
                  <label className="field-label" style={{ marginTop: 10 }}>
                    Поддержки печатать с катушки
                    <select
                      value={project.settings.supportFilamentSlot == null ? '' : String(project.settings.supportFilamentSlot)}
                      onChange={(event) => void chooseSupportFilament(event.target.value === '' ? null : Number(event.target.value))}
                      disabled={busy !== null || project.settings.supports === 'off'}
                    >
                      <option value="">как модель (по умолчанию)</option>
                      {installedFilaments.map((item) => (
                        <option key={item.slotIndex} value={item.slotIndex}>{item.short} — {item.color}</option>
                      ))}
                    </select>
                  </label>
                  {project.settings.supports === 'off' && (
                    <p className="settings-dialog-note">Поддержки сейчас выключены — выбор катушки не используется.</p>
                  )}
                </article>
              )}

              <div className="model-detail-grid">
                <article className="detail-card">
                  <div className="card-heading"><div><h3>История версий</h3><p>Каждое изменение геометрии сохраняется отдельно</p></div><History size={19} /></div>
                  <div className="version-list">
                    {[...model.versions].sort((a, b) => b.version - a.version).map((item) => (
                      <button key={item.id} className={`version-row ${item.id === model.activeVersionId ? 'active' : ''}`} onClick={() => setSelectedVersionId(item.id)}>
                        <span className="version-number">v{item.version}</span>
                        <span className="version-copy"><strong>{item.label}</strong><small>{formatDate(item.createdAt)} · {formatDimensions(item.analysis.dimensions)} мм</small></span>
                        {item.id === model.activeVersionId ? <span className="active-version">активна</span> : <span className="version-open">просмотр <ChevronRight size={13} /></span>}
                      </button>
                    ))}
                  </div>
                  {selectedVersion.id !== model.activeVersionId && (
                    <button className="primary-button small" onClick={() => activateVersion(selectedVersion.id)} disabled={busy !== null}>
                      {busy === `version-${selectedVersion.id}` ? <LoaderCircle size={15} className="spin" /> : <CheckCircle2 size={15} />} Сделать v{selectedVersion.version} активной
                    </button>
                  )}
                </article>

                <article className="detail-card">
                  <div className="card-heading"><div><h3>Диагностика</h3><p>Факты из треугольной сетки</p></div><Info size={19} /></div>
                  <div className="diagnostic-list">
                    <Diagnostic label="Граничных рёбер" value={selectedVersion.analysis.boundaryEdges} bad={selectedVersion.analysis.boundaryEdges > 0} />
                    <Diagnostic label="Неманифолдных рёбер" value={selectedVersion.analysis.nonManifoldEdges} bad={selectedVersion.analysis.nonManifoldEdges > 0} />
                    <Diagnostic label="Вырожденных граней" value={selectedVersion.analysis.degenerateTriangles} bad={selectedVersion.analysis.degenerateTriangles > 0} />
                    <Diagnostic label="Площадь поверхности" value={`${(selectedVersion.analysis.surfaceAreaMm2 / 100).toFixed(1)} см²`} />
                  </div>
                  {selectedVersion.analysis.issues.length > 0 ? (
                    <div className="issue-list">
                      {selectedVersion.analysis.issues.map((issue) => (
                        <div className={`issue-row ${issue.severity}`} key={issue.code}>
                          <span>{issue.severity === 'error' ? <AlertCircle size={14} /> : <Info size={14} />}</span>
                          <div><strong>{issue.title}</strong><small>{issue.description}</small></div>
                        </div>
                      ))}
                    </div>
                  ) : <div className="no-issues"><CheckCircle2 size={16} /> Явных проблем сетки не найдено</div>}
                </article>
              </div>
            </>
          ) : (
            <div className="empty-project-state">
              <span className="empty-project-icon"><Boxes size={34} /></span>
              <h2>В проекте нет модели</h2>
              <p>Добавьте STL или 3MF. 3dprintAI проверит геометрию и покажет реальные размеры и дефекты.</p>
              <button className="primary-button" onClick={importModel}><Upload size={17} /> Выбрать файл</button>
            </div>
          )}
        </section>

        <aside className="models-side">
          <div className="side-card">
            <div className="card-heading"><div><h3>Модели проекта</h3><p>Активная модель используется AI</p></div></div>
            {project.models.length > 0 ? (
              <div className="models-list">
                {sortedModels.map((item) => {
                  const itemVersion = item.versions.find((v) => v.id === item.activeVersionId) ?? item.versions[item.versions.length - 1]
                  return (
                    <button key={item.id} className={`model-rail-row ${item.id === project.activeModelId ? 'active' : ''}`} onClick={() => void selectModel(item.id)}>
                      <span className="model-rail-icon"><FileBox size={15} /></span>
                      <span><strong>{item.name}</strong><small>{itemVersion ? `${formatDimensions(itemVersion.analysis.dimensions)} мм · v${itemVersion.version}` : 'Нет версии'}</small></span>
                      {item.id === project.activeModelId && <span className="active-dot" />}
                    </button>
                  )
                })}
              </div>
            ) : <div className="side-empty">Добавьте STL или 3MF</div>}
          </div>
          <div className="side-card">
            <div className="card-heading"><div><h3>Проекты</h3><p>Рабочие контексты AI</p></div></div>
            <div className="projects-list">
              {data.projects.map((p) => (
                <button key={p.id} className={`project-row ${p.id === project.id ? 'active' : ''}`} onClick={() => void switchProject(p.id)}>
                  <span className="project-folder"><Boxes size={16} /></span>
                  <span><strong>{p.name}</strong><small>{p.modelName ?? 'Нет модели'} · {formatDate(p.updatedAt)}</small></span>
                  {p.id === project.id && <span className="active-dot" />}
                </button>
              ))}
            </div>
            <div className="project-manage-actions">
              <button onClick={() => setProjectDialog('rename')}><Pencil size={13} /> Переименовать</button>
              <button className="danger-text" onClick={() => setProjectDialog('delete')} disabled={data.projects.length <= 1}><Trash2 size={13} /> Удалить</button>
            </div>
          </div>
          <div className="side-card tip-card">
            <div className="tip-icon"><Sparkles size={18} /></div>
            <h3>Что дальше?</h3>
            <p>Откройте AI-технолога и напишите обычным языком, что нужно сделать. Он сам выберет инструменты и выполнит подготовку.</p>
          </div>
        </aside>
      </div>

      {transformOpen && model && selectedVersion && (
        <TransformDialog
          onClose={() => setTransformOpen(false)}
          onApply={async (values) => {
            setBusy('transform')
            const result = await window.api.transformModel(model.id, values)
            setBusy(null)
            if (result.ok && result.data) {
              onProject(result.data.project)
              setSelectedVersionId(result.data.project.models.find((m) => m.id === model.id)?.activeVersionId)
              setTransformOpen(false)
              notify('success', result.data.summary)
            } else notify('error', result.error ?? 'Не удалось изменить модель.')
          }}
          busy={busy === 'transform'}
          title={`Размеры: ${formatDimensions(selectedVersion.analysis.dimensions)} мм`}
        />
      )}

      {newProjectOpen && (
        <div className="modal-backdrop" onClick={() => setNewProjectOpen(false)}>
          <div className="modal small-modal" onClick={(e) => e.stopPropagation()}>
            <h2>Новый проект</h2>
            <p className="modal-sub">Создаст отдельный проект с собственной историей и контекстом AI.</p>
            <label className="field-label">Название<input autoFocus value={newProjectName} onChange={(e) => setNewProjectName(e.target.value)} placeholder="Например, Держатель для кабеля" onKeyDown={(e) => { if (e.key === 'Enter') void createProject() }} /></label>
            <div className="modal-actions"><button className="secondary-button" onClick={() => setNewProjectOpen(false)}>Отмена</button><button className="primary-button" onClick={createProject} disabled={!newProjectName.trim()}><FolderPlus size={16} /> Создать</button></div>
          </div>
        </div>
      )}

      {projectDialog === 'rename' && (
        <div className="modal-backdrop" onClick={() => setProjectDialog(null)}>
          <div className="modal small-modal" onClick={(e) => e.stopPropagation()}>
            <h2>Переименовать проект</h2>
            <p className="modal-sub">Название видно только в 3dprintAI и не меняет файлы модели.</p>
            <label className="field-label">Название<input autoFocus value={projectNameDraft} onChange={(e) => setProjectNameDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void renameActiveProject() }} /></label>
            <div className="modal-actions"><button className="secondary-button" onClick={() => setProjectDialog(null)}>Отмена</button><button className="primary-button" onClick={renameActiveProject} disabled={!projectNameDraft.trim()}><Pencil size={16} /> Сохранить</button></div>
          </div>
        </div>
      )}

      {projectDialog === 'delete' && (
        <div className="modal-backdrop" onClick={() => setProjectDialog(null)}>
          <div className="modal small-modal" onClick={(e) => e.stopPropagation()}>
            <h2>Удалить проект?</h2>
            <p className="modal-sub">Проект «{project.name}» будет перемещён в корзину внутри папки приложения. Это действие нельзя отменить из интерфейса.</p>
            <div className="modal-actions"><button className="secondary-button" onClick={() => setProjectDialog(null)}>Отмена</button><button className="danger-button" onClick={deleteActiveProject}><Trash2 size={16} /> Удалить проект</button></div>
          </div>
        </div>
      )}
    </main>
  )
}

function Metric({ label, value, tone }: { label: string; value: string; tone?: 'good' | 'warn' }) {
  return <div className={`metric ${tone ?? ''}`}><span>{label}</span><strong>{value}</strong></div>
}

function Diagnostic({ label, value, bad }: { label: string; value: number | string; bad?: boolean }) {
  return <div className="diagnostic-row"><span>{label}</span><strong className={bad ? 'bad-text' : ''}>{value}</strong></div>
}

function TransformDialog({ onClose, onApply, busy, title }: { onClose: () => void; onApply: (values: any) => void; busy: boolean; title: string }) {
  const [scaleX, setScaleX] = useState(100)
  const [scaleY, setScaleY] = useState(100)
  const [scaleZ, setScaleZ] = useState(100)
  const [rotateX, setRotateX] = useState(0)
  const [rotateY, setRotateY] = useState(0)
  const [rotateZ, setRotateZ] = useState(0)
  const [moveX, setMoveX] = useState(0)
  const [moveY, setMoveY] = useState(0)
  const [moveZ, setMoveZ] = useState(0)
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>Изменить модель</h2>
        <p className="modal-sub">{title}. Будет создана новая версия; исходная сохранится. Модель автоматически опускается на стол.</p>
        <div className="transform-section">
          <span className="form-section-title">Масштаб, %</span>
          <div className="transform-fields three">
            <label className="field-label">X<input type="number" min={5} max={2000} value={scaleX} onChange={(e) => setScaleX(Number(e.target.value))} /></label>
            <label className="field-label">Y<input type="number" min={5} max={2000} value={scaleY} onChange={(e) => setScaleY(Number(e.target.value))} /></label>
            <label className="field-label">Z<input type="number" min={5} max={2000} value={scaleZ} onChange={(e) => setScaleZ(Number(e.target.value))} /></label>
          </div>
        </div>
        <div className="transform-section">
          <span className="form-section-title">Поворот, °</span>
          <div className="transform-fields three">
            <label className="field-label">X<input type="number" min={-3600} max={3600} value={rotateX} onChange={(e) => setRotateX(Number(e.target.value))} /></label>
            <label className="field-label">Y<input type="number" min={-3600} max={3600} value={rotateY} onChange={(e) => setRotateY(Number(e.target.value))} /></label>
            <label className="field-label">Z<input type="number" min={-3600} max={3600} value={rotateZ} onChange={(e) => setRotateZ(Number(e.target.value))} /></label>
          </div>
        </div>
        <div className="transform-section">
          <span className="form-section-title">Смещение, мм</span>
          <div className="transform-fields three">
            <label className="field-label">X<input type="number" min={-1000} max={1000} value={moveX} onChange={(e) => setMoveX(Number(e.target.value))} /></label>
            <label className="field-label">Y<input type="number" min={-1000} max={1000} value={moveY} onChange={(e) => setMoveY(Number(e.target.value))} /></label>
            <label className="field-label">Z<input type="number" min={-1000} max={1000} value={moveZ} onChange={(e) => setMoveZ(Number(e.target.value))} /></label>
          </div>
        </div>
        <div className="modal-actions"><button className="secondary-button" onClick={onClose}>Отмена</button><button className="primary-button" disabled={busy} onClick={() => onApply({ scalePercent: { x: scaleX, y: scaleY, z: scaleZ }, rotateDeg: { x: rotateX, y: rotateY, z: rotateZ }, moveMm: { x: moveX, y: moveY, z: moveZ } })}>{busy ? <LoaderCircle size={16} className="spin" /> : <Pencil size={16} />} Применить</button></div>
      </div>
    </div>
  )
}
