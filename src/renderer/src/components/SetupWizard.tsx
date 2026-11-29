import { useState, type ReactNode } from 'react'
import {
  AlertCircle, ArrowRight, Box, CheckCircle2, Copy, Cpu, Download, ExternalLink, LoaderCircle, RefreshCw, Settings2, TerminalSquare, X
} from 'lucide-react'
import type { BootstrapData } from '../../../shared/types'

const ORCA_URL = 'https://github.com/OrcaSlicer/OrcaSlicer/releases'
const OLLAMA_URL = 'https://ollama.com/download/windows'

function Status({ ready, children }: { ready: boolean; children: ReactNode }) {
  return (
    <span className={`setup-status ${ready ? 'ok' : 'missing'}`}>
      {ready ? <CheckCircle2 size={13} /> : <AlertCircle size={13} />}
      {children}
    </span>
  )
}

export function SetupWizard({ data, onBootstrap, onClose, onOpenSettings, notify }: {
  data: BootstrapData
  onBootstrap: (data: BootstrapData) => void
  onClose: () => void
  onOpenSettings: () => void
  notify: (tone: 'success' | 'error' | 'info', text: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)

  const textModel = data.settings.ai.model
  const visionModel = data.settings.ai.visionModel
  const models = data.aiStatus.models ?? []
  const textModelReady = data.aiStatus.available || models.includes(textModel)
  const visionModelReady = Boolean(data.aiStatus.visionAvailable) || models.includes(visionModel)
  const modelsReady = textModelReady && visionModelReady
  const orcaReady = data.orcaStatus.available
  const readyCount = Number(orcaReady) + Number(data.aiStatus.available) + Number(modelsReady)

  const commands = `ollama pull ${textModel}\nollama pull ${visionModel}`

  async function refresh(): Promise<void> {
    setBusy(true)
    try {
      const incoming = await window.api.refreshBootstrap()
      onBootstrap(incoming)
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  async function complete(): Promise<void> {
    setBusy(true)
    try {
      const result = await window.api.completeSetup()
      if (result.ok && result.data) {
        onBootstrap(result.data)
        onClose()
        notify('success', 'Настройка сохранена. Её можно повторить в «Настройках».')
      } else {
        notify('error', result.error ?? 'Не удалось сохранить настройку.')
      }
    } finally {
      setBusy(false)
    }
  }

  function copyCommands(): void {
    window.api.copyText(commands)
    setCopied(true)
    notify('success', 'Команды скопированы в буфер обмена.')
    window.setTimeout(() => setCopied(false), 2500)
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="setup-title">
      <div className="modal setup-modal">
        <header className="setup-header">
          <div>
            <span className="eyebrow">Первый запуск</span>
            <h2 id="setup-title">Настроим 3dprintAI</h2>
            <p>Проверим, всё ли готово для слайсинга и локального ИИ. Можно настроить сейчас или вернуться позже.</p>
          </div>
          <button className="secondary-button icon-only" onClick={onClose} aria-label="Закрыть мастер настройки"><X size={16} /></button>
        </header>

        <div className="setup-summary">
          <span className={`setup-summary-count ${readyCount === 3 ? 'ready' : ''}`}>{readyCount} из 3</span>
          <span>{readyCount === 3 ? 'Всё готово — можно печатать.' : 'Не хватает некоторых компонентов. Это не ошибка: настроим по шагам.'}</span>
        </div>

        <div className="setup-steps">
          <section className={`setup-step ${orcaReady ? 'ready' : ''}`}>
            <span className="setup-step-icon"><Box size={19} /></span>
            <div className="setup-step-body">
              <div className="setup-step-head">
                <h3>1. OrcaSlicer</h3>
                <Status ready={orcaReady}>{orcaReady ? 'Найден' : 'Не найден'}</Status>
              </div>
              <p>Движок, который делает G-code. Без него слайсинг не работает.</p>
              {orcaReady ? (
                <code className="setup-path">{data.orcaStatus.path ?? 'путь определён автоматически'}</code>
              ) : (
                <div className="setup-step-actions">
                  <button className="secondary-button" onClick={() => void window.api.openExternal(ORCA_URL)}>
                    <Download size={14} /> Скачать OrcaSlicer <ExternalLink size={12} />
                  </button>
                  <button className="link-button" onClick={onOpenSettings}>Указать путь вручную</button>
                </div>
              )}
            </div>
          </section>

          <section className={`setup-step ${data.aiStatus.available ? 'ready' : ''}`}>
            <span className="setup-step-icon"><Cpu size={19} /></span>
            <div className="setup-step-body">
              <div className="setup-step-head">
                <h3>2. Ollama</h3>
                <Status ready={data.aiStatus.available}>{data.aiStatus.available ? 'Работает' : 'Недоступна'}</Status>
              </div>
              <p>Локальный runtime для ИИ и Vision. Фото и модели не уходят в облако.</p>
              {!data.aiStatus.available && (
                <>
                  <div className="setup-note">{data.aiStatus.message}</div>
                  <div className="setup-step-actions">
                    <button className="secondary-button" onClick={() => void window.api.openExternal(OLLAMA_URL)}>
                      <Download size={14} /> Скачать Ollama <ExternalLink size={12} />
                    </button>
                  </div>
                </>
              )}
            </div>
          </section>

          <section className={`setup-step ${modelsReady ? 'ready' : ''}`}>
            <span className="setup-step-icon"><TerminalSquare size={19} /></span>
            <div className="setup-step-body">
              <div className="setup-step-head">
                <h3>3. Модели</h3>
                <Status ready={modelsReady}>{modelsReady ? 'Загружены' : 'Нужно скачать'}</Status>
              </div>
              <p>Две модели: текстовая для диалога и Vision для анализа фотографий.</p>
              <div className="setup-model-list">
                <span className={textModelReady ? 'ok' : ''}>{textModelReady ? <CheckCircle2 size={12} /> : <AlertCircle size={12} />} {textModel}</span>
                <span className={visionModelReady ? 'ok' : ''}>{visionModelReady ? <CheckCircle2 size={12} /> : <AlertCircle size={12} />} {visionModel}</span>
              </div>
              {!modelsReady && (
                <>
                  <div className="setup-command">
                    <code>{commands}</code>
                    <button className="secondary-button" onClick={copyCommands}>
                      {copied ? <CheckCircle2 size={13} /> : <Copy size={13} />} {copied ? 'Скопировано' : 'Скопировать'}
                    </button>
                  </div>
                  <small className="setup-hint">Выполните команды в PowerShell после установки Ollama. Затем нажмите «Проверить снова».</small>
                </>
              )}
            </div>
          </section>
        </div>

        <div className="setup-footer">
          <button className="link-button" onClick={() => void complete()} disabled={busy}>Настроить позже</button>
          <div className="setup-footer-actions">
            <button className="secondary-button" onClick={() => void refresh()} disabled={busy}>
              {busy ? <LoaderCircle size={14} className="spin" /> : <RefreshCw size={14} />} Проверить снова
            </button>
            <button className="primary-button" onClick={() => void complete()} disabled={busy}>
              {busy ? <LoaderCircle size={14} className="spin" /> : <ArrowRight size={14} />} {readyCount === 3 ? 'Начать работу' : 'Продолжить'}
            </button>
          </div>
        </div>

        <div className="setup-footnote">
          <Settings2 size={13} /> Мастер можно открыть позже: «Настройки» → «Проверить окружение».
        </div>
      </div>
    </div>
  )
}