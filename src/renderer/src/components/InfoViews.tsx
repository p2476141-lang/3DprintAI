import { useEffect, useState } from 'react'
import {
  Box, Camera, CheckCircle2, ChevronRight, Cpu, Download, ExternalLink, FileCode2, Github, Info, Layers3, LoaderCircle, Palette, Printer, RefreshCw, RotateCcw, Send, ShieldCheck,
  SlidersHorizontal, Sparkles, Star, Wrench
} from 'lucide-react'
import type { BootstrapData, CalibrationKind, PendingMaintenanceRecord, ProjectState, UpdateStatus } from '../../../shared/types'
import type { AppView } from './Sidebar'
import telegramQr from '../assets/telegram-qr-styled.png'

export function CalibrationView({ data, project, onProject, onBootstrap, notify, onNavigate }: {
  data: BootstrapData
  project: ProjectState
  onProject: (project: ProjectState) => void
  onBootstrap: (data: BootstrapData) => void
  notify: (tone: 'success' | 'error' | 'info', text: string) => void
  onNavigate: (view: AppView) => void
}) {
  const [busy, setBusy] = useState(false)
  const [created, setCreated] = useState(false)
  const [kind, setKind] = useState<CalibrationKind>('flow')
  const [value, setValue] = useState('')
  const [note, setNote] = useState('')
  const [applying, setApplying] = useState(false)
  const [pending, setPending] = useState<PendingMaintenanceRecord | null>(null)
  const [confirming, setConfirming] = useState(false)

  const currentValue = kind === 'flow' ? project.settings.flowRatio
    : kind === 'pressure_advance' ? project.settings.pressureAdvance
      : kind === 'temperature' ? project.settings.nozzleTemp
        : kind === 'retraction' ? project.settings.retractionLength
          : project.settings.maxVolumetricSpeed
  const calibrationSource = kind === 'pressure_advance'
    ? 'https://github.com/OrcaSlicer/OrcaSlicer/wiki/Pressure-Advance'
    : 'https://github.com/OrcaSlicer/OrcaSlicer/wiki/Calibration'

  async function createCube(): Promise<void> {
    setBusy(true)
    const result = await window.api.createCalibrationCube()
    setBusy(false)
    if (result.ok && result.data) {
      onProject(result.data)
      setCreated(true)
      notify('success', 'OrcaCube v2 добавлен в проект.')
    } else notify('error', result.error ?? 'Не удалось добавить OrcaCube.')
  }

  async function openOrca(): Promise<void> {
    const result = await window.api.openOrcaSlicer()
    if (result.ok) notify('info', 'OrcaSlicer открыт. Выберите Calibration в меню.')
    else notify('error', result.error ?? 'Не удалось открыть OrcaSlicer.')
  }

  async function applyCalibration(): Promise<void> {
    const numeric = Number(value.replace(',', '.'))
    if (!Number.isFinite(numeric)) {
      notify('error', 'Введите измеренное числовое значение.')
      return
    }
    setApplying(true)
    try {
      const result = await window.api.applyCalibrationResult({ kind, value: numeric, note, deviceId: project.deviceId })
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

  return (
    <main className="page-view">
      <header className="page-header">
        <div><h1>Калибровки</h1><p>Проверка точности и базовые тесты для вашего принтера</p></div>
      </header>
      <div className="calibration-layout">
        <section className="calibration-hero">
          <div className="calibration-illustration"><Box size={56} strokeWidth={1.2} /><span className="calibration-shadow" /></div>
          <div>
            <span className="eyebrow">Реальный тест-объект OrcaSlicer</span>
            <h2>OrcaCube v2</h2>
            <p>Загружает настоящий калибровочный OrcaCube v2 из файла <code>resources/samples/OrcaCube-v2.3mf</code> и добавляет его в проект. Модель содержит тестовые элементы OrcaSlicer; после подготовки G-code её можно напечатать и осмотреть размеры, мосты, нависания и качество поверхности.</p>
            <div className="calibration-actions">
              <button className="primary-button" onClick={createCube} disabled={busy}>{busy ? <LoaderCircle size={16} className="spin" /> : <Box size={16} />} Добавить OrcaCube v2</button>
              {created && <button className="secondary-button" onClick={() => onNavigate('models')}>Открыть в модели <ChevronRight size={15} /></button>}
            </div>
            <div className="calibration-note"><Info size={15} /> Это не сгенерированный условный куб: импортируется реальный 3MF-файл, указанный пользователем. Размеры и дефекты геометрии показывает анализ модели.</div>
          </div>
        </section>

        <section className="calibration-card calibration-assistant">
          <div className="calibration-assistant-head">
            <span className="calibration-icon"><SlidersHorizontal size={20} /></span>
            <div>
              <h3>Сохранить результат калибровки</h3>
              <p>AI использует официальную процедуру OrcaSlicer. Тестовую печать выполняете вы; приложение не запускает её автоматически.</p>
            </div>
            <button className="secondary-button" onClick={() => void openOrca()}><ExternalLink size={14} /> Открыть OrcaSlicer</button>
            <button className="link-button" onClick={() => void window.api.openExternal(calibrationSource)}>Официальная процедура <ExternalLink size={12} /></button>
          </div>
          <div className="calibration-form">
            <label className="field-label">Что калибровали
              <select value={kind} onChange={(event) => { setKind(event.target.value as CalibrationKind); setPending(null) }}>
                <option value="flow">Flow Ratio</option>
                <option value="pressure_advance">Pressure Advance</option>
                <option value="temperature">Температура сопла</option>
                <option value="max_volumetric">Максимальный объёмный поток</option>
                <option value="retraction">Длина ретракта</option>
              </select>
            </label>
            <div className="calibration-current">Сейчас: <strong>{currentValue ?? 'не задано'}</strong></div>
            <label className="field-label">Измеренное/выбранное значение
              <input type="number" step="0.001" value={value} onChange={(event) => setValue(event.target.value)} placeholder="например 0.98" />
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

        <div className="calibration-grid">
          <article className="calibration-card">
            <span className="calibration-icon"><Layers3 size={20} /></span>
            <h3>Что проверить после печати</h3>
            <ul>
              <li>Размеры по X/Y/Z сравнить с анализом импортированной модели.</li>
              <li>Мосты, нависания и башни — по элементам OrcaCube.</li>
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
            <p>3dprintAI подготавливает G-code. Физический запуск возможен только на добавленном Bambu-принтере, после отдельного подтверждения в разделе «Принтеры» словом ПЕЧАТЬ; без подтверждения и подтверждения состояния принтера запуск не считается выполненным.</p>
          </article>
        </div>
      </div>
    </main>
  )
}

const RELEASES_URL = 'https://github.com/p2476141-lang/3DprintAI/releases'

function updateMessage(status: UpdateStatus, current: string): string {
  switch (status.state) {
    case 'idle':
      return 'Проверка выполняется автоматически при запуске и каждые 4 часа. Можно проверить вручную.'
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

export function AboutView({ data }: { data: BootstrapData }) {
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>({ state: 'idle' })
  const [checking, setChecking] = useState(false)
  const [installing, setInstalling] = useState(false)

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

  const capabilities = [
    { icon: <Box size={18} />, title: 'Импорт и 3D-просмотр', text: 'STL и 3MF, интерактивная камера, проверка геометрии.' },
    { icon: <Sparkles size={18} />, title: 'AI-технолог', text: `${data.aiStatus.provider} · ${data.aiStatus.model}; реальные вызовы инструментов.` },
    { icon: <Camera size={18} />, title: 'Vision-анализ фото', text: data.aiStatus.visionAvailable ? `${data.aiStatus.visionModel}: дефекты, причины, чтение этикеток.` : 'Vision-модель не подключена.' },
    { icon: <Palette size={18} />, title: 'Материалы', text: `Каталог ${data.materials.length} профилей, собственные материалы и реальные температуры.` },
    { icon: <Printer size={18} />, title: 'Принтеры', text: `${data.devices.length} устройств; Bambu LAN, SSDP, MQTT, AMS и безопасная отправка.` },
    { icon: <Wrench size={18} />, title: 'Сервис и ремонт', text: 'Официальные процедуры Bambu Lab, фото узлов, история обслуживания и регламент по наработке.' },
    { icon: <FileCode2 size={18} />, title: 'OrcaSlicer', text: data.orcaStatus.available ? `Подключён: ${data.orcaStatus.version ?? 'версия не определена'}` : 'Не найден — слайсинг недоступен.' },
    { icon: <Layers3 size={18} />, title: 'G-code', text: 'Реальные слои, траектории, статистика и проверка команд.' }
  ]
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
        <section className="about-capabilities">
          {capabilities.map((item) => (
            <article key={item.title} className="about-capability">
              <span>{item.icon}</span>
              <div><h3>{item.title}</h3><p>{item.text}</p></div>
            </article>
          ))}
        </section>
        <section className="about-notes">
          <h3>Принципы работы</h3>
          <div className="about-note"><CheckCircle2 size={16} /><span>Только реальные результаты инструментов. Если операция не выполнена, программа не сообщает об успехе.</span></div>
          <div className="about-note"><ShieldCheck size={16} /><span>Физический запуск принтера не выполняется AI: пользователь отдельно подтверждает задание словом ПЕЧАТЬ, а успех заявляется только после состояния принтера.</span></div>
          <div className="about-note"><Cpu size={16} /><span>Локальные AI и Vision работают через Ollama; фотографии и модели не передаются в облако без явного выбора другого провайдера.</span></div>
        </section>
        <section className="about-community">
          <article className="about-community-card telegram">
            <div className="community-copy">
              <span className="eyebrow">Наше сообщество</span>
              <h3>3dprintAI в Telegram</h3>
              <p>Обсуждения, обновления, помощь по моделям, принтерам и настройкам. Наведите камеру Telegram на QR-код или откройте ссылку.</p>
              <button className="community-link" onClick={() => void window.api.openExternal('https://t.me/+JmL1YToRr2o3NDUy')}>
                <Send size={15} /> Открыть Telegram <ExternalLink size={13} />
              </button>
            </div>
            <button className="telegram-qr-shell" onClick={() => void window.api.openExternal('https://t.me/+JmL1YToRr2o3NDUy')} aria-label="QR-код Telegram-сообщества 3dprintAI" title="Открыть Telegram-сообщество">
              <img src={telegramQr} alt="QR-код Telegram-сообщества 3dprintAI" width={320} height={320} />
            </button>
          </article>
          <article className="about-community-card github">
            <span className="community-icon"><Github size={20} /></span>
            <div className="community-copy">
              <span className="eyebrow">Открытый исходный код</span>
              <h3>Поддержать проект звездой</h3>
              <p>Проект развивается в открытом репозитории. Поставьте звезду на GitHub, чтобы поддержать разработку и следить за обновлениями.</p>
              <code className="community-url">github.com/p2476141-lang/3DprintAI</code>
              <button className="community-link github-link" onClick={() => void window.api.openExternal('https://github.com/p2476141-lang/3DprintAI')}>
                <Star size={15} /> Поставить звезду на GitHub <ExternalLink size={13} />
              </button>
            </div>
          </article>
        </section>
        <footer className="about-footer">3dprintAI · локальная сборка для Windows · {new Date().getFullYear()}</footer>
      </div>
    </main>
  )
}
