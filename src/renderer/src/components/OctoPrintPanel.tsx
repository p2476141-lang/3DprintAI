import { useState, type JSX } from 'react'
import { Info, LoaderCircle, Network, Plug, RefreshCw, Trash2, Upload, Play, Pause, Square, FileCode2, Usb } from 'lucide-react'
import type { BootstrapData, OctoPrintDevice, PrinterTransportId } from '../../../shared/types'
import { preferredTransports } from '../../../shared/printerTransports'
import './OctoPrintPanel.css'

interface OctoPrintPanelProps {
  devices: OctoPrintDevice[]
  notify: (tone: 'success' | 'error' | 'info', text: string) => void
  onBootstrap: (data: BootstrapData) => void
}

function connectionLabel(device: OctoPrintDevice): string {
  switch (device.connection) {
    case 'online': return 'В сети'
    case 'connecting': return 'Подключение…'
    case 'auth_required': return 'Неверный API-ключ'
    case 'error': return 'Ошибка'
    default: return 'Не подключён'
  }
}

function protocolLabel(device: OctoPrintDevice): string {
  if (device.transport === 'qidi') return 'QIDI · Moonraker'
  if (device.transport === 'prusalink') return 'PrusaLink'
  if (device.transport === 'moonraker' || device.protocol === 'moonraker') return 'Moonraker / Klipper'
  if (device.transport === 'octoprint' || device.protocol === 'octoprint') return 'OctoPrint'
  return 'HTTP'
}

function statusLabel(device: OctoPrintDevice): string {
  switch (device.status) {
    case 'idle': return 'Ожидает'
    case 'preparing': return 'Подготовка'
    case 'printing': return 'Печать'
    case 'paused': return 'Пауза'
    case 'finished': return 'Завершено'
    case 'failed': return 'Ошибка'
    case 'cancelled': return 'Отменено'
    default: return 'Нет данных'
  }
}

