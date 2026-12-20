import { useEffect, useMemo, useState } from 'react'
import {
  AlertCircle, CheckCircle2, ChevronLeft, Clock3, FileCode2, Layers3, LoaderCircle, Pause, Play,
  RefreshCw, Scale, ShieldCheck, Sparkles, SquareArrowOutUpRight, Trash2, X
} from 'lucide-react'
import type { BootstrapData, GcodeOptimizationResult, GcodePreview, ProjectState, SliceRecord } from '../../../shared/types'
import { formatDate, formatDuration, formatGrams, formatNumber, featureLabel, validationTone } from '../lib/format'
import { GcodeViewer3D } from './GcodeViewer3D'

interface GCodeViewProps {
  data: BootstrapData
  project: ProjectState
  onProject: (project: ProjectState) => void
  onBootstrap: (data: BootstrapData) => void
  onPrepare: () => void
  notify: (tone: 'success' | 'error' | 'info', text: string) => void
  busy: boolean
}

export function GCodeView({ data, project, onProject, onBootstrap, onPrepare, notify, busy }: GCodeViewProps) {
  const sorted = useMemo(() => [...project.slices].sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [project.slices])
  const [selectedId, setSelectedId] = useState<string | null>(sorted[0]?.id ?? null)
  const slice = sorted.find((s) => s.id === selectedId) ?? sorted[0] ?? null
  const [preview, setPreview] = useState<GcodePreview | null>(null)
  const [layerIndex, setLayerIndex] = useState(0)
  const [loading, setLoading] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [validating, setValidating] = useState(false)
  const [optimizing, setOptimizing] = useState(false)
  const [optimization, setOptimization] = useState<GcodeOptimizationResult | null>(null)
  const [amsMapping, setAmsMapping] = useState<Array<number | null>>([])
  const [savingAmsMapping, setSavingAmsMapping] = useState(false)
  const [flushOpen, setFlushOpen] = useState(false)
  const [flushRows, setFlushRows] = useState<string[][]>([])
  const [flushMultiplier, setFlushMultiplier] = useState('1')
  const [savingFlush, setSavingFlush] = useState(false)

  useEffect(() => {
    if (!selectedId && sorted[0]) setSelectedId(sorted[0].id)
  }, [sorted, selectedId])

  useEffect(() => {
    if (!slice?.gcodePath) { setPreview(null); return }
    let canceled = false
    setLoading(true)
    window.api.getGcodePreview(slice.id).then((data) => {
      if (canceled) return
      setPreview(data)
      setLayerIndex(Math.max(0, data.layers.length - 1))
      setLoading(false)
    }).catch((error) => {
      if (!canceled) {
        setPreview(null)
        setLoading(false)
        notify('error', error instanceof Error ? error.message : String(error))
      }
    })
    return () => { canceled = true }
  }, [slice?.id, slice?.gcodePath])

  useEffect(() => {
    if (!playing || !preview) return
    const timer = setInterval(() => {
      setLayerIndex((current) => {
        if (current >= preview.layers.length - 1) { setPlaying(false); return current }
        return current + 1
      })
    }, 380)
    return () => clearInterval(timer)
  }, [playing, preview])

  const validation = slice?.validation
  const device = data.devices.find((item) => item.id === (slice?.deviceId ?? project.deviceId)) ?? data.devices.find((item) => item.id === project.deviceId)
  const loadedAmsSlots = (device?.slots ?? []).filter((slot) => slot.source === 'ams' && slot.status === 'loaded' && (!slice || slot.materialId === slice.materialId))
  const amsOverrideKey = slice?.amsMappingOverride?.join(',') ?? ''

  useEffect(() => {
    if (!slice?.materialColors || slice.materialColors.length < 2) { setAmsMapping([]); return }
    const auto = slice.materialColors.map((color) => {
      const slot = (device?.slots ?? []).find((item) => item.source === 'ams' && item.status === 'loaded' && item.materialId === slice.materialId && item.color?.toLowerCase() === color.toLowerCase())
      return slot ? slot.index : null
    })
    setAmsMapping(slice.amsMappingOverride?.length ? slice.amsMappingOverride.map((value) => (Number.isInteger(value) ? value : null)) : auto)
  }, [slice?.id, amsOverrideKey])

  const layer = preview?.layers[layerIndex]
  const tone = validationTone(validation?.status ?? slice?.status)

  async function optimize(apply = false): Promise<void> {
    if (!slice) return
    setOptimizing(true)
    const result = await window.api.optimizeSlice(slice.id, apply)
    setOptimizing(false)
    if (result.ok && result.data) {
      setOptimization(result.data)
      if (apply) {
        notify('success', 'Оптимизированный G-code применён. Старый сохранён как .before-optimize.gcode.')
        await validateAgain()
      } else if (result.data.changedMoves === 0) notify('info', 'Оптимизация не нужна: проблемных слоёв и потоков нет.')
    } else notify('error', result.error ?? 'Не удалось оптимизировать G-code.')
  }

  async function applySmartSettings(): Promise<void> {
    const result = await window.api.applySmartSettings()
    if (result.ok && result.data) {
      onProject(result.data)
      notify('success', 'Умные настройки применены. Переслайсьте G-code, чтобы увидеть новый прогноз.')
    } else notify('error', result.error ?? 'Не удалось применить умные настройки.')
  }

  async function validateAgain(): Promise<void> {
    if (!slice) return
    setValidating(true)
    const result = await window.api.validateSlice(slice.id)
    setValidating(false)
    if (result.ok) notify('success', 'G-code проверен повторно.')
    else notify('error', result.error ?? 'Не удалось проверить G-code.')
  }

  async function applyAmsMapping(): Promise<void> {
    if (!slice) return
    if (amsMapping.some((value) => value === null)) {
      notify('error', 'Выберите слот AMS для каждого цвета слайса.')
      return
    }
    setSavingAmsMapping(true)
    const result = await window.api.setAmsMapping(slice.id, amsMapping as number[])
    setSavingAmsMapping(false)
    if (!result.ok || !result.data) {
      notify('error', result.error ?? 'Не удалось сохранить сопоставление цветов и слотов AMS.')
      return
    }
    onProject(result.data.project)
    notify('success', 'Сопоставление цветов со слотами AMS сохранено. Задание на печать обновлено.')
  }

  function openFlushDialog(): void {
    if (!slice?.purgeMatrix) return
    setFlushRows(slice.purgeMatrix.volumes.map((row) => row.map((value) => String(value))))
    setFlushMultiplier(String(slice.settings.flushMultiplier ?? device?.settings.flushMultiplier ?? 1))
    setFlushOpen(true)
  }

  function resetFlushDialog(): void {
    if (!slice?.purgeMatrix) return
    setFlushRows(slice.purgeMatrix.volumes.map((row) => row.map((value) => String(value))))
    setFlushMultiplier(String(slice.settings.flushMultiplier ?? device?.settings.flushMultiplier ?? 1))
  }

  async function saveFlush(): Promise<void> {
    if (!slice?.purgeMatrix || !device) return
    const size = slice.purgeMatrix.size
    const matrix: number[] = []
    for (let row = 0; row < size; row += 1) {
      for (let column = 0; column < size; column += 1) {
        const value = Number(flushRows[row]?.[column])
        if (!Number.isFinite(value) || value < 0 || value > 2000) {
          notify('error', `Объём очистки T${row + 1} → T${column + 1}: введите число от 0 до 2000 мм³.`)
          return
        }
        matrix.push(Math.round(value))
      }
    }
    const multiplier = Number(flushMultiplier)
    if (!Number.isFinite(multiplier) || multiplier < 0 || multiplier > 3) {
      notify('error', 'Множитель очистки должен быть от 0 до 3.')
      return
    }
    setSavingFlush(true)
    const result = await window.api.updateDeviceSettings(device.id, {
      ...device.settings,
      flushVolumesMatrix: matrix,
      flushMultiplier: multiplier
    })
    setSavingFlush(false)
    if (!result.ok || !result.data) {
      notify('error', result.error ?? 'Не удалось сохранить объёмы очистки.')
      return
    }
    onBootstrap(result.data)
    setFlushOpen(false)
    notify('success', 'Объёмы очистки сохранены. Переслайсьте модель, чтобы они попали в G-code.')
  }

  async function deleteCurrentSlice(id: string): Promise<void> {
    const target = project.slices.find((item) => item.id === id)
    if (!target) return
    const message = `Удалить слайс ${formatDate(target.createdAt)}? G-code, статистика и связанные задания будут удалены; активную печать удалить нельзя.`
    if (!window.confirm(message)) return
    const result = await window.api.deleteSlice(id)
    if (!result.ok || !result.data) {
      notify('error', result.error ?? 'Не удалось удалить слайс.')
      return
    }
    onProject(result.data)
    setSelectedId(null)
    notify('success', 'Слайс удалён.')
  }

  if (!slice) {
    return (
      <main className="page-view gcode-page">
        <header className="page-header">
          <div><h1>G-code</h1><p>Слои, траектории и реальная проверка подготовки</p></div>
          <div className="page-actions"><button className="primary-button" onClick={onPrepare} disabled={busy}><Sparkles size={16} /> {busy ? 'Подготовка…' : 'Подготовить G-code'}</button></div>
        </header>
        <div className="empty-gcode">
          <span className="empty-gcode-art"><FileCode2 size={40} /></span>
          <h2>G-code ещё не создан</h2>
          <p>Выполните слайсинг через AI-технолога или кнопку подготовки. Здесь появятся реальные слои, траектории, время и расход материала.</p>
          <button className="primary-button" onClick={onPrepare} disabled={busy}><Sparkles size={16} /> Подготовить модель</button>
        </div>
      </main>
    )
  }

  return (
    <main className="page-view gcode-page">
      <header className="page-header">
        <div><h1>G-code</h1><p>Траектории из OrcaSlicer и проверка перед печатью</p></div>
        <div className="page-actions">
          <button className="secondary-button" onClick={() => void window.api.openGcode(slice.id)}><SquareArrowOutUpRight size={16} /> Открыть в OrcaSlicer</button>
          <button className="primary-button" onClick={onPrepare} disabled={busy}><RefreshCw size={16} /> Переслайсить</button>
        </div>
      </header>

      <div className="gcode-layout">
        <aside className="slice-list-panel">
          <div className="side-panel-head"><span>Слайсы проекта</span><span>{sorted.length}</span></div>
          {sorted.map((item) => (
            <div className="slice-item-wrap" key={item.id}>
              <button className={`slice-item ${item.id === slice.id ? 'active' : ''}`} onClick={() => setSelectedId(item.id)}>
                <span className={`slice-status-dot ${item.status}`} />
                <span><strong>{formatDate(item.createdAt)}</strong><small>{item.stats ? `${formatDuration(item.stats.timeSeconds)} · ${formatGrams(item.stats.weightGrams)}` : item.status === 'failed' ? 'Ошибка' : 'Нет статистики'}</small></span>
                {item.id === slice.id && <ChevronLeft size={14} className="slice-chevron" />}
              </button>
              <button className="slice-item-delete" onClick={() => void deleteCurrentSlice(item.id)} title="Удалить слайс" aria-label="Удалить слайс"><Trash2 size={12} /></button>
            </div>
          ))}
          <div className="slice-list-note">Каждый запуск OrcaSlicer сохраняется отдельно.</div>
        </aside>

        <section className="gcode-center">
          <div className="gcode-viewer-head">
            <div>
              <span className="eyebrow">Слой {layerIndex + 1} из {preview?.layers.length ?? '—'}</span>
              <h2>Z = {formatNumber(layer?.z ?? 0, 2)} мм</h2>
            </div>
            <div className="layer-play">
              <button className="icon-button" onClick={() => setPlaying((v) => !v)} title={playing ? 'Пауза' : 'Проиграть слои'}>{playing ? <Pause size={16} /> : <Play size={16} />}</button>
              <button className="icon-button" onClick={() => setLayerIndex(0)} title="Первый слой"><ChevronLeft size={16} /></button>
              <button className="icon-button" onClick={() => setLayerIndex(Math.max(0, (preview?.layers.length ?? 1) - 1))} title="Последний слой"><Layers3 size={16} /></button>
            </div>
          </div>
          {loading ? <div className="gcode-loading"><LoaderCircle size={24} className="spin" /> Разбираю G-code…</div> : <GcodeViewer3D preview={preview} layerIndex={layerIndex} />}
          <div className="layer-slider-wrap">
            <input type="range" min={0} max={Math.max(0, (preview?.layers.length ?? 1) - 1)} value={layerIndex} onChange={(e) => { setPlaying(false); setLayerIndex(Number(e.target.value)) }} />
            <div className="layer-slider-labels"><span>слой 1</span><span>{preview?.segmentCount ? `${preview.segmentCount.toLocaleString('ru-RU')} сегментов` : '—'}</span><span>слой {preview?.layers.length ?? 0}</span></div>
          </div>
          {preview?.parserLimitations.length ? <div className="parser-note"><AlertCircle size={14} /> {preview.parserLimitations.join(' ')}</div> : null}
          <div className="feature-legend">
            {preview && preview.filamentColors && preview.filamentColors.length > 1
              ? preview.filamentColors.map((color, index) => (
                  <span key={`filament-${index}`}><i style={{ background: color }} /> Филамент {index + 1} <small>{(preview.filamentSegments?.[index] ?? 0).toLocaleString('ru-RU')}</small></span>
                ))
              : preview && Object.entries(preview.featureTotals).map(([name, item]) => (
                  <span key={name}><i style={{ background: item.color }} /> {featureLabel(name)} <small>{item.segments.toLocaleString('ru-RU')}</small></span>
                ))}
          </div>
        </section>

        <aside className="gcode-stats-panel">
          <div className={`validation-hero ${tone}`}>
            {tone === 'good' ? <CheckCircle2 size={23} /> : tone === 'bad' ? <AlertCircle size={23} /> : <ShieldCheck size={23} />}
            <div><span>Проверка G-code</span><strong>{validation ? (validation.status === 'valid' ? 'Ошибок не найдено' : validation.status === 'warning' ? 'Есть предупреждения' : 'Есть ошибки') : 'Не выполнялась'}</strong></div>
          </div>
          {validation?.smart && (
            <div className="stat-card smart-analysis-card">
              <span className="stat-card-title">Умный анализ качества</span>
              <div className="smart-score"><strong>{validation.smart.score}</strong><span>/100</span><div><b>{validation.smart.score >= 80 ? 'Хорошо' : validation.smart.score >= 55 ? 'Есть риск' : 'Плохо'}</b><small>оценка G-code</small></div></div>
              <div className="smart-metrics">
                <div><span>Мин. слой</span><b>{validation.smart.minLayerTime} с</b></div>
                <div><span>Пик потока</span><b>{validation.smart.maxFlowMm3S} мм³/с</b></div>
                <div><span>Холодных слоёв</span><b>{validation.smart.coldLayers}</b></div>
                <div><span>Поддержки</span><b>{validation.smart.supportMoves}</b></div>
              </div>
              {validation.smart.layers.length > 0 && (
                <div className="smart-layer-strip" title="Карта риска по слоям">
                  {validation.smart.layers.map((item) => (
                    <span key={item.index} className={item.risk} title={`Слой ${item.index + 1} · Z ${item.z.toFixed(1)} мм · ${item.timeSeconds.toFixed(1)} с`} />
                  ))}
                </div>
              )}
              {validation.smart.recommendations.length > 0 ? (
                <div className="smart-recommendations">
                  {validation.smart.recommendations.map((text) => <p key={text}>{text}</p>)}
                </div>
              ) : <p className="smart-ok">Критичных проблем не найдено.</p>}
              <button className="secondary-button smart-apply" onClick={() => void applySmartSettings()}><Sparkles size={14} /> Применить умные настройки</button>
              <button className="secondary-button smart-apply" onClick={() => void optimize(false)} disabled={optimizing}>{optimizing ? <LoaderCircle size={14} className="spin" /> : <RefreshCw size={14} />} Оптимизировать G-code</button>
              {optimization && (
                <div className="smart-optimization">
                  <strong>Изменено слоёв: {optimization.changedLayers}, перемещений: {optimization.changedMoves}</strong>
                  <span>Оценка: {optimization.before?.score ?? '—'} → {optimization.after?.score ?? '—'}</span>
                  <span>Поток: {optimization.before?.maxFlowMm3S ?? '—'} → {optimization.after?.maxFlowMm3S ?? '—'} мм³/с</span>
                  {!optimization.applied && optimization.changedMoves > 0 && (
                    <button className="primary-button" onClick={() => void optimize(true)}>Применить оптимизацию</button>
                  )}
                  {optimization.applied && <span className="smart-ok">Оптимизация применена.</span>}
                </div>
              )}
            </div>
          )}
          <div className="stat-card">
            <span className="stat-card-title">Прогноз OrcaSlicer</span>
            <div className="big-stat"><Clock3 size={19} /><div><strong>{formatDuration(slice.stats?.timeSeconds)}</strong><span>время печати</span></div></div>
            <div className="stat-pair"><div><Scale size={15} /><strong>{formatGrams(slice.stats?.weightGrams)}</strong><span>материал</span></div><div><Layers3 size={15} /><strong>{slice.stats?.layerCount ?? '—'}</strong><span>слоёв</span></div></div>
            <span className="data-source">расчёт OrcaSlicer по G-code</span>
          </div>
          <div className="stat-card">
            <span className="stat-card-title">Параметры</span>
            <div className="param-row"><span>Слой</span><strong>{slice.settings.layerHeight.toFixed(2)} мм</strong></div>
            <div className="param-row"><span>Заполнение</span><strong>{slice.settings.infillPercent}%</strong></div>
            <div className="param-row"><span>Стенки</span><strong>{slice.settings.walls}</strong></div>
            <div className="param-row"><span>Поддержки</span><strong>{slice.settings.supports === 'off' ? 'выкл.' : slice.settings.supports === 'tree' ? 'tree' : 'обычные'}</strong></div>
            <div className="param-row"><span>Средняя скорость</span><strong>{slice.settings.speedMmS} мм/с</strong></div>
            {slice.settings.outerWallSpeed != null && <div className="param-row"><span>Внешняя стенка</span><strong>{slice.settings.outerWallSpeed} мм/с</strong></div>}
            {slice.settings.infillSpeed != null && <div className="param-row"><span>Заполнение</span><strong>{slice.settings.infillSpeed} мм/с</strong></div>}
          </div>
          {slice.settingsVerification && slice.settingsVerification.length > 0 && (
            <div className={`stat-card settings-verification ${slice.settingsVerification.some((item) => !item.applied) ? 'warning' : 'confirmed'}`}>
              <span className="stat-card-title">Применение в Orca</span>
              <div className="settings-verification-line">
                {slice.settingsVerification.some((item) => !item.applied) ? <AlertCircle size={14} /> : <CheckCircle2 size={14} />}
                <strong>{slice.settingsVerification.filter((item) => item.applied).length} из {slice.settingsVerification.length} параметров подтверждены</strong>
              </div>
              {slice.settingsVerification.filter((item) => !item.applied).slice(0, 4).map((item) => (
                <div className="settings-verification-row" key={item.key}>
                  <span>{item.key}</span><small>ожидалось {String(item.requested)}, получено {String(item.actual)}</small>
                </div>
              ))}
            </div>
          )}
          {slice.purgeMatrix && (
            <div className="stat-card purge-card">
              <span className="stat-card-title">Прочистка при смене филамента</span>
              <table className="purge-table">
                <thead>
                  <tr><th>из \ в</th>{Array.from({ length: slice.purgeMatrix.size }, (_, index) => <th key={index}>T{index + 1}</th>)}</tr>
                </thead>
                <tbody>
                  {slice.purgeMatrix.volumes.map((row, rowIndex) => (
                    <tr key={rowIndex}>
                      <th>T{rowIndex + 1}</th>
                      {row.map((value, columnIndex) => <td key={columnIndex}>{value === 0 ? '—' : value}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
              <span className="data-source">матрица OrcaSlicer, мм³; всего {slice.purgeMatrix.totalMm3.toLocaleString('ru-RU')} мм³</span>
              {slice.materialColors && slice.materialColors.length > 1 && (
                <div className="purge-summary">
                  <div className="param-row"><span>Филаментов</span><strong>{slice.materialColors.length}</strong></div>
                  <div className="param-row"><span>Цвета</span><strong>{slice.materialColors.map((color) => <i className="color-dot" key={color} style={{ background: color }} />)}</strong></div>
                  {slice.stats?.features['Prime tower'] && <div className="param-row"><span>Prime tower</span><strong>{Math.round(slice.stats.features['Prime tower'].volume).toLocaleString('ru-RU')} мм³</strong></div>}
                </div>
              )}
              <button className="secondary-button small" onClick={openFlushDialog}>Настроить объёмы очистки…</button>
            </div>
          )}
          {slice.materialColors && slice.materialColors.length > 1 && (
            <div className="stat-card">
              <span className="stat-card-title">Цвета модели → слоты AMS</span>
              {slice.materialColors.map((color, index) => (
                <label className="param-row" key={`${color}-${index}`}>
                  <span><i className="color-dot" style={{ background: color }} /> {color}</span>
                  <select
                    value={amsMapping[index] ?? ''}
                    onChange={(event) => setAmsMapping((current) => current.map((value, itemIndex) => itemIndex === index ? (event.target.value === '' ? null : Number(event.target.value)) : value))}
                  >
                    <option value="">— слот не выбран —</option>
                    {loadedAmsSlots.map((slot) => (
                      <option key={slot.index} value={slot.index}>Слот {slot.index + 1} · {slot.type ?? '?'} · {slot.colorName ?? slot.color ?? ''}</option>
                    ))}
                  </select>
                </label>
              ))}
              <button className="secondary-button small" onClick={() => void applyAmsMapping()} disabled={savingAmsMapping || loadedAmsSlots.length === 0}>
                {savingAmsMapping ? 'Сохранение…' : 'Сохранить сопоставление'}
              </button>
              <span className="data-source">
                Автоподбор идёт по точному совпадению цвета. Если цвета AMS не совпали — выберите слот вручную. Меняется только задание печати, G-code не переслайсивается.
              </span>
            </div>
          )}
          {validation?.issues.length ? (
            <div className="stat-card issues-card">
              <span className="stat-card-title">Замечания</span>
              {validation.issues.map((issue) => (
                <div className={`gcode-issue ${issue.severity}`} key={issue.code}><strong>{issue.title}</strong><span>{issue.description}</span></div>
              ))}
            </div>
          ) : null}
          <button className="secondary-button wide" onClick={validateAgain} disabled={validating}>{validating ? <LoaderCircle size={16} className="spin" /> : <ShieldCheck size={16} />} Проверить заново</button>
        </aside>
      </div>
      {flushOpen && slice.purgeMatrix && (
        <div className="settings-dialog-overlay" role="dialog" aria-modal="true" aria-label="Объёмы очистки при смене филамента">
          <div className="settings-dialog" style={{ maxWidth: 560 }}>
            <header className="settings-dialog-head">
              <div className="settings-dialog-title"><div><h2>Объёмы очистки при смене филамента</h2></div></div>
              <button className="icon-button" onClick={() => setFlushOpen(false)} title="Закрыть"><X size={17} /></button>
            </header>
            <div className="settings-dialog-body">
              <p className="settings-dialog-note">OrcaSlicer пересчитывает объёмы очистки при каждой смене филамента. Числа — мм³ для пары «из → в». Множитель умножает всю таблицу.</p>
              <table className="purge-table">
                <thead>
                  <tr>
                    <th>из \ в</th>
                    {flushRows.map((_, index) => (
                      <th key={index}><i className="color-dot" style={{ background: slice.materialColors?.[index] ?? '#999' }} /> T{index + 1}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {flushRows.map((row, rowIndex) => (
                    <tr key={rowIndex}>
                      <th>T{rowIndex + 1}</th>
                      {row.map((value, columnIndex) => (
                        <td key={columnIndex}>
                          {rowIndex === columnIndex ? <span>—</span> : (
                            <input
                              type="number"
                              min={0}
                              max={2000}
                              step={1}
                              value={value}
                              style={{ width: 72 }}
                              onChange={(event) => setFlushRows((current) => current.map((line, lineIndex) => lineIndex === rowIndex ? line.map((cell, cellIndex) => cellIndex === columnIndex ? event.target.value : cell) : line))}
                            />
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              <label className="field-label">Множитель
                <input type="number" min={0} max={3} step={0.05} value={flushMultiplier} onChange={(event) => setFlushMultiplier(event.target.value)} />
              </label>
              <p className="settings-dialog-note">Множитель должен находиться в диапазоне [0, 3].</p>
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                <button className="secondary-button" onClick={resetFlushDialog} disabled={savingFlush}>Сбросить правки</button>
                <button className="primary-button" onClick={() => void saveFlush()} disabled={savingFlush}>{savingFlush ? 'Сохранение…' : 'OK'}</button>
                <button className="secondary-button" onClick={() => setFlushOpen(false)} disabled={savingFlush}>Отмена</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </main>
  )
}
