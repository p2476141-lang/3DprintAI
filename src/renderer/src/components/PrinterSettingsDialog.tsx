import { useEffect, useState, type ReactElement } from 'react'
import { LoaderCircle, Save, Settings2, X } from 'lucide-react'
import type { BootstrapData, MaterialInfo, PrinterDevice, PrinterSlot, PrintSettings, SupportMode } from '../../../shared/types'

interface PrinterSettingsDialogProps {
  device: PrinterDevice
  materials: MaterialInfo[]
  onOpenMaterials: () => void
  onClose: () => void
  onBootstrap: (data: BootstrapData) => void
  notify: (tone: 'success' | 'error' | 'info', text: string) => void
}

function NumberField(props: {
  label: string
  value: number | undefined
  min: number
  max: number
  step: number
  onChange: (value: number | undefined) => void
}): ReactElement {
  return (
    <label className="field-label">
      {props.label}
      <input
        type="number"
        value={props.value ?? ''}
        min={props.min}
        max={props.max}
        step={props.step}
        placeholder="из профиля Orca"
        onChange={(event) => {
          const raw = event.target.value
          if (raw === '') { props.onChange(undefined); return }
          const value = Number(raw)
          if (Number.isFinite(value)) props.onChange(value)
        }}
      />
    </label>
  )
}

