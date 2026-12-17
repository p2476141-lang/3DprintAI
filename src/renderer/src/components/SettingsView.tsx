import { useEffect, useState } from 'react'
import {
  AlertCircle, Bot, CheckCircle2, ChevronRight, Cpu, ExternalLink, KeyRound, LoaderCircle, RefreshCw,
  Save, Server, Settings2, SlidersHorizontal, Sparkles, TerminalSquare, Wrench
} from 'lucide-react'
import type { AiStatus, BootstrapData, OrcaStatus, PrintSettings, ProjectState } from '../../../shared/types'

interface SettingsViewProps {
  data: BootstrapData
  project: ProjectState
  onBootstrap: (data: BootstrapData) => void
  onProject: (project: ProjectState) => void
  notify: (tone: 'success' | 'error' | 'info', text: string) => void
  onOpenSetup: () => void
}

export function SettingsView({ data, project, onBootstrap, onProject, notify, onOpenSetup }: SettingsViewProps) {
  const [provider, setProvider] = useState<'ollama' | 'openai'>(data.settings.ai.provider)
  const [endpoint, setEndpoint] = useState(data.settings.ai.endpoint)
  const [model, setModel] = useState(data.settings.ai.model)
  const [visionModel, setVisionModel] = useState(data.settings.ai.visionModel)
  const [visionProvider, setVisionProvider] = useState<'ollama' | 'openai'>(data.settings.ai.visionProvider)
  const [visionEndpoint, setVisionEndpoint] = useState(data.settings.ai.visionEndpoint)
  const [apiKey, setApiKey] = useState('')
  const [visionApiKey, setVisionApiKey] = useState('')
  const [orcaPath, setOrcaPath] = useState(data.settings.orcaPath)
  const [models, setModels] = useState<string[]>(data.aiStatus.models)
  const [visionModels, setVisionModels] = useState<string[]>(data.aiStatus.visionModels ?? [])
  const [aiStatus, setAiStatus] = useState<AiStatus>(data.aiStatus)
  const [orcaStatus, setOrcaStatus] = useState<OrcaStatus>(data.orcaStatus)
  const [busy, setBusy] = useState<string | null>(null)
  const activeDevice = data.devices.find((device) => device.id === project.deviceId) ?? null
  const effectivePrint = activeDevice ? { ...activeDevice.settings, nozzleDiameter: activeDevice.nozzleDiameter } : project.settings
  const [print, setPrint] = useState<PrintSettings>(effectivePrint)

  useEffect(() => {
    setPrint(activeDevice ? { ...activeDevice.settings, nozzleDiameter: activeDevice.nozzleDiameter } : project.settings)
  }, [activeDevice?.id, activeDevice?.settings, project.settings])

  async function saveAi(): Promise<void> {
    setBusy('ai')
    const patch: any = { provider, endpoint, model, visionModel, visionProvider, visionEndpoint }
    if (apiKey.trim()) patch.apiKey = apiKey.trim()
    if (visionApiKey.trim()) patch.visionApiKey = visionApiKey.trim()
    const result = await window.api.updateSettings({ ai: patch })
    setBusy(null)
    if (result.ok && result.data) {
      onBootstrap(result.data)
      setAiStatus(result.data.aiStatus)
      setApiKey('')
      notify('success', 'Настройки AI сохранены.')
    } else notify('error', result.error ?? 'Не удалось сохранить настройки AI.')
  }

  async function testAi(): Promise<void> {
    setBusy('ai-test')
    const patch: any = { provider, endpoint, model, visionModel, visionProvider, visionEndpoint }
    if (apiKey.trim()) patch.apiKey = apiKey.trim()
    if (visionApiKey.trim()) patch.visionApiKey = visionApiKey.trim()
    const saved = await window.api.updateSettings({ ai: patch })
    if (!saved.ok) {
      setBusy(null)
      notify('error', saved.error ?? 'Не удалось сохранить настройки AI перед проверкой.')
      return
    }
    const result = await window.api.testAiConnection()
    setBusy(null)
    if (result.ok && result.data) {
      setAiStatus(result.data)
      setModels(result.data.models)
      setVisionModels(result.data.visionModels ?? [])
      notify(result.data.available ? 'success' : 'error', result.data.message)
    } else notify('error', result.error ?? 'Не удалось проверить AI.')
  }

  async function loadModels(): Promise<void> {
    setBusy('models')
    const result = await window.api.listAiModels({ provider, endpoint, apiKey: apiKey.trim() || undefined })
    setBusy(null)
    if (result.ok && result.data) {
      setModels(result.data)
      if (result.data.length && !result.data.includes(model)) setModel(result.data[0])
      notify('success', `Найдено моделей: ${result.data.length}`)
    } else notify('error', result.error ?? 'Не удалось получить список моделей.')
  }

  async function loadVisionModels(): Promise<void> {
    setBusy('vision-models')
    const result = await window.api.listAiModels({ provider: visionProvider, endpoint: visionEndpoint, apiKey: visionApiKey.trim() || undefined })
    setBusy(null)
    if (result.ok && result.data) {
      setVisionModels(result.data)
      if (result.data.length && !result.data.includes(visionModel)) {
        const vision = result.data.find((item) => /vl|vision|llava|minicpm-v/i.test(item))
        setVisionModel(vision ?? result.data[0])
      }
      notify('success', `Vision-моделей найдено: ${result.data.length}`)
    } else notify('error', result.error ?? 'Не удалось получить список Vision-моделей.')
  }

  async function saveOrca(): Promise<void> {
    setBusy('orca')
    const result = await window.api.updateSettings({ orcaPath })
    setBusy(null)
    if (result.ok && result.data) { onBootstrap(result.data); setOrcaStatus(result.data.orcaStatus); notify('success', 'Настройки OrcaSlicer сохранены.') }
    else notify('error', result.error ?? 'Не удалось сохранить путь OrcaSlicer.')
  }

  async function detectOrca(): Promise<void> {
    setBusy('orca-detect')
    const result = await window.api.detectOrca()
    setBusy(null)
    if (result.ok && result.data) { setOrcaStatus(result.data); setOrcaPath(result.data.path ?? orcaPath); notify(result.data.available ? 'success' : 'error', result.data.message) }
    else notify('error', result.error ?? 'OrcaSlicer не найден.')
  }

  async function savePrintSettings(): Promise<void> {
    setBusy('print')
    if (activeDevice) {
      const result = await window.api.updateDeviceSettings(activeDevice.id, print)
      setBusy(null)
      if (result.ok && result.data) {
        onBootstrap(result.data)
        notify('success', `Параметры принтера ${activeDevice.name} сохранены. Они применятся при следующем слайсинге на нём.`)
      } else notify('error', result.error ?? 'Не удалось сохранить параметры принтера.')
      return
    }
    const result = await window.api.updatePrintSettings(print)
    setBusy(null)
    if (result.ok && result.data) { onProject(result.data); notify('success', 'Параметры печати проекта сохранены.') }
    else notify('error', result.error ?? 'Не удалось сохранить параметры печати.')
  }

  return (
    <main className="page-view settings-page">
      <header className="page-header">
        <div><h1>Настройки</h1><p>AI-подключение, OrcaSlicer и параметры текущего проекта</p></div>
        <button className="secondary-button" onClick={onOpenSetup}><Settings2 size={15} /> Проверить окружение</button>
      </header>

      <div className="settings-grid">
        <section className="settings-column">
          <article className="settings-card">
            <div className="settings-card-head">
              <span className="settings-card-icon blue"><Bot size={21} /></span>
              <div><h2>AI-технолог</h2><p>Локальная модель через Ollama или OpenAI-совместимый сервис</p></div>
              <StatusPill ready={aiStatus.available} text={aiStatus.available ? 'Подключено' : 'Недоступно'} />
            </div>
            <div className="form-grid">
              <label className="field-label">Провайдер
                <select value={provider} onChange={(e) => { const next = e.target.value as 'ollama' | 'openai'; setProvider(next); setEndpoint(next === 'ollama' ? 'http://127.0.0.1:11434' : 'https://api.openai.com/v1'); setModel(next === 'ollama' ? 'qwen3.5:9b' : ''); setModels([]) }}>
                  <option value="ollama">Ollama (локально)</option>
                  <option value="openai">OpenAI-совместимый API</option>
                </select>
              </label>
              <label className="field-label">Адрес сервера
                <div className="inline-field"><input value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder={provider === 'ollama' ? 'http://127.0.0.1:11434' : 'https://api.openai.com/v1'} /><button className="icon-button" onClick={() => { setProvider('ollama'); setEndpoint('http://127.0.0.1:11434'); setModel('qwen3.5:9b'); setModels([]) }} disabled={busy !== null} title="Вернуть локальный Ollama"><RefreshCw size={14} /></button></div>
              </label>
              <label className="field-label">Модель
                <div className="inline-field"><input value={model} onChange={(e) => setModel(e.target.value)} placeholder="qwen3.5:9b" list="ai-models" /><datalist id="ai-models">{models.map((m) => <option key={m} value={m} />)}</datalist><button className="icon-button" onClick={loadModels} disabled={busy !== null} title="Загрузить модели">{busy === 'models' ? <LoaderCircle size={15} className="spin" /> : <RefreshCw size={15} />}</button></div>
              </label>
              {provider === 'openai' && (
                <label className="field-label">API-ключ
                  <div className="inline-field"><KeyRound size={16} /><input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={data.settings.ai.hasApiKey ? 'Ключ уже сохранён' : 'sk-…'} /></div>
                </label>
              )}
            </div>

            <div className="settings-subsection">
              <div className="settings-subsection-head"><Sparkles size={15} /><div><strong>Vision — анализ фотографий</strong><span>Можно оставить локальный Ollama, даже если текстовая модель работает через платный API.</span></div></div>
              <div className="form-grid">
                <label className="field-label">Vision-провайдер
                  <select value={visionProvider} onChange={(e) => { const next = e.target.value as 'ollama' | 'openai'; setVisionProvider(next); setVisionEndpoint(next === 'ollama' ? 'http://127.0.0.1:11434' : endpoint || 'https://api.openai.com/v1'); setVisionModel(next === 'ollama' ? 'qwen3-vl:4b-instruct' : ''); setVisionModels([]) }}>
                    <option value="ollama">Ollama (локально)</option>
                    <option value="openai">OpenAI-совместимый API</option>
                  </select>
                </label>
                <label className="field-label">Vision-сервер
                  <input value={visionEndpoint} onChange={(e) => setVisionEndpoint(e.target.value)} placeholder="http://127.0.0.1:11434" />
                </label>
                <label className="field-label">Vision-модель
                  <div className="inline-field"><input value={visionModel} onChange={(e) => setVisionModel(e.target.value)} placeholder="qwen3-vl:4b-instruct" list="vision-models" /><datalist id="vision-models">{visionModels.map((m) => <option key={m} value={m} />)}</datalist><button className="icon-button" onClick={loadVisionModels} disabled={busy !== null} title="Загрузить Vision-модели">{busy === 'vision-models' ? <LoaderCircle size={15} className="spin" /> : <RefreshCw size={15} />}</button></div>
                  <small className="field-hint">Для локального Vision фото не уходят в облако.</small>
                </label>
                {visionProvider === 'openai' && (
                  <label className="field-label">Vision API-ключ
                    <div className="inline-field"><KeyRound size={16} /><input type="password" value={visionApiKey} onChange={(e) => setVisionApiKey(e.target.value)} placeholder={data.settings.ai.hasVisionApiKey ? 'Ключ уже сохранён' : 'sk-…'} /></div>
                  </label>
                )}
              </div>
            </div>
            <div className="settings-note"><InfoIcon /><span>{aiStatus.message}</span></div>
            <div className="settings-actions">
              <button className="secondary-button" onClick={testAi} disabled={busy !== null}>{busy === 'ai-test' ? <LoaderCircle size={16} className="spin" /> : <Cpu size={16} />} Проверить подключение</button>
              <button className="primary-button" onClick={saveAi} disabled={busy !== null}>{busy === 'ai' ? <LoaderCircle size={16} className="spin" /> : <Save size={16} />} Сохранить</button>
            </div>
          </article>

          <article className="settings-card">
            <div className="settings-card-head">
              <span className="settings-card-icon violet"><TerminalSquare size={21} /></span>
              <div><h2>OrcaSlicer</h2><p>Реальный слайсинг и проверка G-code через установленный движок</p></div>
              <StatusPill ready={orcaStatus.available} text={orcaStatus.available ? 'Найден' : 'Не найден'} />
            </div>
            <label className="field-label">Путь к orca-slicer.exe
              <input value={orcaPath} onChange={(e) => setOrcaPath(e.target.value)} placeholder="C:\Program Files\OrcaSlicer\orca-slicer.exe" />
            </label>
            <div className="settings-note"><InfoIcon /><span>{orcaStatus.message}</span></div>
            <div className="settings-actions">
              <button className="secondary-button" onClick={detectOrca} disabled={busy !== null}>{busy === 'orca-detect' ? <LoaderCircle size={16} className="spin" /> : <Server size={16} />} Найти автоматически</button>
              <button className="primary-button" onClick={saveOrca} disabled={busy !== null}>{busy === 'orca' ? <LoaderCircle size={16} className="spin" /> : <Save size={16} />} Сохранить</button>
            </div>
          </article>
        </section>

        <section className="settings-column">
          <article className="settings-card">
            <div className="settings-card-head">
              <span className="settings-card-icon green"><SlidersHorizontal size={21} /></span>
              <div><h2>Параметры печати</h2><p>{activeDevice ? `Принтер «${activeDevice.name}» · сопло ${activeDevice.nozzleDiameter} мм` : `Проект «${project.name}» без активного принтера`}</p></div>
            </div>
            <div className="form-grid two">
              <label className="field-label">Сопло, мм<select value={print.nozzleDiameter ?? 0.4} onChange={(e) => setPrint({ ...print, nozzleDiameter: Number(e.target.value) })}><option value={0.2}>0,2</option><option value={0.4}>0,4</option><option value={0.6}>0,6</option><option value={0.8}>0,8</option></select><small className="field-hint">Фактическое сопло этого принтера. Для 0.6/0.8 нужен совместимый профиль материала Orca; иначе слайсинг остановится.</small></label>
              <label className="field-label">Экструдер
                <select value={print.extruderType ?? activeDevice?.settings.extruderType ?? 'direct'} onChange={(e) => setPrint({ ...print, extruderType: e.target.value as PrintSettings['extruderType'] })}>
                  <option value="direct">Прямой привод (direct)</option>
                  <option value="bowden">Bowden (трубка)</option>
                </select>
                <small className="field-hint">Влияет на диапазон ретракта: direct 0.2–1.0 мм, Bowden 1.0–5.0 мм.</small>
              </label>
              <label className="field-label">Высота слоя, мм<input type="number" step="0.02" min="0.04" max="0.6" value={print.layerHeight} onChange={(e) => setPrint({ ...print, layerHeight: Number(e.target.value) })} /></label>
              <label className="field-label">Заполнение, %<input type="number" min="0" max="100" value={print.infillPercent} onChange={(e) => setPrint({ ...print, infillPercent: Number(e.target.value) })} /></label>
              <label className="field-label">Стенки<input type="number" min="1" max="8" value={print.walls} onChange={(e) => setPrint({ ...print, walls: Number(e.target.value) })} /></label>
              <label className="field-label">Скорость, мм/с<input type="number" min="10" max="500" value={(print.speedMode ?? 'auto') === 'auto' ? '' : print.speedMmS} placeholder="авто" disabled={(print.speedMode ?? 'auto') === 'auto'} onChange={(e) => setPrint({ ...print, speedMmS: Number(e.target.value), speedMode: 'manual' })} /></label>
              <label className="field-label">Режим скоростей
                <select value={print.speedMode ?? 'auto'} onChange={(e) => setPrint({ ...print, speedMode: e.target.value as PrintSettings['speedMode'] })}>
                  <option value="auto">Авто под задачу</option>
                  <option value="manual">Вручную</option>
                </select>
                <small className="field-hint">Авто учитывает профиль принтера, материал, поток и геометрию детали. Вручную — оставляет твои значения.</small>
              </label>
              <label className="field-label">Поддержки
                <select value={print.supports} onChange={(e) => setPrint({ ...print, supports: e.target.value as PrintSettings['supports'] })}><option value="off">Выключены</option><option value="tree">Дерево</option><option value="normal">Обычные</option></select>
              </label>
              <label className="field-label">Каёмка, мм<input type="number" min="0" max="20" value={print.brimWidth} onChange={(e) => setPrint({ ...print, brimWidth: Number(e.target.value) })} /></label>
            </div>
            <div className="settings-actions"><button className="primary-button" onClick={savePrintSettings} disabled={busy !== null}>{busy === 'print' ? <LoaderCircle size={16} className="spin" /> : <Save size={16} />} Сохранить параметры</button></div>
            <details className="advanced-settings">
              <summary>Дополнительные параметры OrcaSlicer</summary>
              <p className="advanced-settings-note">Эти значения попадают в профиль Orca при следующем слайсинге. После изменения выполните подготовку G-code; AI проверяет применение по effective-settings.</p>
              <div className="form-grid three">
                <AdvancedNumber label="Первый слой, мм" value={print.initialLayerHeight} min={0.04} max={1} step={0.02} onChange={(value) => setPrint({ ...print, initialLayerHeight: value })} />
                <AdvancedNumber label="Верхние слои" value={print.topLayers} min={0} max={10} step={1} onChange={(value) => setPrint({ ...print, topLayers: value })} />
                <AdvancedNumber label="Нижние слои" value={print.bottomLayers} min={0} max={10} step={1} onChange={(value) => setPrint({ ...print, bottomLayers: value })} />
                <AdvancedNumber label="Ширина линии, мм" value={print.lineWidth} min={0.2} max={1.2} step={0.01} onChange={(value) => setPrint({ ...print, lineWidth: value })} />
                <label className="field-label">Шаблон заполнения<input value={print.infillPattern ?? ''} placeholder="grid, gyroid, cubic…" onChange={(event) => setPrint({ ...print, infillPattern: event.target.value || undefined })} /></label>
                <label className="field-label">Стол<select value={print.plateType} onChange={(event) => setPrint({ ...print, plateType: event.target.value as PrintSettings['plateType'] })}><option>Textured PEI Plate</option><option>Cool Plate</option><option>Engineering Plate</option></select></label>
                <label className="field-label">Размещение поддержек<select value={print.supportPlacement ?? 'auto'} onChange={(event) => setPrint({ ...print, supportPlacement: event.target.value as PrintSettings['supportPlacement'] })}><option value="auto">Только на столе</option><option value="everywhere">Везде</option></select></label>
                <AdvancedNumber label="Угол поддержек, °" value={print.supportAngle} min={0} max={90} step={1} onChange={(value) => setPrint({ ...print, supportAngle: value })} />
                <AdvancedNumber label="Z-зазор сверху, мм" value={print.supportTopZDistance} min={0} max={2} step={0.01} onChange={(value) => setPrint({ ...print, supportTopZDistance: value })} />
                <AdvancedNumber label="Z-зазор снизу, мм" value={print.supportBottomZDistance} min={0} max={5} step={0.01} onChange={(value) => setPrint({ ...print, supportBottomZDistance: value })} />
                <AdvancedNumber label="Слои интерфейса" value={print.supportInterfaceLayers} min={0} max={5} step={1} onChange={(value) => setPrint({ ...print, supportInterfaceLayers: value })} />
                <AdvancedNumber label="Шаг интерфейса, мм" value={print.supportInterfaceSpacing} min={0.1} max={5} step={0.1} onChange={(value) => setPrint({ ...print, supportInterfaceSpacing: value })} />
                <label className="field-label">Узор интерфейса поддержек<select value={print.supportInterfacePattern ?? 'auto'} onChange={(event) => setPrint({ ...print, supportInterfacePattern: event.target.value as PrintSettings['supportInterfacePattern'] })}><option value="auto">По умолчанию</option><option value="rectilinear">Rectilinear</option><option value="concentric">Concentric</option><option value="rectilinear_interlaced">Rectilinear interlaced</option><option value="grid">Grid</option><option value="spiralinset">Spiral inset</option></select></label>
                <label className="field-label">Проглаживание интерфейса<select value={print.supportIroning ? '1' : '0'} onChange={(event) => setPrint({ ...print, supportIroning: event.target.value === '1' })}><option value="1">Вкл</option><option value="0">Выкл</option></select></label>
                <AdvancedNumber label="Боковой зазор поддержки, мм" value={print.supportObjectXyDistance} min={0.05} max={5} step={0.05} onChange={(value) => setPrint({ ...print, supportObjectXyDistance: value })} />
                <AdvancedNumber label="Шаг базового рисунка, мм" value={print.supportBasePatternSpacing} min={0.2} max={10} step={0.1} onChange={(value) => setPrint({ ...print, supportBasePatternSpacing: value })} />
                <AdvancedNumber label="Скорость мостов, мм/с" value={print.bridgeSpeed} min={5} max={200} step={1} onChange={(value) => setPrint({ ...print, bridgeSpeed: value })} />
                <AdvancedNumber label="Поток мостов" value={print.bridgeFlow} min={0.5} max={1.5} step={0.01} onChange={(value) => setPrint({ ...print, bridgeFlow: value })} />
                <AdvancedNumber label="Flow ratio" value={print.flowRatio} min={0.5} max={1.5} step={0.01} onChange={(value) => setPrint({ ...print, flowRatio: value })} />
                <AdvancedNumber label="Pressure Advance" value={print.pressureAdvance} min={0} max={2} step={0.001} onChange={(value) => setPrint({ ...print, pressureAdvance: value })} />
                <AdvancedNumber label="Ретракт, мм" value={print.retractionLength} min={0} max={15} step={0.05} onChange={(value) => setPrint({ ...print, retractionLength: value })} />
                <AdvancedNumber label="Скорость ретракта" value={print.retractionSpeed} min={5} max={100} step={1} onChange={(value) => setPrint({ ...print, retractionSpeed: value })} />
                <AdvancedNumber label="Z-hop, мм" value={print.zHop} min={0} max={5} step={0.01} onChange={(value) => setPrint({ ...print, zHop: value })} />
                <AdvancedNumber label="Макс. объёмный поток" value={print.maxVolumetricSpeed} min={1} max={100} step={0.5} onChange={(value) => setPrint({ ...print, maxVolumetricSpeed: value })} />
                <AdvancedNumber label="Температура сопла, °C" value={print.nozzleTemp} min={150} max={350} step={1} onChange={(value) => setPrint({ ...print, nozzleTemp: value })} />
                <AdvancedNumber label="Температура стола, °C" value={print.bedTemp} min={0} max={120} step={1} onChange={(value) => setPrint({ ...print, bedTemp: value })} />
                <AdvancedNumber label="Мин. обдув, %" value={print.fanMin} min={0} max={100} step={1} onChange={(value) => setPrint({ ...print, fanMin: value })} />
                <AdvancedNumber label="Макс. обдув, %" value={print.fanMax} min={0} max={100} step={1} onChange={(value) => setPrint({ ...print, fanMax: value })} />
                <AdvancedNumber label="Обдув 1-го слоя, %" value={print.firstLayerFan} min={0} max={100} step={1} onChange={(value) => setPrint({ ...print, firstLayerFan: value })} />
                <AdvancedNumber label="Внешняя стенка, мм/с" value={print.outerWallSpeed} min={5} max={500} step={1} onChange={(value) => setPrint({ ...print, outerWallSpeed: value })} />
                <AdvancedNumber label="Внутренняя стенка, мм/с" value={print.innerWallSpeed} min={5} max={500} step={1} onChange={(value) => setPrint({ ...print, innerWallSpeed: value })} />
                <AdvancedNumber label="Заполнение, мм/с" value={print.infillSpeed} min={5} max={500} step={1} onChange={(value) => setPrint({ ...print, infillSpeed: value })} />
                <AdvancedNumber label="Перемещения, мм/с" value={print.travelSpeed} min={5} max={500} step={1} onChange={(value) => setPrint({ ...print, travelSpeed: value })} />
                <AdvancedNumber label="Первый слой, мм/с" value={print.initialLayerSpeed} min={5} max={500} step={1} onChange={(value) => setPrint({ ...print, initialLayerSpeed: value })} />
                <AdvancedNumber label="Ускорение" value={print.acceleration} min={100} max={20000} step={100} onChange={(value) => setPrint({ ...print, acceleration: value })} />
                <AdvancedNumber label="Jerk" value={print.jerk} min={1} max={50} step={1} onChange={(value) => setPrint({ ...print, jerk: value })} />
                <AdvancedNumber label="Skirt, контуры" value={print.skirtLoops} min={0} max={10} step={1} onChange={(value) => setPrint({ ...print, skirtLoops: value })} />
                <AdvancedNumber label="Raft, слои" value={print.raftLayers} min={0} max={10} step={1} onChange={(value) => setPrint({ ...print, raftLayers: value })} />
                <AdvancedNumber label="Зазор brim, мм" value={print.brimGap} min={0} max={5} step={0.01} onChange={(value) => setPrint({ ...print, brimGap: value })} />
              </div>
            </details>
          </article>

          <article className="settings-card compact-info-card">
            <div className="settings-card-head">
              <span className="settings-card-icon amber"><Wrench size={21} /></span>
              <div><h2>Диагностика среды</h2><p>Что реально доступно этой сборке</p></div>
            </div>
            <div className="environment-list">
              <div><CheckCircle2 size={16} /><span>AI-модель</span><strong>{aiStatus.model}</strong></div>
              <div>{aiStatus.visionAvailable ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}<span>Vision</span><strong>{aiStatus.visionModel ?? 'не настроена'}</strong></div>
              <div>{orcaStatus.available ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}<span>OrcaSlicer</span><strong>{orcaStatus.version ?? 'не найден'}</strong></div>
              <div><CheckCircle2 size={16} /><span>STL / 3MF</span><strong>встроенный импорт</strong></div>
              <div><CheckCircle2 size={16} /><span>3D-просмотр</span><strong>Three.js / WebGL</strong></div>
            </div>
            <div className="settings-footnote">Путь к принтеру и физическая печать в этой версии не запускаются: после проверки G-code файл можно открыть в OrcaSlicer.</div>
          </article>
        </section>
      </div>
    </main>
  )
}

function StatusPill({ ready, text }: { ready: boolean; text: string }) {
  return <span className={`status-pill ${ready ? 'ready' : 'bad'}`}>{ready ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}{text}</span>
}

function InfoIcon() {
  return <span className="info-dot">i</span>
}

function AdvancedNumber({
  label,
  value,
  min,
  max,
  step,
  onChange
}: {
  label: string
  value: number | undefined
  min: number
  max: number
  step: number
  onChange: (value: number | undefined) => void
}) {
  return (
    <label className="field-label">
      {label}
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        value={value ?? ''}
        onChange={(event) => {
          const raw = event.target.value
          onChange(raw === '' ? undefined : Number(raw))
        }}
      />
    </label>
  )
}
