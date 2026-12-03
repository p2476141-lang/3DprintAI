import { useEffect, useState } from 'react'
import {
  Archive, Box, CheckCircle2, Download, ExternalLink, Github, Info, Layers3, LoaderCircle, RefreshCw, RotateCcw, Send, ShieldCheck,
  SlidersHorizontal, Star, Wrench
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
  const [kind, setKind] = useState<CalibrationKind>('flow')
  const [value, setValue] = useState('')
  const [note, setNote] = useState('')
  const [flowChoice, setFlowChoice] = useState<number | null>(null)
  const [printing, setPrinting] = useState(false)
  const [printed, setPrinted] = useState(false)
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

  async function openTest(): Promise<void> {
    const result = await window.api.openCalibrationTest(kind)
    if (result.ok) notify('info', 'РўРµСЃС‚ РѕС‚РєСЂС‹С‚ РІ OrcaSlicer. РќР°Р¶РјРёС‚Рµ В«РџРµС‡Р°С‚СЊВ» вЂ” Рё РІРѕР·РІСЂР°С‰Р°Р№С‚РµСЃСЊ СЃ С„РѕС‚Рѕ.')
    else notify('error', result.error ?? 'РќРµ СѓРґР°Р»РѕСЃСЊ РѕС‚РєСЂС‹С‚СЊ С‚РµСЃС‚ РІ OrcaSlicer.')
  }

  async function printFlow(): Promise<void> {
    setPrinting(true)
    try {
      const result = await window.api.printFlowCalibration()
      if (!result.ok || !result.data) { notify('error', result.error ?? 'РќРµ СѓРґР°Р»РѕСЃСЊ РѕС‚РїСЂР°РІРёС‚СЊ С‚РµСЃС‚ РЅР° РїРµС‡Р°С‚СЊ.'); return }
      setPrinted(true)
      notify('success', `РўРµСЃС‚ РѕС‚РїСЂР°РІР»РµРЅ: ${result.data.blocks.length} Р±Р»РѕРєРѕРІ, ${result.data.layerHeight} РјРј СЃР»РѕР№.`)
    } finally {
      setPrinting(false)
    }
  }

  function pickFlowBlock(modifier: number): void {
    const base = project.settings.flowRatio ?? 1
    setFlowChoice(modifier)
    setValue((base * (1 + modifier / 100)).toFixed(3))
    setNote(`Flow Ratio: РІС‹Р±СЂР°РЅ Р±Р»РѕРє ${modifier > 0 ? '+' : ''}${modifier}%`)
  }

  async function applyCalibration(): Promise<void> {
    const numeric = Number(value.replace(',', '.'))
    if (!Number.isFinite(numeric)) {
      notify('error', 'Р’РІРµРґРёС‚Рµ РёР·РјРµСЂРµРЅРЅРѕРµ С‡РёСЃР»РѕРІРѕРµ Р·РЅР°С‡РµРЅРёРµ.')
      return
    }
    setApplying(true)
    try {
      const result = await window.api.applyCalibrationResult({ kind, value: numeric, note, deviceId: project.deviceId })
      if (!result.ok || !result.data) {
        notify('error', result.error ?? 'РќРµ СѓРґР°Р»РѕСЃСЊ СЃРѕС…СЂР°РЅРёС‚СЊ РєР°Р»РёР±СЂРѕРІРєСѓ.')
        return
      }
      onProject(result.data.project)
      setPending(result.data.pending)
      setValue('')
      setNote('')
      onBootstrap(await window.api.refreshBootstrap())
      notify('success', `Р—РЅР°С‡РµРЅРёРµ СЃРѕС…СЂР°РЅРµРЅРѕ РІ РїСЂРѕРµРєС‚Рµ. ${result.data.pending ? 'Р—Р°РїРёСЃСЊ РѕР±СЃР»СѓР¶РёРІР°РЅРёСЏ РѕР¶РёРґР°РµС‚ РїРѕРґС‚РІРµСЂР¶РґРµРЅРёСЏ.' : 'Р—Р°РїРёСЃСЊ РІ РёСЃС‚РѕСЂРёСЋ РЅРµ СЃРѕР·РґР°РЅР°.'}`)
    } finally {
      setApplying(false)
    }
  }

  async function confirmPending(): Promise<void> {
    if (!pending || !project.deviceId) return
    setConfirming(true)
    try {
      const result = await window.api.confirmMaintenanceRecord(project.deviceId, pending.id)
      if (!result.ok) { notify('error', result.error ?? 'РќРµ СѓРґР°Р»РѕСЃСЊ РїРѕРґС‚РІРµСЂРґРёС‚СЊ Р·Р°РїРёСЃСЊ.'); return }
      setPending(null)
      onBootstrap(await window.api.refreshBootstrap())
      notify('success', 'РљР°Р»РёР±СЂРѕРІРєР° Р·Р°РїРёСЃР°РЅР° РІ С‚РµС…РЅРёС‡РµСЃРєСѓСЋ РёСЃС‚РѕСЂРёСЋ.')
    } finally {
      setConfirming(false)
    }
  }

  return (
    <main className="page-view">
      <header className="page-header">
        <div><h1>РљР°Р»РёР±СЂРѕРІРєРё</h1><p>РџСЂРѕРІРµСЂРєР° С‚РѕС‡РЅРѕСЃС‚Рё Рё Р±Р°Р·РѕРІС‹Рµ С‚РµСЃС‚С‹ РґР»СЏ РІР°С€РµРіРѕ РїСЂРёРЅС‚РµСЂР°</p></div>
      </header>
      <div className="calibration-layout">
        <section className="calibration-hero">
          <div className="calibration-illustration"><SlidersHorizontal size={56} strokeWidth={1.2} /><span className="calibration-shadow" /></div>
          <div>
            <span className="eyebrow">РљР°Р»РёР±СЂРѕРІРєР° Р±РµР· С‡Р°С‚Р°</span>
            <h2>РћС‚РєСЂРѕР№С‚Рµ С‚РµСЃС‚, РЅР°РїРµС‡Р°С‚Р°Р№С‚Рµ, РїСЂРёС€Р»РёС‚Рµ С„РѕС‚Рѕ</h2>
            <p>РџСЂРёР»РѕР¶РµРЅРёРµ РѕС‚РєСЂРѕРµС‚ РІ OrcaSlicer СЂРѕРґРЅРѕР№ С‚РµСЃС‚ РґР»СЏ РІС‹Р±СЂР°РЅРЅРѕР№ РєР°Р»РёР±СЂРѕРІРєРё. РќРёС‡РµРіРѕ РёСЃРєР°С‚СЊ РІ РјРµРЅСЋ РЅРµ РЅСѓР¶РЅРѕ: С‚РµСЃС‚ СѓР¶Рµ РїРµСЂРµРґ РІР°РјРё. РџРѕСЃР»Рµ РїРµС‡Р°С‚Рё РІРІРµРґРёС‚Рµ Р·РЅР°С‡РµРЅРёРµ РёР· С‚РµСЃС‚Р° РЅРёР¶Рµ РёР»Рё РїСЂРёС€Р»РёС‚Рµ С„РѕС‚Рѕ вЂ” AI РІС‹Р±РµСЂРµС‚ СЂРµР·СѓР»СЊС‚Р°С‚.</p>
            <div className="calibration-actions">
              {kind === 'flow' && (
                <button className="primary-button" onClick={() => void printFlow()} disabled={printing}>
                  {printing ? <LoaderCircle size={16} className="spin" /> : <Send size={16} />} РќР°РїРµС‡Р°С‚Р°С‚СЊ С‚РµСЃС‚
                </button>
              )}
              <button className="secondary-button" onClick={() => void openTest()}><ExternalLink size={16} /> РћС‚РєСЂС‹С‚СЊ РІ Orca</button>
            </div>
            <div className="calibration-note"><Info size={15} /> {printed ? 'РўРµСЃС‚ РїРµС‡Р°С‚Р°РµС‚СЃСЏ. РџРѕСЃР»Рµ РїРµС‡Р°С‚Рё РІС‹Р±РµСЂРёС‚Рµ Р±Р»РѕРє, РєРѕС‚РѕСЂС‹Р№ РІС‹РіР»СЏРґРёС‚ Р»СѓС‡С€Рµ РІСЃРµРіРѕ.' : 'РўРµСЃС‚ СЂРѕРґРЅРѕР№, РєР°С‡РµСЃС‚РІРѕ Orca. РћРґРёРЅ РєР»РёРє вЂ” Рё С‚РµСЃС‚ СѓС…РѕРґРёС‚ РЅР° РїСЂРёРЅС‚РµСЂ.'}</div>
          </div>
        </section>

        <section className="calibration-card calibration-assistant">
          <div className="calibration-assistant-head">
            <span className="calibration-icon"><SlidersHorizontal size={20} /></span>
            <div>
              <h3>РЎРѕС…СЂР°РЅРёС‚СЊ СЂРµР·СѓР»СЊС‚Р°С‚ РєР°Р»РёР±СЂРѕРІРєРё</h3>
              <p>РћРґРёРЅ С‚РµСЃС‚ вЂ” РѕРґРЅРѕ Р·РЅР°С‡РµРЅРёРµ. РќР°РїРµС‡Р°С‚Р°Р№С‚Рµ С‚РµСЃС‚, РїРѕСЃРјРѕС‚СЂРёС‚Рµ СЂРµР·СѓР»СЊС‚Р°С‚ Рё СЃРѕС…СЂР°РЅРёС‚Рµ РµРіРѕ Р·РґРµСЃСЊ.</p>
            </div>
            <button className="secondary-button" onClick={() => void openTest()}><ExternalLink size={14} /> РћС‚РєСЂС‹С‚СЊ С‚РµСЃС‚</button>
            <button className="link-button" onClick={() => void window.api.openExternal(calibrationSource)}>РћС„РёС†РёР°Р»СЊРЅР°СЏ РїСЂРѕС†РµРґСѓСЂР° <ExternalLink size={12} /></button>
          </div>
          <div className="calibration-form">
            <label className="field-label">Р§С‚Рѕ РєР°Р»РёР±СЂРѕРІР°Р»Рё
              <select value={kind} onChange={(event) => { setKind(event.target.value as CalibrationKind); setPending(null); setFlowChoice(null); setValue(''); setNote('') }}>
                <option value="flow">Flow Ratio</option>
                <option value="pressure_advance">Pressure Advance</option>
                <option value="temperature">РўРµРјРїРµСЂР°С‚СѓСЂР° СЃРѕРїР»Р°</option>
                <option value="max_volumetric">РњР°РєСЃРёРјР°Р»СЊРЅС‹Р№ РѕР±СЉС‘РјРЅС‹Р№ РїРѕС‚РѕРє</option>
                <option value="retraction">Р”Р»РёРЅР° СЂРµС‚СЂР°РєС‚Р°</option>
              </select>
            </label>
            <div className="calibration-current">РЎРµР№С‡Р°СЃ: <strong>{currentValue ?? 'РЅРµ Р·Р°РґР°РЅРѕ'}</strong></div>
            {kind === 'flow' && (
              <div className="flow-block-picker">
                <span>РљР°РєРѕР№ Р±Р»РѕРє РІС‹РіР»СЏРґРёС‚ Р»СѓС‡С€Рµ РІСЃРµРіРѕ?</span>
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
            <label className="field-label">{kind === 'flow' ? 'РќРѕРІС‹Р№ Flow Ratio (СЂР°СЃСЃС‡РёС‚Р°РЅ)' : 'РР·РјРµСЂРµРЅРЅРѕРµ/РІС‹Р±СЂР°РЅРЅРѕРµ Р·РЅР°С‡РµРЅРёРµ'}
              <input
                type="number"
                step="0.001"
                value={value}
                onChange={(event) => setValue(event.target.value)}
                placeholder={kind === 'flow' ? 'РІС‹Р±РµСЂРёС‚Рµ Р±Р»РѕРє РІС‹С€Рµ' : 'РЅР°РїСЂРёРјРµСЂ 0.98'}
                readOnly={kind === 'flow'}
              />
            </label>
            <label className="field-label">РџСЂРёРјРµС‡Р°РЅРёРµ<input value={note} onChange={(event) => setNote(event.target.value)} placeholder="РјРѕРґРµР»СЊ, РјРµС‚РѕРґ, СЂРµР·СѓР»СЊС‚Р°С‚" /></label>
          </div>
          <div className="calibration-assistant-actions">
            <span>РџРѕСЃР»Рµ СЃРѕС…СЂР°РЅРµРЅРёСЏ РЅСѓР¶РµРЅ РЅРѕРІС‹Р№ СЃР»Р°Р№СЃРёРЅРі. Р—РЅР°С‡РµРЅРёРµ РІРЅРµ TDS РјР°С‚РµСЂРёР°Р»Р° Р±СѓРґРµС‚ РѕС‚РєР»РѕРЅРµРЅРѕ.</span>
            <button className="primary-button" onClick={() => void applyCalibration()} disabled={applying}>{applying ? <LoaderCircle size={15} className="spin" /> : <CheckCircle2 size={15} />} РЎРѕС…СЂР°РЅРёС‚СЊ Р·РЅР°С‡РµРЅРёРµ</button>
          </div>
          {pending && (
            <div className="calibration-pending">
              <span><ShieldCheck size={15} /> Р—Р°РїРёСЃСЊ В«{pending.title}В» РѕР¶РёРґР°РµС‚ РІР°С€РµРіРѕ РїРѕРґС‚РІРµСЂР¶РґРµРЅРёСЏ.</span>
              <button className="primary-button" onClick={() => void confirmPending()} disabled={confirming}>{confirming ? <LoaderCircle size={14} className="spin" /> : <CheckCircle2 size={14} />} РџРѕРґС‚РІРµСЂРґРёС‚СЊ Р·Р°РїРёСЃСЊ</button>
            </div>
          )}
        </section>

        <div className="calibration-grid">
          <article className="calibration-card">
            <span className="calibration-icon"><Layers3 size={20} /></span>
            <h3>Р§С‚Рѕ РїСЂРѕРІРµСЂРёС‚СЊ РїРѕСЃР»Рµ РїРµС‡Р°С‚Рё</h3>
            <ul>
              <li>Р Р°Р·РјРµСЂС‹ РїРѕ X/Y/Z СЃСЂР°РІРЅРёС‚СЊ СЃ Р°РЅР°Р»РёР·РѕРј РёРјРїРѕСЂС‚РёСЂРѕРІР°РЅРЅРѕР№ РјРѕРґРµР»Рё.</li>
              <li>РњРѕСЃС‚С‹, РЅР°РІРёСЃР°РЅРёСЏ Рё Р±Р°С€РЅРё вЂ” РїРѕ СЌР»РµРјРµРЅС‚Р°Рј С‚РµСЃС‚РѕРІРѕР№ РјРѕРґРµР»Рё.</li>
              <li>РЎС‚РµРЅРєРё, СѓРіР»С‹ Рё РїРѕРІРµСЂС…РЅРѕСЃС‚СЊ вЂ” СЂР°РІРЅРѕРјРµСЂРЅРѕСЃС‚СЊ СЌРєСЃС‚СЂСѓР·РёРё Рё РѕС…Р»Р°Р¶РґРµРЅРёСЏ.</li>
            </ul>
          </article>
          <article className="calibration-card">
            <span className="calibration-icon"><Wrench size={20} /></span>
            <h3>РўРµРєСѓС‰РёР№ РїСЂРёРЅС‚РµСЂ</h3>
            <p>{data.printers.find((p) => p.id === project.printerId)?.name}</p>
            <span className="calibration-meta">РЎРѕРїР»Рѕ {data.printers.find((p) => p.id === project.printerId)?.nozzleDiameter} РјРј В· СЃС‚РѕР» {data.printers.find((p) => p.id === project.printerId)?.buildVolume.x}Г—{data.printers.find((p) => p.id === project.printerId)?.buildVolume.y} РјРј</span>
          </article>
          <article className="calibration-card warning-card">
            <span className="calibration-icon"><ShieldCheck size={20} /></span>
            <h3>Р‘РµР·РѕРїР°СЃРЅРѕСЃС‚СЊ</h3>
            <p>3dprintAI РїРѕРґРіРѕС‚Р°РІР»РёРІР°РµС‚ G-code. Р¤РёР·РёС‡РµСЃРєРёР№ Р·Р°РїСѓСЃРє РІРѕР·РјРѕР¶РµРЅ С‚РѕР»СЊРєРѕ РЅР° РґРѕР±Р°РІР»РµРЅРЅРѕРј Bambu-РїСЂРёРЅС‚РµСЂРµ, РїРѕСЃР»Рµ РѕС‚РґРµР»СЊРЅРѕРіРѕ РїРѕРґС‚РІРµСЂР¶РґРµРЅРёСЏ РІ СЂР°Р·РґРµР»Рµ В«РџСЂРёРЅС‚РµСЂС‹В» СЃР»РѕРІРѕРј РџР•Р§РђРўР¬; Р±РµР· РїРѕРґС‚РІРµСЂР¶РґРµРЅРёСЏ Рё РїРѕРґС‚РІРµСЂР¶РґРµРЅРёСЏ СЃРѕСЃС‚РѕСЏРЅРёСЏ РїСЂРёРЅС‚РµСЂР° Р·Р°РїСѓСЃРє РЅРµ СЃС‡РёС‚Р°РµС‚СЃСЏ РІС‹РїРѕР»РЅРµРЅРЅС‹Рј.</p>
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
      return 'РџСЂРѕРІРµСЂРєР° РІС‹РїРѕР»РЅСЏРµС‚СЃСЏ Р°РІС‚РѕРјР°С‚РёС‡РµСЃРєРё РїСЂРё Р·Р°РїСѓСЃРєРµ РїСЂРёР»РѕР¶РµРЅРёСЏ. РњРѕР¶РЅРѕ РїСЂРѕРІРµСЂРёС‚СЊ РІСЂСѓС‡РЅСѓСЋ.'
    case 'checking':
      return 'РџСЂРѕРІРµСЂСЏРµРј РѕР±РЅРѕРІР»РµРЅРёСЏвЂ¦'
    case 'not-available':
      return `РЈ РІР°СЃ РїРѕСЃР»РµРґРЅСЏСЏ РІРµСЂСЃРёСЏ ${status.version}.`
    case 'available':
      return `Р”РѕСЃС‚СѓРїРЅР° РІРµСЂСЃРёСЏ ${status.version}. РЎРєР°С‡РёРІР°РµРј РѕР±РЅРѕРІР»РµРЅРёРµвЂ¦`
    case 'downloading':
      return `РЎРєР°С‡РёРІР°РµРј РѕР±РЅРѕРІР»РµРЅРёРµ${status.version ? ` ${status.version}` : ''}: ${status.percent}%.`
    case 'downloaded':
      return `Р’РµСЂСЃРёСЏ ${status.version} СЃРєР°С‡Р°РЅР°. РџРµСЂРµР·Р°РїСѓСЃС‚РёС‚Рµ РїСЂРёР»РѕР¶РµРЅРёРµ, С‡С‚РѕР±С‹ СѓСЃС‚Р°РЅРѕРІРёС‚СЊ РµС‘.`
    case 'error':
      return status.message
    case 'disabled':
      return status.message
    case 'portable':
      return 'Portable-СЃР±РѕСЂРєР° РЅРµ РѕР±РЅРѕРІР»СЏРµС‚СЃСЏ Р°РІС‚РѕРјР°С‚РёС‡РµСЃРєРё. РЎРєР°С‡Р°Р№С‚Рµ РЅРѕРІСѓСЋ РІРµСЂСЃРёСЋ СЃ GitHub Releases.'
    default:
      return `Р’РµСЂСЃРёСЏ ${current}.`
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
      if (!result.ok || !result.data) setUpdateStatus({ state: 'error', message: result.error ?? 'РќРµ СѓРґР°Р»РѕСЃСЊ РїСЂРѕРІРµСЂРёС‚СЊ РѕР±РЅРѕРІР»РµРЅРёСЏ.' })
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
      setUpdateStatus({ state: 'error', message: result.error ?? 'РќРµ СѓРґР°Р»РѕСЃСЊ СѓСЃС‚Р°РЅРѕРІРёС‚СЊ РѕР±РЅРѕРІР»РµРЅРёРµ.' })
    }
  }

  async function saveDiagnostics(): Promise<void> {
    setSavingDiagnostics(true)
    try {
      const result = await window.api.saveDiagnostics()
      if (!result.ok) {
        notify('error', result.error ?? 'РќРµ СѓРґР°Р»РѕСЃСЊ СЃРѕР±СЂР°С‚СЊ РґРёР°РіРЅРѕСЃС‚РёРєСѓ.')
        return
      }
      if (result.data) notify('success', `Р”РёР°РіРЅРѕСЃС‚РёРєР° СЃРѕС…СЂР°РЅРµРЅР°: ${result.data.path}`)
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error))
    } finally {
      setSavingDiagnostics(false)
    }
  }

  return (
    <main className="page-view">
      <header className="page-header">
        <div><h1>Рћ РїСЂРѕРіСЂР°РјРјРµ</h1><p>3dprintAI вЂ” AI-С‚РµС…РЅРѕР»РѕРі РґР»СЏ РїРѕРґРіРѕС‚РѕРІРєРё 3D-РјРѕРґРµР»РµР№ Рє РїРµС‡Р°С‚Рё</p></div>
        <span className="version-chip">Р’РµСЂСЃРёСЏ {data.appVersion}</span>
      </header>
      <div className="about-layout">
        <section className="about-hero">
          <div className="about-logo"><Box size={38} /><span /></div>
          <div>
            <h2>3dprintAI</h2>
            <p>Р•РґРёРЅРѕРµ СЂР°Р±РѕС‡РµРµ РїСЂРѕСЃС‚СЂР°РЅСЃС‚РІРѕ, РІ РєРѕС‚РѕСЂРѕРј AI РїРѕРЅРёРјР°РµС‚ Р·Р°РґР°С‡Сѓ, РІС‹Р·С‹РІР°РµС‚ СЂРµР°Р»СЊРЅС‹Рµ РёРЅСЃС‚СЂСѓРјРµРЅС‚С‹ Рё РѕР±СЉСЏСЃРЅСЏРµС‚ СЂРµР·СѓР»СЊС‚Р°С‚ РїСЂРѕСЃС‚С‹Рј СЏР·С‹РєРѕРј.</p>
          </div>
        </section>
        <section className="about-updates" aria-live="polite">
          <div className="about-updates-copy">
            <span className="eyebrow">РћР±РЅРѕРІР»РµРЅРёСЏ</span>
            <h3>{updateStatus.state === 'downloaded' ? `Р’РµСЂСЃРёСЏ ${updateStatus.version} РіРѕС‚РѕРІР°` : `Р’РµСЂСЃРёСЏ ${data.appVersion}`}</h3>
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
                {installing ? <LoaderCircle size={15} className="spin" /> : <RotateCcw size={15} />} РџРµСЂРµР·Р°РїСѓСЃС‚РёС‚СЊ Рё СѓСЃС‚Р°РЅРѕРІРёС‚СЊ
              </button>
            ) : updateStatus.state === 'portable' ? (
              <button className="primary-button" onClick={() => void window.api.openExternal(RELEASES_URL)}>
                <Download size={15} /> РЎРєР°С‡Р°С‚СЊ РЅРѕРІСѓСЋ РІРµСЂСЃРёСЋ
              </button>
            ) : (
              <button
                className="secondary-button"
                onClick={() => void checkUpdates()}
                disabled={checking || updateStatus.state === 'checking' || updateStatus.state === 'downloading' || updateStatus.state === 'disabled'}
              >
                {checking || updateStatus.state === 'checking' ? <LoaderCircle size={15} className="spin" /> : <RefreshCw size={15} />} РџСЂРѕРІРµСЂРёС‚СЊ РѕР±РЅРѕРІР»РµРЅРёСЏ
              </button>
            )}
            {updateStatus.state === 'error' && (
              <button className="secondary-button" onClick={() => void window.api.openExternal(RELEASES_URL)}>
                <Download size={15} /> РЎРєР°С‡Р°С‚СЊ РІСЂСѓС‡РЅСѓСЋ
              </button>
            )}
            <button className="secondary-button" onClick={() => void window.api.openExternal(RELEASES_URL)}>
              <ExternalLink size={15} /> Р’СЃРµ СЂРµР»РёР·С‹
            </button>
          </div>
        </section>
        <section className="about-updates about-diagnostics">
          <div className="about-updates-copy">
            <span className="eyebrow">Р”РёР°РіРЅРѕСЃС‚РёРєР°</span>
            <h3>Р›РѕРіРё РїСЂРёР»РѕР¶РµРЅРёСЏ</h3>
            <p>РђСЂС…РёРІ РґР»СЏ СЂР°Р·Р±РѕСЂР° РїСЂРѕР±Р»РµРј СЃ РїСЂРёРЅС‚РµСЂР°РјРё Рё РїРѕРґРєР»СЋС‡РµРЅРёРµРј. Р‘РµР· РєРѕРґРѕРІ РґРѕСЃС‚СѓРїР°, API-РєР»СЋС‡РµР№, РёРјС‘РЅ РїСЂРёРЅС‚РµСЂРѕРІ, IP-Р°РґСЂРµСЃРѕРІ, СЃРµСЂРёР№РЅС‹С… РЅРѕРјРµСЂРѕРІ, РјРѕРґРµР»РµР№, С„РѕС‚РѕРіСЂР°С„РёР№ Рё G-code. РћС‚РїСЂР°РІРєСѓ РІС‹Р±РёСЂР°РµС‚Рµ РІС‹.</p>
          </div>
          <div className="about-updates-actions">
            <button className="primary-button" onClick={() => void saveDiagnostics()} disabled={savingDiagnostics}>
              {savingDiagnostics ? <LoaderCircle size={15} className="spin" /> : <Archive size={15} />} РЎРѕР±СЂР°С‚СЊ Р»РѕРіРё Рё СЃРѕС…СЂР°РЅРёС‚СЊ
            </button>
          </div>
        </section>
        <section className="about-community">
          <article className="about-community-card telegram">
            <div className="community-copy">
              <span className="eyebrow">РќР°С€Рµ СЃРѕРѕР±С‰РµСЃС‚РІРѕ</span>
              <h3>3dprintAI РІ Telegram</h3>
              <p>РћР±СЃСѓР¶РґРµРЅРёСЏ, РѕР±РЅРѕРІР»РµРЅРёСЏ, РїРѕРјРѕС‰СЊ РїРѕ РјРѕРґРµР»СЏРј, РїСЂРёРЅС‚РµСЂР°Рј Рё РЅР°СЃС‚СЂРѕР№РєР°Рј. РќР°РІРµРґРёС‚Рµ РєР°РјРµСЂСѓ Telegram РЅР° QR-РєРѕРґ РёР»Рё РѕС‚РєСЂРѕР№С‚Рµ СЃСЃС‹Р»РєСѓ.</p>
              <button className="community-link" onClick={() => void window.api.openExternal('https://t.me/+JmL1YToRr2o3NDUy')}>
                <Send size={15} /> РћС‚РєСЂС‹С‚СЊ Telegram <ExternalLink size={13} />
              </button>
            </div>
            <button className="telegram-qr-shell" onClick={() => void window.api.openExternal('https://t.me/+JmL1YToRr2o3NDUy')} aria-label="QR-РєРѕРґ Telegram-СЃРѕРѕР±С‰РµСЃС‚РІР° 3dprintAI" title="РћС‚РєСЂС‹С‚СЊ Telegram-СЃРѕРѕР±С‰РµСЃС‚РІРѕ">
              <img src={telegramQr} alt="QR-РєРѕРґ Telegram-СЃРѕРѕР±С‰РµСЃС‚РІР° 3dprintAI" width={320} height={320} />
            </button>
          </article>
          <article className="about-community-card github">
            <span className="community-icon"><Github size={20} /></span>
            <div className="community-copy">
              <span className="eyebrow">РћС‚РєСЂС‹С‚С‹Р№ РёСЃС…РѕРґРЅС‹Р№ РєРѕРґ</span>
              <h3>РџРѕРґРґРµСЂР¶Р°С‚СЊ РїСЂРѕРµРєС‚ Р·РІРµР·РґРѕР№</h3>
              <p>РџСЂРѕРµРєС‚ СЂР°Р·РІРёРІР°РµС‚СЃСЏ РІ РѕС‚РєСЂС‹С‚РѕРј СЂРµРїРѕР·РёС‚РѕСЂРёРё. РџРѕСЃС‚Р°РІСЊС‚Рµ Р·РІРµР·РґСѓ РЅР° GitHub, С‡С‚РѕР±С‹ РїРѕРґРґРµСЂР¶Р°С‚СЊ СЂР°Р·СЂР°Р±РѕС‚РєСѓ Рё СЃР»РµРґРёС‚СЊ Р·Р° РѕР±РЅРѕРІР»РµРЅРёСЏРјРё.</p>
              <code className="community-url">github.com/p2476141-lang/3DprintAI</code>
              <button className="community-link github-link" onClick={() => void window.api.openExternal('https://github.com/p2476141-lang/3DprintAI')}>
                <Star size={15} /> РџРѕСЃС‚Р°РІРёС‚СЊ Р·РІРµР·РґСѓ РЅР° GitHub <ExternalLink size={13} />
              </button>
            </div>
          </article>
        </section>
        <footer className="about-footer">3dprintAI В· Р»РѕРєР°Р»СЊРЅР°СЏ СЃР±РѕСЂРєР° РґР»СЏ Windows В· {new Date().getFullYear()}</footer>
      </div>
    </main>
  )
}