export function PrinterSettingsDialog({ device, materials, onOpenMaterials, onClose, onBootstrap, notify }: PrinterSettingsDialogProps): ReactElement {
  const [draft, setDraft] = useState<PrintSettings>({ ...device.settings, nozzleDiameter: device.nozzleDiameter })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [slots, setSlots] = useState<PrinterSlot[]>(device.slots ?? [])
  const [materialId, setMaterialId] = useState(device.defaultMaterialId ?? '')

  useEffect(() => {
    setDraft({ ...device.settings, nozzleDiameter: device.nozzleDiameter })
    setError(null)
    setSlots(device.slots ?? [])
    setMaterialId(device.defaultMaterialId ?? '')
    // Telemetry updates recreate device.slots/settings every ~2 s — do not reset
    // the user's in-progress edits on every such refresh. The dialog is
    // unmounted on close, so opening it again starts from fresh device data.
  }, [device.id])

  function set<K extends keyof PrintSettings>(key: K, value: PrintSettings[K]): void {
    setDraft((current) => ({ ...current, [key]: value }))
  }

  async function save(): Promise<void> {
    setBusy(true)
    setError(null)
    let result = await window.api.updateDeviceSettings(device.id, {
      ...draft,
      nozzleDiameter: draft.nozzleDiameter ?? device.nozzleDiameter
    })
    if (!result.ok || !result.data) {
      setBusy(false)
      setError(result.error ?? 'Не удалось сохранить настройки принтера.')
      return
    }
    if (materialId) result = await window.api.setDeviceMaterial(device.id, materialId)
    if (!result.ok || !result.data) {
      setBusy(false)
      setError(result.error ?? 'Не удалось сохранить материал принтера.')
      return
    }
    if (device.virtual && slots.length > 0) {
      result = await window.api.updateDeviceSlots(device.id, slots)
    } else {
      if (slots.some((slot) => slot.source === 'external')) {
        result = await window.api.updateExternalSlots(device.id, slots)
      }
      if (result.ok && slots.some((slot) => slot.source === 'ams')) {
        const before = new Map((device.slots ?? []).filter((slot) => slot.source === 'ams').map((slot) => [slot.index, slot]))
        const changed = slots.filter((slot) => {
          if (slot.source !== 'ams') return false
          const old = before.get(slot.index)
          if (!old) return true
          return old.materialId !== slot.materialId
            || (old.color ?? '').toLowerCase() !== (slot.color ?? '').toLowerCase()
            || old.status !== slot.status
        })
        if (changed.length > 0) result = await window.api.updateAmsSlots(device.id, changed)
      }
    }
    setBusy(false)
    if (!result.ok || !result.data) {
      setError(result.error ?? 'Не удалось сохранить слоты AMS.')
      return
    }
    onBootstrap(result.data)
    notify('success', `Настройки принтера «${device.name}» сохранены. Применятся при следующем слайсинге на этом принтере.`)
    onClose()
  }

  async function useSlotForProject(slot: PrinterSlot): Promise<void> {
    if (slot.status !== 'loaded' || !slot.materialId) return
    setBusy(true)
    setError(null)
    const selected = await window.api.selectMaterial(slot.materialId, slot.color)
    if (!selected.ok) {
      setBusy(false)
      setError(selected.error ?? 'Не удалось выбрать материал проекта.')
      return
    }
    const next = await window.api.refreshBootstrap()
    setBusy(false)
    onBootstrap(next)
    notify('success', `Материал проекта: ${slot.label} (${slot.colorName ?? slot.color ?? 'цвет без имени'}). Переслайсьте модель.`)
  }

  async function resetAmsSlots(): Promise<void> {
    setBusy(true)
    setError(null)
    const result = await window.api.updateAmsSlots(device.id, [])
    setBusy(false)
    if (!result.ok || !result.data) {
      setError(result.error ?? 'Не удалось сбросить настройки AMS.')
      return
    }
    const next = result.data.devices.find((item) => item.id === device.id)
    if (next) setSlots(next.slots ?? [])
    onBootstrap(result.data)
    notify('success', 'AMS: слоты снова берутся из телеметрии принтера.')
  }

  return (
    <div className="settings-dialog-overlay" role="dialog" aria-modal="true" aria-label={`Настройки принтера ${device.name}`}>
      <div className="settings-dialog printer-settings-dialog">
        <header className="settings-dialog-head">
          <div className="settings-dialog-title">
            <span className="settings-card-icon green"><Settings2 size={19} /></span>
            <div>
              <h2>Настройки принтера</h2>
              <p>{device.model} · сопло {draft.nozzleDiameter ?? device.nozzleDiameter} мм</p>
            </div>
          </div>
          <button className="icon-button" onClick={onClose} title="Закрыть" disabled={busy}><X size={17} /></button>
        </header>

        <div className="settings-dialog-body">
          <p className="settings-dialog-note">
            Эти параметры хранятся отдельно для этого принтера и применяются при слайсинге и запуске именно на нём.
            Уже созданный G-code не меняется задним числом — после изменения настроек нужен новый слайс.
            Пустое поле означает «взять значение из профиля Orca».
          </p>

          <section className="printer-settings-section">
            <h3>Материал принтера</h3>
            <p className="settings-dialog-note">Материал по умолчанию для этого принтера. Слоты AMS и внешнюю катушку можно настроить ниже.</p>
            <button className="secondary-button small" onClick={onOpenMaterials}>Каталог материалов и добавить филамент</button>
            <label className="field-label">Материал по умолчанию
              <select value={materialId} onChange={(event) => setMaterialId(event.target.value)}>
                <option value="">— не задан —</option>
                {materials.map((material) => <option key={material.id} value={material.id}>{material.name} · {material.type} · {material.colorName}</option>)}
              </select>
            </label>
          </section>

          <section className="printer-settings-section">
            <h3>AMS и материалы</h3>
            {device.slots.length === 0 ? (
              <p className="settings-dialog-note">У этого принтера AMS не обнаружен. Материал выбирается в проекте. Для проверки AMS добавьте виртуальный AMS Lite в разделе «Принтеры».</p>
            ) : (
              <>
                <p className="settings-dialog-note">Слоты {device.virtual ? 'виртуального AMS Lite можно назначать вручную' : 'AMS пришли из телеметрии принтера. Материал и цвет можно поправить вручную — правка перекроет данные принтера до сброса.'}. Пустой слот, неизвестная катушка и загруженный материал различаются.</p>
                {!device.virtual && slots.some((slot) => slot.source === 'ams') && (
                  <button className="secondary-button small" onClick={() => void resetAmsSlots()} disabled={busy}>Сбросить AMS к данным принтера</button>
                )}
                <div className="printer-slot-list">
                  {slots.map((slot, index) => (
                    <div className={`printer-slot-row ${slot.status}`} key={slot.id || index}>
                      <div className="printer-slot-head">
                        <strong>{slot.label || `Слот ${index + 1}`}</strong>
                        <span className={`printer-slot-state ${slot.status}`}>{slot.status === 'loaded' ? 'загружен' : slot.status === 'empty' ? 'пусто' : 'неизвестно'}</span>
                      </div>
                      <div className="form-grid two">
                        <label className="field-label">Материал
                          <select
                            value={slot.materialId ?? ''}
                            onChange={(event) => {
                              const value = event.target.value
                              const material = materials.find((item) => item.id === value)
                              setSlots((current) => current.map((item, itemIndex) => itemIndex === index ? {
                                ...item,
                                materialId: material?.id ?? null,
                                type: material?.type ?? null,
                                color: material?.color ?? item.color,
                                colorName: material?.colorName ?? null,
                                status: value === '__unknown__' ? 'unknown' : material ? 'loaded' : 'empty'
                              } : item))
                            }}
                          >
                            <option value="">— пусто —</option>
                            <option value="__unknown__">— неизвестно —</option>
                            {materials.map((material) => <option key={material.id} value={material.id}>{material.name} · {material.type}</option>)}
                          </select>
                        </label>
                        <label className="field-label">Цвет катушки
                          <input
                            type="color"
                            value={slot.color ?? '#cccccc'}
                            onChange={(event) => setSlots((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, color: event.target.value } : item))}
                          />
                        </label>
                      </div>
                      {slot.status === 'loaded' && slot.materialId && (
                        <button
                          className="secondary-button small"
                          style={{ marginTop: 6 }}
                          onClick={() => void useSlotForProject(slot)}
                          disabled={busy}
                        >Выбрать материалом проекта</button>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
          </section>

          <section className="printer-settings-section">
            <h3>Сопло и основные параметры</h3>
            <div className="form-grid three">
              <label className="field-label">Сопло, мм
                <select value={draft.nozzleDiameter ?? device.nozzleDiameter} onChange={(event) => set('nozzleDiameter', Number(event.target.value))}>
                  <option value={0.2}>0,2</option>
                  <option value={0.4}>0,4</option>
                  <option value={0.6}>0,6</option>
                  <option value={0.8}>0,8</option>
                </select>
              </label>
              <NumberField label="Высота слоя, мм" value={draft.layerHeight} min={0.04} max={0.6} step={0.01} onChange={(value) => set('layerHeight', value ?? 0.2)} />
              <NumberField label="Первый слой, мм" value={draft.initialLayerHeight} min={0.04} max={1} step={0.01} onChange={(value) => set('initialLayerHeight', value)} />
              <NumberField label="Ширина линии, мм" value={draft.lineWidth} min={0.2} max={1.2} step={0.01} onChange={(value) => set('lineWidth', value)} />
              <NumberField label="Стенки" value={draft.walls} min={1} max={8} step={1} onChange={(value) => set('walls', value ?? 3)} />
              <NumberField label="Заполнение, %" value={draft.infillPercent} min={0} max={100} step={1} onChange={(value) => set('infillPercent', value ?? 15)} />
              <label className="field-label">Шаблон заполнения
                <input value={draft.infillPattern ?? ''} placeholder="grid, gyroid, cubic" onChange={(event) => set('infillPattern', event.target.value || undefined)} />
              </label>
              <NumberField label="Скорость, мм/с" value={draft.speedMmS} min={10} max={500} step={5} onChange={(value) => set('speedMmS', value ?? 60)} />
              <NumberField label="Кайма, мм" value={draft.brimWidth} min={0} max={20} step={0.5} onChange={(value) => set('brimWidth', value ?? 3)} />
              <label className="field-label">Поддержки
                <select value={draft.supports} onChange={(event) => set('supports', event.target.value as SupportMode)}>
                  <option value="off">Выключены</option>
                  <option value="tree">Дерево</option>
                  <option value="normal">Обычные</option>
                </select>
              </label>
              <label className="field-label">Размещение поддержек
                <select value={draft.supportPlacement ?? 'auto'} onChange={(event) => set('supportPlacement', event.target.value as PrintSettings['supportPlacement'])}>
                  <option value="auto">Только на столе</option>
                  <option value="buildplate">Только на столе</option>
                  <option value="everywhere">Везде</option>
                </select>
              </label>
              <label className="field-label">Печать
                <label className="printer-settings-check">
                  <input type="checkbox" checked={Boolean(draft.printGcodeOnly)} onChange={(event) => set('printGcodeOnly', event.target.checked)} />
                  Отправлять G-code напрямую, без 3MF
                </label>
              </label>
              <label className="field-label">Стол
                <select value={draft.plateType} onChange={(event) => set('plateType', event.target.value as PrintSettings['plateType'])}>
                  <option>Textured PEI Plate</option>
                  <option>Cool Plate</option>
                  <option>Engineering Plate</option>
                </select>
              </label>
            </div>
          </section>

          <section className="printer-settings-section">
            <h3>Температуры и обдув</h3>
            <div className="form-grid three">
              <NumberField label="Сопло, °C" value={draft.nozzleTemp} min={150} max={350} step={1} onChange={(value) => set('nozzleTemp', value)} />
              <NumberField label="Стол, °C" value={draft.bedTemp} min={0} max={120} step={1} onChange={(value) => set('bedTemp', value)} />
              <NumberField label="Обдув мин., %" value={draft.fanMin} min={0} max={100} step={1} onChange={(value) => set('fanMin', value)} />
              <NumberField label="Обдув макс., %" value={draft.fanMax} min={0} max={100} step={1} onChange={(value) => set('fanMax', value)} />
              <NumberField label="Обдув 1-го слоя, %" value={draft.firstLayerFan} min={0} max={100} step={1} onChange={(value) => set('firstLayerFan', value)} />
            </div>
          </section>

          <section className="printer-settings-section">
            <h3>Скорости и поток</h3>
            <div className="form-grid three">
              <NumberField label="Внешняя стенка, мм/с" value={draft.outerWallSpeed} min={10} max={500} step={5} onChange={(value) => set('outerWallSpeed', value)} />
              <NumberField label="Внутренняя стенка, мм/с" value={draft.innerWallSpeed} min={10} max={500} step={5} onChange={(value) => set('innerWallSpeed', value)} />
              <NumberField label="Заполнение, мм/с" value={draft.infillSpeed} min={10} max={500} step={5} onChange={(value) => set('infillSpeed', value)} />
              <NumberField label="Холостой ход, мм/с" value={draft.travelSpeed} min={10} max={500} step={5} onChange={(value) => set('travelSpeed', value)} />
              <NumberField label="Первый слой, мм/с" value={draft.initialLayerSpeed} min={5} max={300} step={5} onChange={(value) => set('initialLayerSpeed', value)} />
              <NumberField label="Ускорение, мм/с²" value={draft.acceleration} min={100} max={30000} step={100} onChange={(value) => set('acceleration', value)} />
              <NumberField label="Jerk" value={draft.jerk} min={0} max={50} step={1} onChange={(value) => set('jerk', value)} />
              <NumberField label="Макс. объёмный поток" value={draft.maxVolumetricSpeed} min={1} max={100} step={0.5} onChange={(value) => set('maxVolumetricSpeed', value)} />
            </div>
          </section>

          <section className="printer-settings-section">
            <h3>Калибровка этого принтера</h3>
            <p className="settings-dialog-note">Результаты Flow, Pressure Advance и ретракта относятся только к этому принтеру. Значения попадут в его следующий слайс.</p>
            <div className="form-grid three">
              <NumberField label="Flow Ratio" value={draft.flowRatio} min={0.5} max={1.5} step={0.01} onChange={(value) => set('flowRatio', value)} />
              <NumberField label="Pressure Advance" value={draft.pressureAdvance} min={0} max={2} step={0.001} onChange={(value) => set('pressureAdvance', value)} />
              <NumberField label="Длина ретракта, мм" value={draft.retractionLength} min={0} max={15} step={0.1} onChange={(value) => set('retractionLength', value)} />
              <NumberField label="Скорость ретракта, мм/с" value={draft.retractionSpeed} min={10} max={100} step={1} onChange={(value) => set('retractionSpeed', value)} />
              <NumberField label="Z-Hop, мм" value={draft.zHop} min={0} max={10} step={0.1} onChange={(value) => set('zHop', value)} />
            </div>
          </section>

          <section className="printer-settings-section">
            <h3>Поддержки и адгезия</h3>
            <div className="form-grid three">
              <NumberField label="Угол поддержек, °" value={draft.supportAngle} min={0} max={90} step={1} onChange={(value) => set('supportAngle', value)} />
              <NumberField label="Z-зазор сверху, мм" value={draft.supportTopZDistance} min={0} max={2} step={0.01} onChange={(value) => set('supportTopZDistance', value)} />
              <NumberField label="Z-зазор снизу, мм" value={draft.supportBottomZDistance} min={0} max={5} step={0.01} onChange={(value) => set('supportBottomZDistance', value)} />
              <NumberField label="Слои интерфейса" value={draft.supportInterfaceLayers} min={0} max={5} step={1} onChange={(value) => set('supportInterfaceLayers', value)} />
              <NumberField label="Интервал интерфейса, мм" value={draft.supportInterfaceSpacing} min={0} max={2} step={0.01} onChange={(value) => set('supportInterfaceSpacing', value)} />
              <label className="field-label">Узор интерфейса поддержек
                <select value={draft.supportInterfacePattern ?? 'auto'} onChange={(event) => set('supportInterfacePattern', event.target.value as PrintSettings['supportInterfacePattern'])}>
                  <option value="auto">По умолчанию</option>
                  <option value="rectilinear">Rectilinear</option>
                  <option value="concentric">Concentric</option>
                  <option value="rectilinear_interlaced">Rectilinear interlaced</option>
                  <option value="grid">Grid</option>
                  <option value="spiralinset">Spiral inset</option>
                </select>
              </label>
              <label className="field-label">Проглаживание интерфейса
                <select value={draft.supportIroning ? '1' : '0'} onChange={(event) => set('supportIroning', event.target.value === '1')}>
                  <option value="1">Вкл</option>
                  <option value="0">Выкл</option>
                </select>
              </label>
              <NumberField label="Боковой зазор поддержки, мм" value={draft.supportObjectXyDistance} min={0.05} max={5} step={0.05} onChange={(value) => set('supportObjectXyDistance', value)} />
              <NumberField label="Интервал базы, мм" value={draft.supportBasePatternSpacing} min={0} max={20} step={0.1} onChange={(value) => set('supportBasePatternSpacing', value)} />
              <NumberField label="Количество юбок" value={draft.skirtLoops} min={0} max={10} step={1} onChange={(value) => set('skirtLoops', value)} />
              <NumberField label="Слои рафта" value={draft.raftLayers} min={0} max={10} step={1} onChange={(value) => set('raftLayers', value)} />
              <NumberField label="Зазор каймы, мм" value={draft.brimGap} min={0} max={10} step={0.1} onChange={(value) => set('brimGap', value)} />
            </div>
          </section>

          <section className="printer-settings-section">
            <h3>Дополнительно</h3>
            <div className="form-grid three">
              <NumberField label="Верхние слои" value={draft.topLayers} min={0} max={10} step={1} onChange={(value) => set('topLayers', value)} />
              <NumberField label="Нижние слои" value={draft.bottomLayers} min={0} max={10} step={1} onChange={(value) => set('bottomLayers', value)} />
              <NumberField label="Мост, мм/с" value={draft.bridgeSpeed} min={5} max={200} step={1} onChange={(value) => set('bridgeSpeed', value)} />
              <NumberField label="Поток моста" value={draft.bridgeFlow} min={0.2} max={2} step={0.01} onChange={(value) => set('bridgeFlow', value)} />
            </div>
          </section>

          {error && <div className="settings-dialog-error">{error}</div>}
        </div>

        <footer className="settings-dialog-actions">
          <button className="secondary-button" onClick={onClose} disabled={busy}>Отмена</button>
          <button className="primary-button" onClick={() => void save()} disabled={busy}>
            {busy ? <LoaderCircle size={16} className="spin" /> : <Save size={16} />} Сохранить для этого принтера
          </button>
        </footer>
      </div>
    </div>
  )
}