export function OctoPrintPanel({ devices, notify, onBootstrap }: OctoPrintPanelProps): JSX.Element {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [transport, setTransport] = useState<PrinterTransportId | 'auto'>('auto')
  const [manufacturer, setManufacturer] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [confirmed, setConfirmed] = useState<Record<string, string>>({})
  const [uploaded, setUploaded] = useState<Record<string, string>>({})

  async function refresh(): Promise<void> {
    onBootstrap(await window.api.getBootstrap())
  }

  async function add(): Promise<void> {
    setBusy('add')
    try {
      const result = await window.api.octoPrintAdd({ name, baseUrl, apiKey, transport: transport === 'auto' ? undefined : transport })
      if (!result.ok) throw new Error(result.error)
      setName('')
      setBaseUrl('')
      setApiKey('')
      setOpen(false)
      await refresh()
      notify('success', 'HTTP-принтер добавлен. Нажмите «Подключить».')
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(null)
    }
  }

  async function run(deviceId: string, action: () => Promise<{ ok: boolean; error?: string }>, success: string): Promise<void> {
    setBusy(deviceId)
    try {
      const result = await action()
      if (!result.ok) throw new Error(result.error)
      await refresh()
      notify('success', success)
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(null)
    }
  }

  async function upload(device: OctoPrintDevice): Promise<void> {
    setBusy(device.id)
    try {
      const picked = await window.api.octoPrintPickGcode()
      if (!picked.ok) throw new Error(picked.error)
      if (!picked.data) return
      const result = await window.api.octoPrintUpload(device.id, picked.data)
      if (!result.ok) throw new Error(result.error)
      setUploaded((current) => ({ ...current, [device.id]: result.data!.remoteName }))
      notify('success', `G-code загружен: ${result.data!.remoteName}`)
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="octoprint-panel">
      <div className="octoprint-head">
        <div>
          <h3><Plug size={16} /> Другие принтеры · адаптеры подключения</h3>
          <p>OctoPrint, Moonraker/Klipper, QIDI и PrusaLink по URL и API-ключу. Для каждого протокола показываются только реально поддерживаемые действия.</p>
        </div>
        <button className="secondary-button" onClick={() => setOpen((value) => !value)}>{open ? 'Свернуть' : 'Добавить'}</button>
      </div>

      <details className="other-printers-guide" open>
        <summary><Info size={15} /> Как подключить принтер другого производителя</summary>
        <div className="other-printers-guide-body">
          <div className="other-printers-path">
            <span className="other-printers-icon"><Usb size={17} /></span>
            <div>
              <strong>OctoPrint (USB или LAN)</strong>
              <p>Подойдёт для Creality, Prusa, Anycubic и большинства Marlin-принтеров. Установите OctoPrint на Raspberry Pi/мини-ПК, подключите принтер по USB, создайте API-ключ в настройках OctoPrint и добавьте сюда URL и ключ.</p>
            </div>
          </div>
          <div className="other-printers-path">
            <span className="other-printers-icon"><Network size={17} /></span>
            <div>
              <strong>Moonraker / Klipper и QIDI</strong>
              <p>Укажите URL Moonraker (обычно порт 7125). API-ключ нужен, только если он включён. QIDI подключается через Moonraker; QIDI Box пока не поддерживается.</p>
            </div>
          </div>
          <div className="other-printers-path">
            <span className="other-printers-icon"><FileCode2 size={17} /></span>
            <div>
              <strong>PrusaLink</strong>
              <p>Для Prusa MK3/MK4/MINI с PrusaLink. Нужны URL принтера и API-ключ. Доступны загрузка G-code, запуск, пауза и отмена.</p>
            </div>
          </div>
          <div className="other-printers-path">
            <span className="other-printers-icon"><FileCode2 size={17} /></span>
            <div>
              <strong>Профили Creality / Prusa / Anycubic</strong>
              <p>Эти профили есть в каталоге для нарезки. Для запуска нужен поддерживаемый адаптер: OctoPrint, Moonraker, PrusaLink или ручная отправка файла.</p>
            </div>
          </div>
          <div className="other-printers-note">
            <strong>Важно:</strong> приложение не находит эти принтеры автоматически — добавление идёт через URL. Если у принтера есть только облако производителя, локального API может не быть; тогда нужен отдельный хост (OctoPrint/Moonraker) или печать с SD-карты.
          </div>
        </div>
      </details>

      {open && (
        <div className="octoprint-add">
          <label><span>Название</span><input value={name} onChange={(event) => setName(event.target.value)} placeholder="Ender 3 · мастерская" /></label>
          <label><span>URL API</span><input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="http://192.168.1.50:5000 или :7125" /></label>
          <label><span>Производитель</span>
            <select value={manufacturer} onChange={(event) => {
              const value = event.target.value
              setManufacturer(value)
              const next = preferredTransports(value)[0]
              setTransport(next === 'bambu' ? 'auto' : (next ?? 'auto'))
            }}>
              <option value="">Не выбран</option>
              <option value="Bambu Lab">Bambu Lab</option>
              <option value="Prusa">Prusa</option>
              <option value="QIDI">QIDI</option>
              <option value="Creality">Creality</option>
              <option value="Anycubic">Anycubic</option>
              <option value="Flashforge">Flashforge</option>
              <option value="Elegoo">Elegoo</option>
              <option value="Klipper">Klipper</option>
              <option value="Marlin">Marlin</option>
            </select>
            <small className="field-hint">
              {manufacturer === 'Bambu Lab'
                ? 'Bambu Lab добавляется в отдельном разделе «Bambu Lab».'
                : manufacturer === 'Anycubic' || manufacturer === 'Flashforge' || manufacturer === 'Elegoo'
                  ? 'Нативный протокол пока не реализован; предложен OctoPrint/Moonraker, если принтер его поддерживает.'
                  : manufacturer === 'Creality'
                    ? 'CrealityPrint экспериментальный; при проблемах используйте OctoPrint/Moonraker.'
                    : 'Программа предложит первый реально поддерживаемый способ подключения.'}
            </small>
          </label>
          <label><span>Протокол</span>
            <select value={transport} onChange={(event) => setTransport(event.target.value as PrinterTransportId | 'auto')}>
              <option value="auto">Определить автоматически (OctoPrint/Moonraker)</option>
              <option value="octoprint">OctoPrint</option>
              <option value="moonraker">Moonraker / Klipper</option>
              <option value="qidi">QIDI (Moonraker)</option>
              <option value="prusalink">PrusaLink</option>
              <option value="crealityprint">CrealityPrint (экспериментально)</option>
              <option value="anycubic">Anycubic Kobra S1 LAN (экспериментально)</option>
              <option value="flashforge">Flashforge (экспериментально)</option>
              <option value="elegoo">Elegoo CC2 (экспериментально, только загрузка)</option>
            </select>
          </label>
          <label><span>API-ключ</span><input type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder={transport === 'flashforge' ? 'serialNumber:checkCode' : transport === 'moonraker' || transport === 'qidi' ? 'Можно оставить пустым, если Moonraker без ключа' : 'Из настроек принтера'} /></label>
          <button className="primary-button" disabled={busy === 'add' || !name.trim() || !baseUrl.trim() || ((transport === 'auto' || transport === 'octoprint' || transport === 'prusalink' || transport === 'flashforge') && apiKey.trim().length < 8)} onClick={() => { void add() }}>
            {busy === 'add' ? <LoaderCircle size={15} className="spin" /> : <Plug size={15} />} Добавить
          </button>
        </div>
      )}

      {devices.length === 0 ? (
        <div className="octoprint-empty">Пока нет HTTP-принтеров. Добавьте URL и API-ключ, если на принтере уже установлен OctoPrint или Moonraker.</div>
      ) : (
        <div className="octoprint-list">
          {devices.map((device) => (
            <article className={`octoprint-card ${device.connection}`} key={device.id}>
              <div className="octoprint-card-head">
                <div>
                  <strong>{device.name}</strong>
                  <span>{device.baseUrl} · {protocolLabel(device)}</span>
                </div>
                <span className={`octoprint-badge ${device.connection}`}>{connectionLabel(device)}</span>
              </div>
              <div className="octoprint-facts">
                <span>Состояние: <b>{statusLabel(device)}</b></span>
                <span>Сопло: <b>{device.nozzleTemp ?? '—'}°</b> / цель {device.nozzleTarget ?? '—'}°</span>
                <span>Стол: <b>{device.bedTemp ?? '—'}°</b> / цель {device.bedTarget ?? '—'}°</span>
                <span>Прогресс: <b>{device.progress == null ? '—' : `${Math.round(device.progress)}%`}</b></span>
                {device.jobName && <span>Файл: <b>{device.jobName}</b></span>}
              </div>
              {device.error && <div className="octoprint-error">{device.error}</div>}
              <div className="octoprint-actions">
                {device.connection !== 'online' ? (
                  <button className="secondary-button" disabled={busy === device.id} onClick={() => { void run(device.id, () => window.api.octoPrintConnect(device.id), 'OctoPrint подключён') }}>
                    {busy === device.id ? <LoaderCircle size={14} className="spin" /> : <Plug size={14} />} Подключить
                  </button>
                ) : (
                  <button className="secondary-button" disabled={busy === device.id} onClick={() => { void run(device.id, () => window.api.octoPrintRefresh(device.id), 'Статус обновлён') }}><RefreshCw size={14} /> Обновить</button>
                )}
                <button className="secondary-button" disabled={busy === device.id || device.connection !== 'online' || device.capabilities?.upload === false} onClick={() => { void upload(device) }}><Upload size={14} /> Выбрать G-code</button>
                {device.status === 'printing' && <button className="secondary-button" disabled={busy === device.id || device.capabilities?.pause === false} onClick={() => { void run(device.id, () => window.api.octoPrintControl(device.id, 'pause'), 'Пауза отправлена') }}><Pause size={14} /> Пауза</button>}
                {device.status === 'paused' && <button className="secondary-button" disabled={busy === device.id || device.capabilities?.pause === false} onClick={() => { void run(device.id, () => window.api.octoPrintControl(device.id, 'resume'), 'Продолжение отправлено') }}><Play size={14} /> Продолжить</button>}
                {(device.status === 'printing' || device.status === 'paused') && <button className="secondary-button danger" disabled={busy === device.id || device.capabilities?.cancel === false} onClick={() => { void run(device.id, () => window.api.octoPrintControl(device.id, 'cancel'), 'Отмена отправлена') }}><Square size={14} /> Отмена</button>}
                <button className="icon-button" title="Удалить" disabled={busy === device.id} onClick={() => { void run(device.id, () => window.api.octoPrintRemove(device.id), 'HTTP-принтер удалён') }}><Trash2 size={14} /></button>
              </div>
              {uploaded[device.id] && (
                <div className="octoprint-start">
                  <div><FileCode2 size={14} /> Загружен файл: <b>{uploaded[device.id]}</b></div>
                  <input value={confirmed[device.id] ?? ''} onChange={(event) => setConfirmed((current) => ({ ...current, [device.id]: event.target.value }))} placeholder="Введите ПЕЧАТЬ" />
                  <button className="primary-button" disabled={busy === device.id || device.capabilities?.start === false || confirmed[device.id]?.trim().toUpperCase() !== 'ПЕЧАТЬ'} onClick={() => {
                    void run(device.id, () => window.api.octoPrintStart(device.id, uploaded[device.id], confirmed[device.id] ?? ''), 'Команда печати отправлена')
                    setConfirmed((current) => ({ ...current, [device.id]: '' }))
                  }}><Play size={14} /> Начать печать</button>
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  )
}