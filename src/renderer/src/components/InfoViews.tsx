import { useEffect, useState } from 'react'
import {
  Archive, Box, CheckCircle2, Download, ExternalLink, Info, Layers3, LoaderCircle, RefreshCw, RotateCcw, Send, ShieldCheck,
  SlidersHorizontal, Star, Wrench, X
} from 'lucide-react'
import type { BootstrapData, CalibrationKind, PendingMaintenanceRecord, ProjectState, UpdateStatus } from '../../../shared/types'
import type { AppView } from './Sidebar'
import telegramQr from '../assets/telegram-qr-clean.png'
import bambuQr from '../assets/bambu-qr-styled.png'
import githubMark from '../assets/github-mark.png'

export function CalibrationView({ data, project, onProject, onBootstrap, notify, onNavigate }: {
  data: BootstrapData
  project: ProjectState
  onProject: (project: ProjectState) => void
  onBootstrap: (data: BootstrapData) => void
  notify: (tone: 'success' | 'error' | 'info', text: string) => void
  onNavigate: (view: AppView) => void
}) {
  const [kind, setKind] = useState<CalibrationKind>('flow')
  const [value, setValue] = useState('')
  const [note, setNote] = useState('')
  const [flowChoice, setFlowChoice] = useState<number | null>(null)
  const [printing, setPrinting] = useState(false)
  const [supportBusy, setSupportBusy] = useState(false)
  const [supportDialog, setSupportDialog] = useState(false)
  const [objectTest, setObjectTest] = useState<{ kind: 'support_top_z' | 'bridge_flow'; values: number[] } | null>(null)
  const [objectValue, setObjectValue] = useState<number | null>(null)
  const [objectBusy, setObjectBusy] = useState('')
  const [confirmObjectTest, setConfirmObjectTest] = useState<'support_top_z' | 'bridge_flow' | null>(null)
  const [confirmPrint, setConfirmPrint] = useState<CalibrationKind | null>(null)
  const [printed, setPrinted] = useState(false)
  const [temperatures, setTemperatures] = useState<number[]>([])
  const [temperatureChoice, setTemperatureChoice] = useState<number | null>(null)
  const [paValues, setPaValues] = useState<number[]>([])
  const [paChoice, setPaChoice] = useState<number | null>(null)
  const [retractionValues, setRetractionValues] = useState<number[]>([])
  const [retractionChoice, setRetractionChoice] = useState<number | null>(null)
  const [volumetricValues, setVolumetricValues] = useState<number[]>([])
  const [volumetricChoice, setVolumetricChoice] = useState<number | null>(null)
  const [calibrationDeviceId, setCalibrationDeviceId] = useState(project.deviceId ?? '')
  const [calibrationSlotId, setCalibrationSlotId] = useState('')
  const onlineDevices = data.devices.filter((device) => device.connection === 'online')
  const calibrationDevice = data.devices.find((device) => device.id === calibrationDeviceId)
  const loadedSlots = (calibrationDevice?.slots ?? []).filter((slot) => slot.status === 'loaded' && Boolean(slot.materialId))
  const amsSlots = loadedSlots.filter((slot) => slot.source === 'ams')
  // With AMS installed the A1 still reports a stale "vt_tray" external spool in
  // telemetry; show only real AMS slots. External is a fallback for AMS-less setups.
  const calibrationSlots = (amsSlots.length > 0 ? amsSlots : loadedSlots)
    .map((slot) => {
      const item = data.materials.find((material) => material.id === slot.materialId)
      const materialName = item?.name ?? slot.type ?? 'Материал'
      const type = item?.type ?? slot.type ?? ''
      const color = slot.colorName ?? slot.color ?? ''
      return {
        id: slot.id,
        materialId: slot.materialId as string,
        label: `${slot.label || `Слот ${slot.index + 1}`} · ${materialName}${type ? ` · ${type}` : ''}${color ? ` · ${color}` : ''}`
      }
    })
  const calibrationMaterialId = calibrationSlots.find((slot) => slot.id === calibrationSlotId)?.materialId ?? project.materialId

  useEffect(() => {
    if (calibrationSlots.some((slot) => slot.id === calibrationSlotId)) return
    const matching = calibrationSlots.find((slot) => slot.materialId === project.materialId) ?? calibrationSlots[0]
    setCalibrationSlotId(matching?.id ?? '')
  }, [project.materialId, calibrationDeviceId, calibrationSlots.map((slot) => slot.id).join(',')])

  useEffect(() => {
    const online = data.devices.filter((device) => device.connection === 'online')
    if (!online.some((device) => device.id === calibrationDeviceId)) setCalibrationDeviceId(online[0]?.id ?? '')
  }, [data.devices, project.deviceId])
  const [applying, setApplying] = useState(false)
  const [pending, setPending] = useState<PendingMaintenanceRecord | null>(null)
  const [confirming, setConfirming] = useState(false)

  const currentValue = kind === 'flow' ? project.settings.flowRatio
    : kind === 'pressure_advance' ? project.settings.pressureAdvance
      : kind === 'temperature' ? project.settings.nozzleTemp
        : kind === 'retraction' ? project.settings.retractionLength
          : project.settings.maxVolumetricSpeed
  const material = data.materials.find((item) => item.id === project.materialId)
  const temperatureStart = Math.round(material?.nozzleMax ?? 230)
  const temperatureEnd = Math.round(material?.nozzleMin ?? 190)
  const temperatureZones = Array.from(
    { length: Math.max(1, Math.floor((temperatureStart - temperatureEnd) / 5) + 1) },
    (_value, index) => temperatureStart - index * 5
  )
  const temperatureOptions = temperatures.length > 0 ? temperatures : temperatureZones
  const activePrinter = data.printers.find((printer) => printer.id === project.printerId)
  const bowden = (project.settings.extruderType ?? activePrinter?.extruderType ?? 'direct') === 'bowden'
  const pressureAdvanceOptions = paValues.length > 0
    ? paValues
    : Array.from({ length: 16 }, (_value, index) => Number(((bowden ? 0.1 : 0.005) + index * (bowden ? 0.06 : 0.005)).toFixed(bowden ? 2 : 3)))
  const retractionStart = bowden ? 1 : 0.2
  const retractionStep = bowden ? 0.5 : 0.1
  const retractionOptions = retractionValues.length > 0
    ? retractionValues
    : Array.from({ length: 9 }, (_value, index) => Number((retractionStart + index * retractionStep).toFixed(2)))
  const nozzle = project.settings.nozzleDiameter || 0.4
  const volumetricStart = Math.max(2, Math.round(5 * Math.pow(nozzle / 0.4, 1.5)))
  const volumetricEnd = volumetricStart * 4
  const volumetricOptions = volumetricValues.length > 0
    ? volumetricValues
    : Array.from({ length: 8 }, (_value, index) => Math.round(volumetricStart + (volumetricEnd - volumetricStart) * index / 7))
  const calibrationSource = kind === 'flow'
    ? 'https://github.com/OrcaSlicer/OrcaSlicer/wiki/flow_ratio_calib'
    : kind === 'pressure_advance'
      ? 'https://github.com/OrcaSlicer/OrcaSlicer/wiki/pressure_advance_calib'
      : kind === 'temperature'
        ? 'https://github.com/OrcaSlicer/OrcaSlicer/wiki/temp_calib'
        : kind === 'max_volumetric'
          ? 'https://github.com/OrcaSlicer/OrcaSlicer/wiki/volumetric_speed_calib'
          : 'https://github.com/OrcaSlicer/OrcaSlicer/wiki/retraction_calib'
  const calibrationHint = kind === 'flow'
    ? 'Напечатайте тест. На блоках выжжены номера от +20 до −20. Выберите блок с самой ровной верхней поверхностью — Flow Ratio рассчитается сам.'
    : kind === 'temperature'
      ? `Напечатайте башню. Снизу вверх: ${temperatureZones.map((value, index) => `${index + 1}=${value}`).join(', ')} °C. На подложке спереди печатаются эти же температуры. На родной башне Orca тоже есть выгравированные цифры, но они для диапазона 230–190; если диапазон обрезан под ваш пластик, ориентируйтесь на легенду и кнопки.`
      : kind === 'pressure_advance'
        ? `Напечатайте паттерн. Внешняя рамка — не линия теста, её не считай. Внутри 16 галочек. Найди отдельный маленький квадратик сбоку: со стороны квадратика начинается 80; самая дальняя от него галочка — 5. Считай 16 галочек от дальней к квадратику: ${pressureAdvanceOptions.map((value) => `${Math.round(value * 1000)}=${value.toFixed(3)}`).join(', ')}.`
        : kind === 'retraction'
          ? `Напечатайте башню. Номера зон 1…${retractionOptions.length} напечатаны на подложке спереди. Снизу вверх: ${retractionOptions.map((value, index) => `${index + 1}=${value.toFixed(1)}`).join(', ')} мм. Выберите зону с минимумом паутины.`
          : `Напечатайте башню. Номера зон 1…${volumetricOptions.length} напечатаны на подложке спереди. Снизу вверх: ${volumetricOptions.map((value, index) => `${index + 1}=${value}`).join(', ')} мм³/с. Выберите номер, где поверхность ещё глянцевая.`

  async function runObjectTest(kind: 'support_top_z' | 'bridge_flow'): Promise<void> {
    if (!calibrationDeviceId) { notify('error', 'Выберите принтер для теста.'); return }
    setConfirmObjectTest(null)
    setObjectBusy(kind)
    const result = await window.api.printObjectTest(kind, calibrationDeviceId, calibrationMaterialId)
    setObjectBusy('')
    if (result.ok && result.data) {
      setObjectTest({ kind, values: result.data.values })
      setObjectValue(null)
      notify('success', `Тест отправлен на печать: ${result.data.remoteName}.`)
    } else notify('error', result.error ?? 'Не удалось отправить тест.')
  }

  async function applyObjectValue(): Promise<void> {
    if (!objectTest || objectValue == null) return
    const patch = objectTest.kind === 'support_top_z'
      ? { supportTopZDistance: objectValue }
      : { bridgeFlow: objectValue }
    const result = await window.api.updatePrintSettings(patch)
    if (result.ok && result.data) {
      onProject(result.data)
      notify('success', objectTest.kind === 'support_top_z' ? `Support Top Z: ${objectValue} мм сохранён.` : `Bridge Flow: ${objectValue} сохранён.`)
      setObjectTest(null)
      setObjectValue(null)
    } else notify('error', result.error ?? 'Не удалось сохранить значение.')
  }

  async function prepareSupportTest(variant: 'quick' | 'full'): Promise<void> {
    setSupportBusy(true)
    const result = await window.api.prepareSupportTest(variant)
    setSupportBusy(false)
    if (result.ok && result.data) {
      onProject(result.data)
      setSupportDialog(false)
      notify('success', variant === 'quick' ? 'Быстрый тест поддержек добавлен в проект.' : 'Полный тест поддержек добавлен в проект.')
      onNavigate('models')
    } else notify('error', result.error ?? 'Не удалось добавить тест поддержек.')
  }

  async function openTest(): Promise<void> {
    const result = await window.api.openCalibrationTest(kind)
    if (result.ok) notify('info', 'Тест открыт в OrcaSlicer. Нажмите «Печать» — и возвращайтесь с фото.')
    else notify('error', result.error ?? 'Не удалось открыть тест в OrcaSlicer.')
  }

  async function printFlow(): Promise<void> {
    setPrinting(true)
    try {
      const result = await window.api.printFlowCalibration(calibrationDeviceId || undefined, calibrationMaterialId)
      if (!result.ok || !result.data) { notify('error', result.error ?? 'Не удалось отправить тест на печать.'); return }
      setPrinted(true)
      notify('success', `Тест отправлен: ${result.data.blocks.length} блоков, ${result.data.layerHeight} мм слой.`)
    } finally {
      setPrinting(false)
    }
  }

  async function printTemperature(): Promise<void> {
    setPrinting(true)
    try {
      const result = await window.api.printTemperatureCalibration(calibrationDeviceId || undefined, calibrationMaterialId)
      if (!result.ok || !result.data) { notify('error', result.error ?? 'Не удалось отправить температурный тест.'); return }
      setTemperatures(result.data.temperatures)
      setPrinted(true)
      notify('success', `Температурный тест отправлен: ${result.data.temperatures.length} зон.`)
    } finally {
      setPrinting(false)
    }
  }

  async function printVolumetric(): Promise<void> {
    setPrinting(true)
    try {
      const result = await window.api.printVolumetricCalibration(calibrationDeviceId || undefined, calibrationMaterialId)
      if (!result.ok || !result.data) { notify('error', result.error ?? 'Не удалось отправить тест Max Volumetric.'); return }
      setVolumetricValues(result.data.values)
      setPrinted(true)
      notify('success', `Тест Max Volumetric отправлен: ${result.data.values.length} зон.`)
    } finally {
      setPrinting(false)
    }
  }

  function pickVolumetric(value: number): void {
    setVolumetricChoice(value)
    setValue(String(value))
    setNote(`Max Volumetric: выбрано ${value} мм³/с`)
  }

  async function printRetraction(): Promise<void> {
    setPrinting(true)
    try {
      const result = await window.api.printRetractionCalibration(calibrationDeviceId || undefined, calibrationMaterialId)
      if (!result.ok || !result.data) { notify('error', result.error ?? 'Не удалось отправить тест Retraction.'); return }
      setRetractionValues(result.data.values)
      setPrinted(true)
      notify('success', `Тест Retraction отправлен: ${result.data.values.length} зон.`)
    } finally {
      setPrinting(false)
    }
  }

  function pickRetraction(value: number): void {
    setRetractionChoice(value)
    setValue(String(value))
    setNote(`Retraction: выбрана длина ${value} мм`)
  }

  async function printPressureAdvance(): Promise<void> {
    setPrinting(true)
    try {
      const result = await window.api.printPressureAdvanceCalibration(calibrationDeviceId || undefined, calibrationMaterialId)
      if (!result.ok || !result.data) { notify('error', result.error ?? 'Не удалось отправить тест Pressure Advance.'); return }
      setPaValues(result.data.values)
      setPrinted(true)
      notify('success', `Тест Pressure Advance отправлен: ${result.data.values.length} линий.`)
    } finally {
      setPrinting(false)
    }
  }

  function pickPressureAdvance(value: number): void {
    setPaChoice(value)
    setValue(String(value))
    setNote(`Pressure Advance: выбрана линия ${value}`)
  }

  function pickTemperature(temperature: number): void {
    setTemperatureChoice(temperature)
    setValue(String(temperature))
    setNote(`Температура: выбран блок ${temperature} °C`)
  }

  function pickFlowBlock(modifier: number): void {
    const base = project.settings.flowRatio ?? 1
    setFlowChoice(modifier)
    setValue((base * (1 + modifier / 100)).toFixed(3))
    setNote(`Flow Ratio: выбран блок ${modifier > 0 ? '+' : ''}${modifier}%`)
  }

  async function applyCalibration(): Promise<void> {
    const numeric = Number(value.replace(',', '.'))
    if (!Number.isFinite(numeric)) {
      notify('error', 'Введите измеренное числовое значение.')
      return
    }
    setApplying(true)
    try {
      const result = await window.api.applyCalibrationResult({ kind, value: numeric, note, deviceId: project.deviceId, materialId: calibrationMaterialId })
      if (!result.ok || !result.data) {
        notify('error', result.error ?? 'Не удалось сохранить калибровку.')
        return
      }
      onProject(result.data.project)
      setPending(result.data.pending)
      setValue('')
      setNote('')
      onBootstrap(await window.api.refreshBootstrap())
      notify('success', `Значение сохранено в проекте. ${result.data.pending ? 'Запись обслуживания ожидает подтверждения.' : 'Запись в историю не создана.'}`)
    } finally {
      setApplying(false)
    }
  }

  async function confirmPending(): Promise<void> {
    if (!pending || !project.deviceId) return
    setConfirming(true)
    try {
      const result = await window.api.confirmMaintenanceRecord(project.deviceId, pending.id)
      if (!result.ok) { notify('error', result.error ?? 'Не удалось подтвердить запись.'); return }
      setPending(null)
      onBootstrap(await window.api.refreshBootstrap())
      notify('success', 'Калибровка записана в техническую историю.')
    } finally {
      setConfirming(false)
    }
  }

  async function runConfirmedPrint(): Promise<void> {
    const target = confirmPrint
    setConfirmPrint(null)
    if (target === 'flow') await printFlow()
    else if (target === 'temperature') await printTemperature()
    else if (target === 'pressure_advance') await printPressureAdvance()
    else if (target === 'retraction') await printRetraction()
    else if (target === 'max_volumetric') await printVolumetric()
  }

  const printTestName = confirmPrint === 'flow' ? 'Flow Ratio'
    : confirmPrint === 'temperature' ? 'Temperature'
      : confirmPrint === 'pressure_advance' ? 'Pressure Advance'
        : confirmPrint === 'retraction' ? 'Retraction'
          : confirmPrint === 'max_volumetric' ? 'Max Volumetric' : ''

  return (
    <main className="page-view">
      <header className="page-header">
        <div><h1>Калибровки</h1><p>Проверка точности и базовые тесты для вашего принтера</p></div>
      </header>
      <div className="calibration-layout">
        <section className="calibration-hero">
          <div className="calibration-illustration"><SlidersHorizontal size={56} strokeWidth={1.2} /><span className="calibration-shadow" /></div>
          <div>
            <span className="eyebrow">Калибровка без чата</span>
            <h2>Откройте тест, напечатайте, выберите блок</h2>
            <p>Приложение подготовит родной тест OrcaSlicer и отправит его на печать. После печати выберите блок, который выглядит лучше всего — значение рассчитается само.</p>
            <div className="calibration-actions">
              {kind === 'flow' && (
                <button className="primary-button" onClick={() => setConfirmPrint('flow')} disabled={printing || onlineDevices.length === 0}>
                  {printing ? <LoaderCircle size={16} className="spin" /> : <Send size={16} />} Напечатать тест
                </button>
              )}
              {kind === 'temperature' && (
                <button className="primary-button" onClick={() => setConfirmPrint('temperature')} disabled={printing || onlineDevices.length === 0}>
                  {printing ? <LoaderCircle size={16} className="spin" /> : <Send size={16} />} Напечатать тест
                </button>
              )}
              {kind === 'pressure_advance' && (
                <button className="primary-button" onClick={() => setConfirmPrint('pressure_advance')} disabled={printing || onlineDevices.length === 0}>
                  {printing ? <LoaderCircle size={16} className="spin" /> : <Send size={16} />} Напечатать тест
                </button>
              )}
              {kind === 'retraction' && (
                <button className="primary-button" onClick={() => setConfirmPrint('retraction')} disabled={printing || onlineDevices.length === 0}>
                  {printing ? <LoaderCircle size={16} className="spin" /> : <Send size={16} />} Напечатать тест
                </button>
              )}
              {kind === 'max_volumetric' && (
                <button className="primary-button" onClick={() => setConfirmPrint('max_volumetric')} disabled={printing || onlineDevices.length === 0}>
                  {printing ? <LoaderCircle size={16} className="spin" /> : <Send size={16} />} Напечатать тест
                </button>
              )}
              {kind !== 'flow' && (
                <button className="secondary-button" onClick={() => void openTest()}><ExternalLink size={16} /> Открыть в Orca</button>
              )}
            </div>
            <div className="calibration-note"><Info size={15} /> {printed ? 'Тест печатается. На блоках выжжены номера — выберите нужный.' : 'Тест родной, качество Orca. На блоках будут выжжены номера.'}</div>
          </div>
        </section>

        <section className="calibration-card calibration-object-tests">
          <div className="calibration-assistant-head">
            <span className="calibration-icon"><Layers3 size={20} /></span>
            <div><h3>Тесты поддержек и мостов</h3><p>Печать нескольких вариантов за один раз, затем выберите лучший.</p></div>
          </div>
          <div className="calibration-object-buttons">
            <button className="secondary-button" onClick={() => setConfirmObjectTest('support_top_z')} disabled={Boolean(objectBusy) || onlineDevices.length === 0}>
              {objectBusy === 'support_top_z' ? <LoaderCircle size={16} className="spin" /> : <Send size={15} />} Support Top Z · 0,10–0,40 мм
            </button>
            <button className="secondary-button" onClick={() => setConfirmObjectTest('bridge_flow')} disabled={Boolean(objectBusy) || onlineDevices.length === 0}>
              {objectBusy === 'bridge_flow' ? <LoaderCircle size={16} className="spin" /> : <Send size={15} />} Bridge Flow · 1,1–1,9
            </button>
          </div>
          {objectTest && (
            <div className="calibration-object-result">
              <span>Какой вариант лучше?</span>
              <div className="flow-blocks">
                {objectTest.values.map((value) => (
                  <button key={value} className={objectValue === value ? 'active' : ''} onClick={() => setObjectValue(value)}>{value}</button>
                ))}
              </div>
              <button className="primary-button" onClick={() => void applyObjectValue()} disabled={objectValue == null}>Сохранить в профиль</button>
            </div>
          )}
        </section>

        <section className="calibration-card calibration-assistant">
          <div className="calibration-assistant-head">
            <span className="calibration-icon"><SlidersHorizontal size={20} /></span>
            <div>
              <h3>Сохранить результат калибровки</h3>
              <p>Один тест — одно значение. Напечатайте тест, посмотрите результат и сохраните его здесь.</p>
            </div>
            {kind !== 'flow' && (
              <button className="secondary-button" onClick={() => void openTest()}><ExternalLink size={14} /> Открыть тест</button>
            )}
            <button className="secondary-button calibration-doc-button" onClick={() => void window.api.openExternal(calibrationSource)} title="Открыть страницу Orca Wiki по этой калибровке"><ExternalLink size={14} /> Официальная процедура</button>
          </div>
          <div className="calibration-form">
            <div className="calibration-device-row">
              <label className="field-label">Принтер для теста
                <select value={calibrationDeviceId} onChange={(event) => setCalibrationDeviceId(event.target.value)} disabled={onlineDevices.length === 0}>
                  {onlineDevices.length === 0 && <option value="">Нет принтеров онлайн</option>}
                  {onlineDevices.map((device) => <option key={device.id} value={device.id}>{device.name}</option>)}
                </select>
              </label>
              <span className="calibration-device-hint">
                {onlineDevices.length > 1 ? 'Выберите, на какой принтер отправить тест.' : onlineDevices.length === 1 ? 'Тест уйдёт на этот принтер.' : 'Подключите принтер по LAN.'}
              </span>
            </div>
            <div className="calibration-device-row">
              <label className="field-label">Слот для теста
                <select value={calibrationSlotId} onChange={(event) => setCalibrationSlotId(event.target.value)} disabled={calibrationSlots.length === 0}>
                  {calibrationSlots.length === 0 && <option value="">Нет загруженных слотов</option>}
                  {calibrationSlots.map((slot) => <option key={slot.id} value={slot.id}>{slot.label}</option>)}
                </select>
              </label>
              <span className="calibration-device-hint">Калибровки хранятся отдельно: принтер + материал + сопло {nozzle} мм. Цвет катушки значения не меняет.</span>
            </div>
            <label className="field-label">Что калибровали
              <select value={kind} onChange={(event) => { if (event.target.value === 'supports') { setSupportDialog(true); return } setKind(event.target.value as CalibrationKind); setPending(null); setFlowChoice(null); setTemperatureChoice(null); setTemperatures([]); setPaChoice(null); setPaValues([]); setRetractionChoice(null); setRetractionValues([]); setVolumetricChoice(null); setVolumetricValues([]); setPrinted(false); setValue(''); setNote('') }}>
                <option value="flow">Flow Ratio</option>
                <option value="supports">Тест поддержек</option>
                <option value="pressure_advance">Pressure Advance</option>
                <option value="temperature">Температура сопла</option>
                <option value="max_volumetric">Максимальный объёмный поток</option>
                <option value="retraction">Длина ретракта</option>
              </select>
            </label>
            <div className="calibration-current">Сейчас в профиле: <strong>{currentValue ?? 'не задано'}</strong></div>
            <div className="calibration-hint-line"><Info size={14} /> {calibrationHint}</div>
            {kind === 'flow' && (
              <div className="flow-block-picker">
                <span>Какой блок выглядит лучше всего?</span>
                <div className="flow-blocks">
                  {[-20, -15, -10, -5, 0, 5, 10, 15, 20].map((modifier) => (
                    <button
                      key={modifier}
                      className={flowChoice === modifier ? 'active' : ''}
                      onClick={() => pickFlowBlock(modifier)}
                    >
                      {modifier > 0 ? `+${modifier}` : modifier}%
                    </button>
                  ))}
                </div>
              </div>
            )}
            {kind === 'temperature' && (
              <div className="flow-block-picker">
                <span>Какая зона выглядит лучше всего?</span>
                <div className="flow-blocks">
                  {temperatureOptions.map((temperature, index) => (
                    <button
                      key={temperature}
                      className={temperatureChoice === temperature ? 'active' : ''}
                      onClick={() => pickTemperature(temperature)}
                    >
                      {index + 1} · {temperature}°
                    </button>
                  ))}
                </div>
              </div>
            )}
            {kind === 'pressure_advance' && (
              <div className="flow-block-picker">
                <span>Какая линия выглядит лучше всего?</span>
                <div className="flow-blocks">
                  {pressureAdvanceOptions.map((value) => (
                    <button
                      key={value}
                      className={paChoice === value ? 'active' : ''}
                      onClick={() => pickPressureAdvance(value)}
                    >
                      {Math.round(value * 1000)} · {value.toFixed(3)}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {kind === 'retraction' && (
              <div className="flow-block-picker">
                <span>Какая зона выглядит лучше всего? (снизу вверх)</span>
                <div className="flow-blocks">
                  {retractionOptions.map((value, index) => (
                    <button
                      key={value}
                      className={retractionChoice === value ? 'active' : ''}
                      onClick={() => pickRetraction(value)}
                    >
                      {index + 1} · {value.toFixed(1)} мм
                    </button>
                  ))}
                </div>
              </div>
            )}
            {kind === 'max_volumetric' && (
              <div className="flow-block-picker">
                <span>Какая зона выглядит лучше всего? (снизу вверх)</span>
                <div className="flow-blocks">
                  {volumetricOptions.map((value, index) => (
                    <button
                      key={value}
                      className={volumetricChoice === value ? 'active' : ''}
                      onClick={() => pickVolumetric(value)}
                    >
                      {index + 1} · {value}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <label className="field-label">{kind === 'flow' ? 'Новый Flow Ratio (рассчитан)' : kind === 'temperature' ? 'Выбранная температура, °C' : kind === 'pressure_advance' ? 'Выбранный Pressure Advance' : kind === 'retraction' ? 'Выбранная длина ретракта, мм' : kind === 'max_volumetric' ? 'Выбранный объёмный поток, мм³/с' : 'Измеренное/выбранное значение'}
              <input
                type="number"
                step="0.001"
                value={value}
                onChange={(event) => setValue(event.target.value)}
                placeholder={kind === 'flow' ? 'выберите блок выше' : kind === 'temperature' ? 'например 230' : kind === 'pressure_advance' ? 'например 0.02' : kind === 'retraction' ? 'например 0.8' : kind === 'max_volumetric' ? 'например 12' : 'например 0.98'}
                readOnly={kind === 'flow'}
              />
            </label>
            <label className="field-label">Примечание<input value={note} onChange={(event) => setNote(event.target.value)} placeholder="модель, метод, результат" /></label>
          </div>
          <div className="calibration-assistant-actions">
            <span>После сохранения нужен новый слайсинг. Значение вне TDS материала будет отклонено.</span>
            <button className="primary-button" onClick={() => void applyCalibration()} disabled={applying}>{applying ? <LoaderCircle size={15} className="spin" /> : <CheckCircle2 size={15} />} Сохранить значение</button>
          </div>
          {pending && (
            <div className="calibration-pending">
              <span><ShieldCheck size={15} /> Запись «{pending.title}» ожидает вашего подтверждения.</span>
              <button className="primary-button" onClick={() => void confirmPending()} disabled={confirming}>{confirming ? <LoaderCircle size={14} className="spin" /> : <CheckCircle2 size={14} />} Подтвердить запись</button>
            </div>
          )}
        </section>

        <article className="calibration-card calibration-hint">
          <span className="calibration-icon"><Info size={20} /></span>
          <h3>С чего начать для нового пластика</h3>
          <p>Порядок важен: каждый следующий тест опирается на предыдущий.</p>
          <ol className="calibration-hint-order">
            <li><strong>Temperature</strong> — от неё зависит всё остальное.</li>
            <li><strong>Max Volumetric Speed</strong> — безопасный предел потока.</li>
            <li><strong>Pressure Advance</strong> — углы, сопли, переполнение.</li>
            <li><strong>Flow Ratio</strong> — точное количество пластика.</li>
            <li><strong>Retraction</strong> — паутина и капли.</li>
          </ol>
          <div className="calibration-hint-grid">
            <div><strong>PLA</strong><span>Минимум: Temperature + Flow Ratio.</span></div>
            <div><strong>PETG</strong><span>Temperature + Flow Ratio + Retraction.</span></div>
            <div><strong>TPU</strong><span>Температура, max flow, ретракт.</span></div>
            <div><strong>ABS / ASA</strong><span>Температура, поток, камера.</span></div>
            <div><strong>Высокоскоростной PLA</strong><span>Max Volumetric Speed обязателен.</span></div>
            <div><strong>Новый производитель</strong><span>Все пять: заявленные значения часто не совпадают.</span></div>
          </div>
          <p className="calibration-hint-note">Перед калибровкой просушите пластик. Для Bambu не включайте «Flow calibration» — иначе поток будет скорректирован дважды.</p>
        </article>

        <div className="calibration-grid">
          <article className="calibration-card">
            <span className="calibration-icon"><Layers3 size={20} /></span>
            <h3>Что проверить после печати</h3>
            <ul>
              <li>Размеры по X/Y/Z сравнить с анализом импортированной модели.</li>
              <li>Мосты, нависания и башни — по элементам тестовой модели.</li>
              <li>Стенки, углы и поверхность — равномерность экструзии и охлаждения.</li>
            </ul>
          </article>
          <article className="calibration-card">
            <span className="calibration-icon"><Wrench size={20} /></span>
            <h3>Текущий принтер</h3>
            <p>{data.printers.find((p) => p.id === project.printerId)?.name}</p>
            <span className="calibration-meta">Сопло {data.printers.find((p) => p.id === project.printerId)?.nozzleDiameter} мм · стол {data.printers.find((p) => p.id === project.printerId)?.buildVolume.x}×{data.printers.find((p) => p.id === project.printerId)?.buildVolume.y} мм</span>
          </article>
          <article className="calibration-card warning-card">
            <span className="calibration-icon"><ShieldCheck size={20} /></span>
            <h3>Безопасность</h3>
            <p>3dprintAI подготавливает G-code. Физический запуск возможен только на добавленном Bambu-принтере, после отдельного подтверждения кнопкой «Подтвердить печать»; без подтверждения и подтверждения состояния принтера запуск не считается выполненным.</p>
          </article>
        </div>
      </div>
      {confirmObjectTest && (
        <div className="modal-backdrop" onClick={() => setConfirmObjectTest(null)}>
          <div className="modal small-modal" onClick={(event) => event.stopPropagation()}>
            <h3>Запустить тест?</h3>
            <p>Тест <strong>{confirmObjectTest === 'support_top_z' ? 'Support Top Z' : 'Bridge Flow'}</strong> будет подготовлен и отправлен на принтер <strong>{onlineDevices.find((device) => device.id === calibrationDeviceId)?.name ?? 'выбранный принтер'}</strong>. Печать начнётся сразу.</p>
            <div className="modal-actions">
              <button className="secondary-button" onClick={() => setConfirmObjectTest(null)}>Отмена</button>
              <button className="primary-button" onClick={() => void runObjectTest(confirmObjectTest)}><Send size={15} /> Запустить</button>
            </div>
          </div>
        </div>
      )}

      {confirmPrint && (
        <div className="modal-backdrop" onClick={() => setConfirmPrint(null)}>
          <div className="modal small-modal" onClick={(event) => event.stopPropagation()}>
            <h3>Запустить тест?</h3>
            <p>Тест <strong>{printTestName}</strong> будет подготовлен и отправлен на принтер <strong>{onlineDevices.find((device) => device.id === calibrationDeviceId)?.name ?? 'выбранный принтер'}</strong>. Печать начнётся сразу.</p>
            <div className="modal-actions">
              <button className="secondary-button" onClick={() => setConfirmPrint(null)}>Отмена</button>
              <button className="primary-button" onClick={() => void runConfirmedPrint()}><Send size={15} /> Запустить</button>
            </div>
          </div>
        </div>
      )}
      {supportDialog && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setSupportDialog(false) }}>
          <div className="modal calibration-support-modal" role="dialog" aria-modal="true" aria-label="Тест поддержек">
            <div className="modal-head"><div><span className="eyebrow">Калибровка</span><h2>Тест поддержек</h2></div><button className="icon-button" onClick={() => setSupportDialog(false)}><X size={18} /></button></div>
            <p className="calibration-support-copy">Модель с мостом, нависающей крышей и трубой. Печать с текущими настройками поддержек, затем проверьте, как они отрываются и какая поверхность под ними.</p>
            <div className="calibration-support-options">
              <button className="calibration-support-option" onClick={() => void prepareSupportTest('quick')} disabled={supportBusy}>
                <strong>Быстрый · ~45–50 мин</strong>
                <span>Крыша, мост и небольшое отверстие. Для первой проверки.</span>
              </button>
              <button className="calibration-support-option" onClick={() => void prepareSupportTest('full')} disabled={supportBusy}>
                <strong>Полный · 2–5 ч</strong>
                <span>Больше свесов и высокие поддержки. Для тонкой настройки.</span>
              </button>
            </div>
            {supportBusy && <div className="calibration-support-busy"><LoaderCircle size={16} className="spin" /> Добавляю тест в проект…</div>}
          </div>
        </div>
      )}
    </main>
  )
}

const RELEASES_URL = 'https://github.com/p2476141-lang/3DprintAI/releases'

function updateMessage(status: UpdateStatus, current: string): string {
  switch (status.state) {
    case 'idle':
      return 'Проверка выполняется автоматически при запуске приложения. Можно проверить вручную.'
    case 'checking':
      return 'Проверяем обновления…'
    case 'not-available':
      return `У вас последняя версия ${status.version}.`
    case 'available':
      return `Доступна версия ${status.version}. Скачиваем обновление…`
    case 'downloading':
      return `Скачиваем обновление${status.version ? ` ${status.version}` : ''}: ${status.percent}%.`
    case 'downloaded':
      return `Версия ${status.version} скачана. Перезапустите приложение, чтобы установить её.`
    case 'error':
      return status.message
    case 'disabled':
      return status.message
    case 'portable':
      return 'Portable-сборка не обновляется автоматически. Скачайте новую версию с GitHub Releases.'
    default:
      return `Версия ${current}.`
  }
}

export function AboutView({ data, notify }: { data: BootstrapData; notify: (tone: 'success' | 'error' | 'info', text: string) => void }) {
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>({ state: 'idle' })
  const [checking, setChecking] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [savingDiagnostics, setSavingDiagnostics] = useState(false)

  useEffect(() => {
    let active = true
    const remove = window.api.onUpdateStatus((status) => {
      if (active) setUpdateStatus(status)
    })
    void window.api.getUpdateStatus().then((result) => {
      if (active && result.ok && result.data) setUpdateStatus(result.data)
    })
    return () => {
      active = false
      remove()
    }
  }, [])

  async function checkUpdates(): Promise<void> {
    setChecking(true)
    try {
      const result = await window.api.checkForUpdates()
      if (!result.ok || !result.data) setUpdateStatus({ state: 'error', message: result.error ?? 'Не удалось проверить обновления.' })
      else setUpdateStatus(result.data)
    } finally {
      setChecking(false)
    }
  }

  async function installUpdate(): Promise<void> {
    setInstalling(true)
    const result = await window.api.installUpdate()
    if (!result.ok) {
      setInstalling(false)
      setUpdateStatus({ state: 'error', message: result.error ?? 'Не удалось установить обновление.' })
    }
  }

  async function saveDiagnostics(): Promise<void> {
    setSavingDiagnostics(true)
    try {
      const result = await window.api.saveDiagnostics()
      if (!result.ok) {
        notify('error', result.error ?? 'Не удалось собрать диагностику.')
        return
      }
      if (result.data) notify('success', `Диагностика сохранена: ${result.data.path}`)
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error))
    } finally {
      setSavingDiagnostics(false)
    }
  }

  return (
    <main className="page-view">
      <header className="page-header">
        <div><h1>О программе</h1><p>3dprintAI — AI-технолог для подготовки 3D-моделей к печати</p></div>
        <span className="version-chip">Версия {data.appVersion}</span>
      </header>
      <div className="about-layout">
        <section className="about-hero">
          <div className="about-logo"><Box size={38} /><span /></div>
          <div>
            <h2>3dprintAI</h2>
            <p>Единое рабочее пространство, в котором AI понимает задачу, вызывает реальные инструменты и объясняет результат простым языком.</p>
          </div>
        </section>
        <section className="about-updates" aria-live="polite">
          <div className="about-updates-copy">
            <span className="eyebrow">Обновления</span>
            <h3>{updateStatus.state === 'downloaded' ? `Версия ${updateStatus.version} готова` : `Версия ${data.appVersion}`}</h3>
            <p>{updateMessage(updateStatus, data.appVersion)}</p>
            {updateStatus.state === 'downloading' && (
              <div className="update-progress" role="progressbar" aria-valuenow={updateStatus.percent} aria-valuemin={0} aria-valuemax={100}>
                <span style={{ width: `${updateStatus.percent}%` }} />
              </div>
            )}
          </div>
          <div className="about-updates-actions">
            {updateStatus.state === 'downloaded' ? (
              <button className="primary-button" onClick={() => void installUpdate()} disabled={installing}>
                {installing ? <LoaderCircle size={15} className="spin" /> : <RotateCcw size={15} />} Перезапустить и установить
              </button>
            ) : updateStatus.state === 'portable' ? (
              <button className="primary-button" onClick={() => void window.api.openExternal(RELEASES_URL)}>
                <Download size={15} /> Скачать новую версию
              </button>
            ) : (
              <button
                className="secondary-button"
                onClick={() => void checkUpdates()}
                disabled={checking || updateStatus.state === 'checking' || updateStatus.state === 'downloading' || updateStatus.state === 'disabled'}
              >
                {checking || updateStatus.state === 'checking' ? <LoaderCircle size={15} className="spin" /> : <RefreshCw size={15} />} Проверить обновления
              </button>
            )}
            {updateStatus.state === 'error' && (
              <button className="secondary-button" onClick={() => void window.api.openExternal(RELEASES_URL)}>
                <Download size={15} /> Скачать вручную
              </button>
            )}
            <button className="secondary-button" onClick={() => void window.api.openExternal(RELEASES_URL)}>
              <ExternalLink size={15} /> Все релизы
            </button>
          </div>
        </section>
        <section className="about-updates about-diagnostics">
          <div className="about-updates-copy">
            <span className="eyebrow">Диагностика</span>
            <h3>Логи приложения</h3>
            <p>Архив для разбора проблем с принтерами и подключением. Без кодов доступа, API-ключей, имён принтеров, IP-адресов, серийных номеров, моделей, фотографий и G-code. Отправку выбираете вы.</p>
          </div>
          <div className="about-updates-actions">
            <button className="primary-button" onClick={() => void saveDiagnostics()} disabled={savingDiagnostics}>
              {savingDiagnostics ? <LoaderCircle size={15} className="spin" /> : <Archive size={15} />} Собрать логи и сохранить
            </button>
          </div>
        </section>
        <section className="about-community">
          <article className="community-tile">
            <button className="community-qr" onClick={() => void window.api.openExternal('https://t.me/+JmL1YToRr2o3NDUy')} aria-label="QR-код Telegram-сообщества 3dprintAI" title="Открыть Telegram-сообщество">
              <img src={telegramQr} alt="QR-код Telegram-сообщества 3dprintAI" />
            </button>
            <div className="community-copy">
              <span className="eyebrow">Наше сообщество</span>
              <h3>3dprintAI в Telegram</h3>
              <p>Обсуждения, обновления и помощь по печати.</p>
              <code className="community-url">@3dprintAI</code>
              <button className="community-link" onClick={() => void window.api.openExternal('https://t.me/+JmL1YToRr2o3NDUy')}>
                <Send size={14} /> Открыть <ExternalLink size={12} />
              </button>
            </div>
          </article>
          <article className="community-tile">
            <button className="community-qr cat" onClick={() => void window.api.openExternal('https://github.com/p2476141-lang/3DprintAI')} aria-label="GitHub 3dprintAI" title="Открыть GitHub">
              <img src={githubMark} alt="GitHub 3dprintAI" />
            </button>
            <div className="community-copy">
              <span className="eyebrow">Открытый исходный код</span>
              <h3>Поддержать проект звездой</h3>
              <p>Поставьте звезду, чтобы поддержать разработку.</p>
              <code className="community-url">3DprintAI</code>
              <button className="community-link github-link" onClick={() => void window.api.openExternal('https://github.com/p2476141-lang/3DprintAI')}>
                <Star size={14} /> Поставить звезду <ExternalLink size={12} />
              </button>
            </div>
          </article>
          <article className="community-tile">
            <button className="community-qr" onClick={() => void window.api.openExternal('https://t.me/bambulabru')} aria-label="QR-код сообщества Bambu Lab RU" title="Открыть Bambu Lab RU">
              <img src={bambuQr} alt="QR-код сообщества Bambu Lab RU" />
            </button>
            <div className="community-copy">
              <span className="eyebrow">Партнёрское сообщество</span>
              <h3>Bambu Lab RU</h3>
              <p>Помощь с принтерами, материалами и настройками.</p>
              <code className="community-url">@BAMBULABRU</code>
              <button className="community-link" onClick={() => void window.api.openExternal('https://t.me/bambulabru')}>
                <Send size={14} /> Открыть <ExternalLink size={12} />
              </button>
            </div>
          </article>
        </section>
        <footer className="about-footer">3dprintAI · локальная сборка для Windows · {new Date().getFullYear()}</footer>
      </div>
    </main>
  )
}
