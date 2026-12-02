import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { JSX } from 'react'
import {
  AlertCircle, ArrowUp, Bot, Camera, Check, CheckCircle2, ChevronRight, CircleStop, Clock3, FileCode2,
  Image as ImageIcon, LoaderCircle, Paperclip, Play, Scale, ShieldCheck, Sparkles, Trash2, User, WandSparkles, Wrench, X
} from 'lucide-react'
import type { AiEvent, BootstrapData, ChatAttachment, ChatMessage, ChatRole, PrintJob, PrinterDevice, ProjectState, SliceRecord, ToolStep } from '../../../shared/types'
import { activeModel, activeVersion, latestSlice } from '../lib/project'
import { formatDimensions, formatDuration, formatGrams, formatVolumeMm3, plural, validationTone } from '../lib/format'
import { Viewer3D } from './Viewer3D'
import { VisionReportCard } from './VisionReportCard'
import { PrintJobControl } from './PrintJobControl'
import { CutPlanPanel } from './CutPlanPanel'

export interface LiveRun {
  runId: string
  messageId: string
  userMessage: ChatMessage
  steps: ToolStep[]
  text: string
}

interface AIViewProps {
  data: BootstrapData
  project: ProjectState
  liveRun: LiveRun | null
  aiBusy: boolean
  operation: { stage: string; message: string; percent: number } | null
  photos: ChatAttachment[]
  onSend: (text: string, photoIds?: string[]) => Promise<void>
  onStop: () => void
  onImport: () => void
  onPickPhotos: () => void
  onRemovePhoto: (photoId: string) => void
  onClearChat: () => void
  onPrepare: () => void
  onPreparePlates: () => void
  onSelectPlate: (plateId: string) => void
  onSelectModel: (modelId: string) => void
  onOpenViewer: () => void
  onOpenSettings: () => void
  onOpenProcedure: (invite: { deviceId: string; procedureId: string; title: string; sourceUrl: string }) => void
  onBootstrap: (data: BootstrapData) => void
  notify: (tone: 'success' | 'error' | 'info', text: string) => void
}

export function AIView({ data, project, liveRun, aiBusy, operation, photos, onSend, onStop, onImport, onPickPhotos, onRemovePhoto, onClearChat, onPrepare, onPreparePlates, onSelectPlate, onSelectModel, onOpenViewer, onOpenSettings, onOpenProcedure, onBootstrap, notify }: AIViewProps) {
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [lightbox, setLightbox] = useState<string | null>(null)
  const messagesRef = useRef<HTMLDivElement>(null)
  const initialScrollRef = useRef(true)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const model = activeModel(project)
  const version = activeVersion(project)
  const activePlate = project.plates?.find((plate) => plate.id === project.activePlateId) ?? project.plates?.[0] ?? null
  // When the project is split into plates, the rail must show the slice and job
  // of the selected plate, not the newest slice of the active model.
  const plateSlice = activePlate?.sliceId ? project.slices.find((item) => item.id === activePlate.sliceId) ?? null : null
  const slice = plateSlice ?? latestSlice(project, model?.id)
  const printJob: PrintJob | null = slice
    ? project.jobs.find((job) => job.sliceId === slice.id)
      ?? (plateSlice ? null : project.jobs.filter((job) => job.modelId === slice.modelId).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0] ?? null)
    : null
  const printDevice = printJob ? data.devices.find((device) => device.id === printJob.deviceId) : undefined
  const ready = data.aiStatus.available
  const systemReady = data.aiStatus.available && data.orcaStatus.available

  const renderedMessages = useMemo(() => {
    const list = [...project.messages]
    if (liveRun && !list.some((message) => message.id === liveRun.userMessage.id)) list.push(liveRun.userMessage)
    return list
  }, [project.messages, liveRun])

  useLayoutEffect(() => {
    const element = messagesRef.current
    if (!element) return
    if (initialScrollRef.current) {
      initialScrollRef.current = false
      element.scrollTo({ top: element.scrollHeight, behavior: 'auto' })
      return
    }
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight
    if (distance < 180) element.scrollTo({ top: element.scrollHeight, behavior: 'smooth' })
  }, [renderedMessages.length, liveRun?.steps.length, aiBusy])

  useEffect(() => {
    if (!aiBusy) setSending(false)
  }, [aiBusy])

  async function submit(): Promise<void> {
    const text = draft.trim()
    if ((!text && photos.length === 0) || aiBusy || sending) return
    setDraft('')
    setSending(true)
    if (textareaRef.current) textareaRef.current.style.height = 'auto'
    try {
      await onSend(text, photos.map((photo) => photo.id))
    } catch {
      setSending(false)
    }
  }

  function suggestion(text: string): void {
    if (aiBusy) return
    setDraft(text)
    textareaRef.current?.focus()
  }

  return (
    <main className="ai-view">
      <div className="ai-main">
        <header className="ai-header">
          <div>
            <h1>AI-Технолог</h1>
            <p>Ваш универсальный помощник по 3D-печати</p>
          </div>
          <div className={`readiness-chip ${systemReady ? 'ready' : 'attention'}`}>
            {systemReady ? <CheckCircle2 size={18} /> : <AlertCircle size={18} />}
            <span>{systemReady ? 'Готов к работе' : data.aiStatus.available ? 'OrcaSlicer недоступен' : 'AI не подключён'}</span>
          </div>
        </header>

        <div className="chat-scroll" ref={messagesRef}>
          <div className="chat-column">
            {renderedMessages.length === 0 && (
              <WelcomeMessage project={project} aiReady={ready} onOpenSettings={onOpenSettings} onSuggestion={suggestion} />
            )}

            {renderedMessages.map((message) => (
              <ChatBubble
                key={message.id}
                message={message}
                project={project}
                color={project.materialColor || data.materials.find((m) => m.id === project.materialId)?.color}
                onOpenPhoto={setLightbox}
                onOpenProcedure={onOpenProcedure}
              />
            ))}

            {liveRun && (
              <LiveWorkflow steps={liveRun.steps} text={liveRun.text} aiBusy={aiBusy} />
            )}

            {aiBusy && !liveRun && (
              <div className="assistant-row">
                <Avatar role="assistant" />
                <div className="assistant-bubble typing-bubble"><span /><span /><span /></div>
              </div>
            )}

            {renderedMessages.length === 0 && model && (
              <div className="suggestion-row">
                <Suggestion icon={<Sparkles size={15} />} text="Подготовить модель к печати" onClick={() => suggestion('Подготовь эту модель к печати')} />
                <Suggestion icon={<ShieldCheck size={15} />} text="Проверить на ошибки" onClick={() => suggestion('Проверь модель на ошибки и исправь их, если нужно')} />
                <Suggestion icon={<WandSparkles size={15} />} text="Подобрать настройки" onClick={() => suggestion('Подбери подходящие настройки печати для этой модели')} />
                <Suggestion icon={<Camera size={15} />} text="Разобрать дефект по фото" onClick={() => suggestion('Посмотри на фото печати: какие дефекты видны, где и почему? Предложи исправления.')} />
              </div>
            )}
          </div>
        </div>

        <div className="composer-wrap">
          {operation && (
            <div className="operation-progress">
              <LoaderCircle size={14} className="spin" />
              <span>{operation.message}</span>
              <span className="operation-percent">{Math.round(operation.percent)}%</span>
            </div>
          )}
          {photos.length > 0 && (
            <div className="composer-attachments">
              {photos.map((photo) => (
                <div className="composer-photo" key={photo.id}>
                  <AttachmentImage attachment={photo} onOpen={setLightbox} />
                  <button className="photo-remove" onClick={() => onRemovePhoto(photo.id)} title="Убрать фотографию"><X size={12} /></button>
                </div>
              ))}
              <span className="composer-photo-hint">{photos.length} фото · добавятся в контекст проекта</span>
            </div>
          )}
          <div className={`composer ${aiBusy ? 'busy' : ''}`}>
            <button className="attach-button photo-attach-button" onClick={onPickPhotos} title="Прикрепить фото изделия, первого слоя или катушки" disabled={aiBusy}>
              <Camera size={20} strokeWidth={1.9} />
            </button>
            <button className="attach-button" onClick={onImport} title="Прикрепить STL или 3MF" disabled={aiBusy}>
              <Paperclip size={20} strokeWidth={1.9} />
            </button>
            <textarea
              ref={textareaRef}
              value={draft}
              rows={1}
              disabled={aiBusy}
              placeholder={photos.length > 0 ? 'Что проверить на фото? Например: «Где дефект и почему он появился?»' : 'Например: «Проверь модель на проблемы» или «У меня другой пластик»'}
              onChange={(event) => {
                setDraft(event.target.value)
                const element = event.currentTarget
                element.style.height = 'auto'
                element.style.height = `${Math.min(132, element.scrollHeight)}px`
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  void submit()
                }
              }}
            />
            {aiBusy ? (
              <button className="send-button" disabled title="AI работает"><ArrowUp size={21} strokeWidth={2.3} /></button>
            ) : (
              <button className="send-button" onClick={() => void submit()} disabled={(!draft.trim() && photos.length === 0) || !ready} title="Отправить">
                <ArrowUp size={21} strokeWidth={2.3} />
              </button>
            )}
          </div>
          <div className="composer-foot">
            <span>
              {ready ? `${data.aiStatus.provider} · ${data.aiStatus.model}${data.aiStatus.visionAvailable ? ` · Vision: ${data.aiStatus.visionModel}` : ''}` : data.aiStatus.message}
            </span>
            <div className="composer-actions">
              <button className="clear-chat-button" onClick={onClearChat} disabled={aiBusy || project.messages.length === 0} title="Очистить историю чата">
                <Trash2 size={12} /> Очистить чат
              </button>
              {aiBusy ? (
                <button className="stop-link" onClick={onStop}><CircleStop size={13} /> Остановить</button>
              ) : (
                <span className="composer-hint">Ctrl+V — скриншот · Enter — отправить · Shift+Enter — новая строка</span>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="project-rail">
        <div className="rail-inner">
          <ProjectRail project={project} data={data} slice={slice} printJob={printJob} printDevice={printDevice} onBootstrap={onBootstrap} notify={notify} onOpenSettings={onOpenSettings} onImport={onImport} onPrepare={onPrepare} onPreparePlates={onPreparePlates} onSelectPlate={onSelectPlate} onSelectModel={onSelectModel} onOpenViewer={onOpenViewer} aiBusy={aiBusy} />
          <CutPlanPanel project={project} onBootstrap={onBootstrap} notify={notify} />
        </div>
      </div>

      {lightbox && (
        <div className="photo-lightbox" onClick={() => setLightbox(null)}>
          <button className="photo-lightbox-close" onClick={() => setLightbox(null)}><X size={20} /></button>
          <img src={lightbox} alt="Прикреплённая фотография" onClick={(event) => event.stopPropagation()} />
        </div>
      )}
    </main>
  )
}

function WelcomeMessage({ project, aiReady, onOpenSettings, onSuggestion }: { project: ProjectState; aiReady: boolean; onOpenSettings: () => void; onSuggestion: (text: string) => void }) {
  const model = activeModel(project)
  return (
    <div className="assistant-row welcome-row">
      <Avatar role="assistant" />
      <div className="assistant-bubble welcome-bubble">
        <div className="assistant-name">AI-Технолог <span className="ai-badge">3dprintAI</span></div>
        <p>
          {model
            ? `Здравствуйте! Модель «${model.name}» уже в проекте. Я могу проверить геометрию, исправить дефекты, подобрать принтер и материал, подготовить G-code и проверить его перед печатью.`
            : 'Здравствуйте! Я AI-технолог 3dprintAI. Прикрепите STL или 3MF — и я помогу подготовить модель к печати.'}
        </p>
        {!aiReady && (
          <button className="inline-alert" onClick={onOpenSettings}>
            <AlertCircle size={15} /> AI-модель не подключена. Открыть настройки <ChevronRight size={14} />
          </button>
        )}
        <div className="welcome-actions">
          <button onClick={() => onSuggestion('Подготовь эту модель к печати')}><Sparkles size={15} /> Подготовить к печати</button>
          <button onClick={() => onSuggestion('Проверь модель на ошибки и исправь их, если нужно')}><ShieldCheck size={15} /> Проверить модель</button>
          <button onClick={() => onSuggestion('Подбери подходящие настройки печати для этой модели')}><WandSparkles size={15} /> Подобрать настройки</button>
        </div>
      </div>
    </div>
  )
}

function ChatBubble({ message, project, color, onOpenPhoto, onOpenProcedure }: { message: ChatMessage; project: ProjectState; color?: string; onOpenPhoto: (url: string) => void; onOpenProcedure: (invite: { deviceId: string; procedureId: string; title: string; sourceUrl: string }) => void }) {
  if (message.role === 'user') {
    return (
      <div className="user-row">
        <div className="user-bubble">
          <div className="user-name">Вы</div>
          {message.text && <div className="message-text">{message.text}</div>}
          {message.attachments && message.attachments.length > 0 && (
            <div className="message-attachments">
              {message.attachments.map((attachment) => (
                <AttachmentImage key={attachment.id} attachment={attachment} onOpen={onOpenPhoto} />
              ))}
            </div>
          )}
        </div>
        <div className="user-avatar"><User size={17} /></div>
      </div>
    )
  }
  const slice = message.sliceId ? project.slices.find((item) => item.id === message.sliceId) : null
  return (
    <div className="assistant-row">
      <Avatar role="assistant" />
      <div className={`assistant-bubble ${message.error ? 'error-bubble' : ''}`}>
        <div className="assistant-name">AI-Технолог <span className="message-time">{formatTime(message.createdAt)}</span></div>
        {message.steps && message.steps.length > 0 && <StepList steps={message.steps} />}
        {message.visionReport && <VisionReportCard report={message.visionReport} />}
        {message.procedureInvite && (
          <button className="procedure-invite" onClick={() => onOpenProcedure(message.procedureInvite!)}>
            <Wrench size={15} />
            <span><strong>Открыть пошаговую инструкцию</strong><small>{message.procedureInvite.title}</small></span>
            <ChevronRight size={15} />
          </button>
        )}
        {message.text && <MessageText text={message.text} />}
        {slice && <InlineResult slice={slice} color={color} />}
      </div>
    </div>
  )
}

function AttachmentImage({ attachment, onOpen }: { attachment: ChatAttachment; onOpen: (url: string) => void }) {
  const [url, setUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let canceled = false
    window.api.getAttachmentPreview(attachment.id).then((result) => {
      if (canceled) return
      if (result.ok && result.data?.dataUrl) setUrl(result.data.dataUrl)
      else setFailed(true)
    }).catch(() => { if (!canceled) setFailed(true) })
    return () => { canceled = true }
  }, [attachment.id])
  return (
    <button className="attachment-image" onClick={() => url && onOpen(url)} title={attachment.name} disabled={!url}>
      {url ? <img src={url} alt={attachment.name} /> : failed ? <span className="attachment-failed"><ImageIcon size={18} /> нет превью</span> : <span className="attachment-loading"><LoaderCircle size={16} className="spin" /></span>}
      <span className="attachment-caption">{attachment.name}</span>
    </button>
  )
}

function LiveWorkflow({ steps, text, aiBusy }: { steps: ToolStep[]; text: string; aiBusy: boolean }) {
  return (
    <div className="assistant-row">
      <Avatar role="assistant" />
      <div className="assistant-bubble live-bubble">
        <div className="assistant-name">
          AI-Технолог
          {aiBusy && <span className="thinking-label"><span className="mini-dots"><i /><i /><i /></span> работает</span>}
        </div>
        {steps.length > 0 ? <StepList steps={steps} /> : <div className="thinking-text">Анализирую задачу…</div>}
        {text && <MessageText text={text} />}
      </div>
    </div>
  )
}

function MessageText({ text }: { text: string }) {
  const lines = text.split(/\r?\n/)
  const blocks: React.ReactNode[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line.trim()) continue
    if (/^#{1,4}\s+/.test(line)) {
      blocks.push(<div className="rich-heading" key={i}>{renderInline(line.replace(/^#{1,4}\s+/, ''))}</div>)
      continue
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows: string[][] = []
      let end = i
      while (end < lines.length && /^\s*\|.*\|\s*$/.test(lines[end])) {
        const cells = lines[end].trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim())
        if (!cells.every((cell) => /^:?-{3,}:?$/.test(cell))) rows.push(cells)
        end++
      }
      if (rows.length > 0) {
        const [head, ...body] = rows
        blocks.push(
          <div className="rich-table-wrap" key={i}>
            <table className="rich-table">
              <thead><tr>{head.map((cell, index) => <th key={index}>{renderInline(cell)}</th>)}</tr></thead>
              {body.length > 0 && <tbody>{body.map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, cellIndex) => <td key={cellIndex}>{renderInline(cell)}</td>)}</tr>)}</tbody>}
            </table>
          </div>
        )
        i = end - 1
        continue
      }
    }
    const numbered = line.match(/^\s*(\d+)[.)]\s+(.*)$/)
    if (numbered) {
      blocks.push(<div className="rich-bullet rich-numbered" key={i}><span className="bullet-number">{numbered[1]}</span><span className="rich-bullet-text">{renderInline(numbered[2])}</span></div>)
      continue
    }
    const bullet = line.match(/^\s*[•\-*]\s+(.*)$/)
    if (bullet) {
      blocks.push(<div className="rich-bullet" key={i}><span className="bullet-dot" /><span className="rich-bullet-text">{renderInline(bullet[1])}</span></div>)
    } else {
      blocks.push(<p key={i}>{renderInline(line)}</p>)
    }
  }
  return <div className="message-text message-rich">{blocks}</div>
}

function renderInline(text: string): React.ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*)/g)
  return parts.map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={index}>{part.slice(2, -2)}</strong>
    }
    return <span key={index}>{part}</span>
  })
}

function StepList({ steps }: { steps: ToolStep[] }) {
  return (
    <div className="step-list">
      {steps.map((step) => (
        <div className={`step-row ${step.status}`} key={step.id}>
          <span className="step-icon">
            {step.status === 'running' ? <LoaderCircle size={13} className="spin" /> : step.status === 'done' ? <Check size={13} /> : <AlertCircle size={13} />}
          </span>
          <span className="step-main">
            <span className="step-label">{step.label}</span>
            {step.detail && <span className="step-detail">{step.detail}</span>}
          </span>
        </div>
      ))}
    </div>
  )
}

function Avatar({ role }: { role: ChatRole }) {
  return (
    <div className={`chat-avatar ${role}`}>
      {role === 'assistant' ? <Bot size={21} strokeWidth={1.7} /> : <User size={17} />}
    </div>
  )
}

function InlineResult({ slice, color }: { slice: SliceRecord; color?: string }) {
  const good = slice.status === 'completed' && slice.validation?.status !== 'invalid'
  return (
    <div className={`inline-result ${good ? 'good' : 'bad'}`}>
      <div className="inline-result-head">
        {good ? <CheckCircle2 size={18} /> : <AlertCircle size={18} />}
        <div>
          <strong>{good ? 'G-code подготовлен' : 'Подготовка не завершена'}</strong>
          <span>{slice.stats ? `${formatDuration(slice.stats.timeSeconds)} · ${formatGrams(slice.stats.weightGrams)}` : slice.error ?? 'Нет данных'}</span>
        </div>
      </div>
      <div className="inline-result-note">G-code доступен в разделе «G-code» — там же кнопка открытия в OrcaSlicer.</div>
    </div>
  )
}

function WorkspaceCard({ project, slice, printJob, printDevice, modelName, color, printerName, materialName, onOpenViewer, onPrepare, onOpenSettings, onBootstrap, notify }: {
  project: ProjectState
  slice: SliceRecord | null
  printJob: PrintJob | null
  printDevice?: import('../../../shared/types').PrinterDevice
  modelName: string
  color?: string
  printerName: string
  materialName: string
  onOpenViewer: () => void
  onPrepare: () => void
  onOpenSettings: () => void
  onBootstrap: (data: BootstrapData) => void
  notify: (tone: 'success' | 'error' | 'info', text: string) => void
}) {
  const version = activeVersion(project)
  const validation = slice?.validation
  const good = slice?.status === 'completed' && validation?.status !== 'invalid'
  const tone = good ? 'good' : validationTone(validation?.status ?? (slice?.status === 'failed' ? 'failed' : null))
  return (
    <section className={`workspace-card ${good ? 'ready' : ''}`}>
      <div className="workspace-content">
        <div className="workspace-kicker"><Sparkles size={14} /> Живое рабочее пространство</div>
        <h2>{good ? 'Модель готова к печати!' : modelName}</h2>
        <p className="workspace-subtitle">
          {good ? 'G-code создан и проверен по реальным данным OrcaSlicer.' : version ? `${formatDimensions(version.analysis.dimensions)} мм · ${formatVolumeMm3(version.analysis.volumeMm3)}` : ''}
        </p>

        <div className="task-card">
          <TaskRow done label={`Анализ модели`} detail={version ? `${formatDimensions(version.analysis.dimensions)} мм, ${version.analysis.triangleCount.toLocaleString('ru-RU')} треугольников` : 'Нет модели'} />
          <TaskRow done label="Принтер и материал" detail={`${printerName} · ${materialName}`} />
          <TaskRow done={Boolean(slice)} label="Слайсинг OrcaSlicer" detail={slice ? `${formatDuration(slice.stats?.timeSeconds ?? null)} · ${formatGrams(slice.stats?.weightGrams ?? null)}` : 'Ещё не выполнен'} active={!slice} />
          <TaskRow done={Boolean(validation)} label="Проверка G-code" detail={validation ? (validation.status === 'valid' ? 'Ошибок не найдено' : validation.status === 'warning' ? `${validation.issues.filter((i) => i.severity === 'warning').length} ${plural(validation.issues.filter((i) => i.severity === 'warning').length, 'предупреждение', 'предупреждения', 'предупреждений')}` : 'Найдены ошибки') : 'Будет выполнена после слайсинга'} active={Boolean(slice) && !validation} />
        </div>

        <div className={`workspace-result ${tone}`}>
          <div className="workspace-result-icon">{good ? <CheckCircle2 size={20} /> : <ShieldCheck size={20} />}</div>
          <div className="workspace-result-body">
            <strong>{good ? 'G-code готов' : slice?.status === 'failed' ? 'Слайсинг не выполнен' : 'Ожидает подготовки'}</strong>
            <span>
              {good
                ? `${formatDuration(slice?.stats?.timeSeconds)} · ${formatGrams(slice?.stats?.weightGrams)} · ${slice?.stats?.layerCount ?? '—'} слоёв`
                : slice?.error ?? 'Проверю модель и подготовлю реальный G-code через OrcaSlicer.'}
            </span>
          </div>
          {good ? (
            <PrintJobControl job={printJob} device={printDevice} slice={slice} onBootstrap={onBootstrap} notify={notify} className="workspace-action" />
          ) : (
            <button className="workspace-action" onClick={onPrepare}><Sparkles size={15} /> Подготовить</button>
          )}
        </div>
        <button className="text-link" onClick={onOpenSettings}><ChevronRight size={14} /> Настроить параметры печати</button>
        <PrintStatusBar device={printDevice} job={printJob} />
      </div>
      <div className="workspace-visual">
        <Viewer3D modelId={activeModel(project)?.id} versionId={version?.id} color={color} onExpand={onOpenViewer} />
        <div className="viewer-model-caption">
          <span><FileCode2 size={13} /> {modelName}</span>
          <span className={`mini-status ${good ? 'good' : ''}`}>{good ? 'G-code готов' : 'Модель загружена'}</span>
        </div>
      </div>
    </section>
  )
}

function PrintStatusBar({ device, job }: { device?: PrinterDevice; job: PrintJob | null }): JSX.Element | null {
  const telemetry = device?.telemetry
  if (!device || !telemetry || !job) return null
  const state = telemetry.gcodeState?.toUpperCase() ?? null
  const active = state === 'PREPARE' || state === 'RUNNING' || state === 'PAUSE' || job.status === 'starting' || job.status === 'printing'
  if (!active) return null
  const label = state === 'PAUSE' ? 'Пауза' : state === 'PREPARE' ? 'Подготовка' : 'Печать идёт'
  const progress = Math.max(0, Math.min(100, telemetry.progress ?? 0))
  return (
    <div className="main-print-status">
      <div className="main-print-status-head">
        <span className={`main-print-status-dot ${state === 'PAUSE' ? 'paused' : ''}`} />
        <strong>{label}</strong>
        <span className="main-print-status-device">{device.name}</span>
        <span className="main-print-status-percent">{progress}%</span>
      </div>
      <div className="main-print-progress"><span style={{ width: `${progress}%` }} /></div>
      <div className="main-print-status-meta">
        <span><Clock3 size={12} /> {formatDuration(telemetry.remainingSeconds)}</span>
        {telemetry.totalLayers ? <span>Слой {telemetry.layer}/{telemetry.totalLayers}</span> : null}
        <span>{Math.round(telemetry.nozzleTemp ?? 0)}° / {Math.round(telemetry.bedTemp ?? 0)}°</span>
      </div>
    </div>
  )
}

function TaskRow({ done, label, detail, active = false }: { done: boolean; label: string; detail: string; active?: boolean }) {
  return (
    <div className={`task-row ${done ? 'done' : ''} ${active ? 'active' : ''}`}>
      <span className="task-icon">{done ? <Check size={13} /> : <span className="task-empty-dot" />}</span>
      <span className="task-copy"><strong>{label}</strong><span>{detail}</span></span>
    </div>
  )
}

function ProjectRail({ project, data, slice, printJob, printDevice, onOpenSettings, onImport, onPrepare, onPreparePlates, onSelectPlate, onSelectModel, onOpenViewer, aiBusy, onBootstrap, notify }: {
  project: ProjectState
  data: BootstrapData
  slice: SliceRecord | null
  printJob: PrintJob | null
  printDevice?: import('../../../shared/types').PrinterDevice
  onOpenSettings: () => void
  onImport: () => void
  onPrepare: () => void
  onPreparePlates: () => void
  onSelectPlate: (plateId: string) => void
  onSelectModel: (modelId: string) => void
  onOpenViewer: () => void
  aiBusy: boolean
  onBootstrap: (data: BootstrapData) => void
  notify: (tone: 'success' | 'error' | 'info', text: string) => void
}) {
  const printer = data.printers.find((p) => p.id === project.printerId) ?? data.printers[0]
  const device = data.devices.find((item) => item.id === project.deviceId)
  const material = data.materials.find((m) => m.id === project.materialId) ?? data.materials[0]
  const materialColor = project.materialColor || material.color
  const detectedMaterial = device?.materialSource === 'auto' && device.defaultMaterialId
    ? data.materials.find((item) => item.id === device.defaultMaterialId)
    : null
  const model = activeModel(project)
  const version = activeVersion(project)
  const activePlate = project.plates?.find((plate) => plate.id === project.activePlateId) ?? project.plates?.[0] ?? null
  const activeSettings = device ? { ...device.settings, nozzleDiameter: device.nozzleDiameter } : project.settings
  const validation = slice?.validation
  const bed = printer?.buildVolume ?? { x: 256, y: 256, z: 256 }
  const modelFootprints = project.models
    .map((item) => activeVersion(project, item.id)?.analysis.dimensions)
    .filter((dims): dims is { x: number; y: number; z: number } => Boolean(dims))
  const totalFootprint = modelFootprints.reduce((sum, dims) => sum + dims.x * dims.y, 0)
  const anyModelTooBig = modelFootprints.some((dims) => dims.x > bed.x || dims.y > bed.y)
  // Packing is useful whenever more than one model exists: even parts that fit
  // one bed must be combined into a single 3MF to print them in one go.
  const needsPlateLayout = modelFootprints.length > 1
  const oversizedModels = anyModelTooBig
    ? modelFootprints.filter((dims) => dims.x > bed.x || dims.y > bed.y).length
    : 0
  const label = !slice ? 'Ожидает подготовки' : validation?.status === 'valid' ? 'Ошибок не найдено' : validation?.status === 'warning' ? 'Есть предупреждения' : validation?.status === 'invalid' ? 'Есть ошибки' : 'Слайсинг выполнен'
  return (
    <>
      <div className="rail-head"><span>Проект</span><span className="rail-count">{project.models.length} {plural(project.models.length, 'модель', 'модели', 'моделей')}</span></div>
      {project.models.length > 1 && (
        <div className="rail-models">
          {project.models.map((item) => (
            <button
              key={item.id}
              className={`rail-model-chip ${item.id === project.activeModelId ? 'active' : ''}`}
              onClick={() => onSelectModel(item.id)}
              title={item.name}
            >
              {item.name}
            </button>
          ))}
        </div>
      )}
      {project.plates && project.plates.length > 1 && (
        <div className="rail-plates">
          {project.plates.map((plate) => {
            const job = project.jobs.find((item) => item.id === plate.jobId)
            const state = job?.status === 'completed' ? 'готово' : job?.status === 'printing' || job?.status === 'starting' ? 'печать' : job?.status === 'uploaded' ? 'на принтере' : job ? 'подготовлено' : 'не подготовлено'
            return (
              <button
                key={plate.id}
                className={`rail-plate-tab ${plate.id === project.activePlateId ? 'active' : ''}`}
                onClick={() => onSelectPlate(plate.id)}
                title={`${plate.modelIds.length} деталей · ${state}`}
              >
                <span>Пластина {plate.index}</span>
                <small>{plate.modelIds.length} дет. · {state}</small>
              </button>
            )
          })}
        </div>
      )}
      {activePlate ? (
        <div className="rail-model-card rail-plate-card">
          <Viewer3D
            compact
            plateModels={activePlate.placements.map((placement) => ({
              modelId: placement.modelId,
              versionId: project.models.find((item) => item.id === placement.modelId)?.activeVersionId,
              x: placement.x,
              y: placement.y,
              rotation: placement.rotation
            }))}
            bedWidth={printer?.buildVolume.x ?? 256}
            bedDepth={printer?.buildVolume.y ?? 256}
            color={materialColor}
            emptyLabel="Пластина пуста"
          />
          <div className="rail-model-info">
            <span className="file-badge"><FileCode2 size={13} /></span>
            <span title={`Пластина ${activePlate.index}`}>Пластина {activePlate.index} · {activePlate.placements.length} дет.</span>
          </div>
          <div className="rail-model-meta">Стол {printer?.buildVolume.x ?? 256}×{printer?.buildVolume.y ?? 256} мм · раскладка с поворотом</div>
        </div>
      ) : model && version ? (
        <button className="rail-model-card" onClick={onOpenViewer}>
          <Viewer3D compact modelId={model.id} versionId={version.id} color={materialColor} bedWidth={printer?.buildVolume.x ?? 256} bedDepth={printer?.buildVolume.y ?? 256} />
          <div className="rail-model-info">
            <span className="file-badge"><FileCode2 size={13} /></span>
            <span title={model.name}>{model.name}</span>
          </div>
          <div className="rail-model-meta">{formatVolumeMm3(version.analysis.volumeMm3)} · {formatDimensions(version.analysis.dimensions)} мм</div>
        </button>
      ) : (
        <button className="rail-empty-model" onClick={onImport}><Paperclip size={18} /><span>Прикрепить модель</span></button>
      )}

      {slice?.status === 'completed' && (
        <>
          <PrintStatusBar device={printDevice} job={printJob} />
          <PrintJobControl job={printJob} device={printDevice} slice={slice} onBootstrap={onBootstrap} notify={notify} />
        </>
      )}

      <div className="rail-card rail-settings">
        <div className="rail-card-head"><span>Настройки печати</span><button onClick={onOpenSettings}>Изменить</button></div>
        <RailSetting label="Поддержки" value={activeSettings.supports === 'tree' ? 'tree' : activeSettings.supports === 'normal' ? 'обычные' : 'выкл.'} />
        <RailSetting label="Скорость" value={(activeSettings.speedMode ?? 'auto') === 'auto' ? (slice?.settings.outerWallSpeed ? `внешняя ${slice.settings.outerWallSpeed} · ср. ${slice.settings.speedMmS} мм/с` : 'авто под задачу') : `${activeSettings.speedMmS} мм/с`} />
        <RailSetting label="Слой" value={`${activeSettings.layerHeight.toFixed(2)} мм`} />
        <RailSetting label="Сопло" value={`${activeSettings.nozzleDiameter ?? device?.nozzleDiameter ?? 0.4} мм`} />
      </div>

      <div className={`rail-card rail-validation ${validation?.status ?? ''}`}>
        <div className="rail-card-head"><span>Проверка</span></div>
        <div className="rail-validation-line">
          {validation?.status === 'valid' ? <CheckCircle2 size={15} /> : validation?.status === 'invalid' ? <AlertCircle size={15} /> : <ShieldCheck size={15} />}
          <span>{label}</span>
        </div>
      </div>

      <div className="rail-card rail-estimate">
        <div className="rail-card-head"><span>Прогноз печати</span></div>
        {slice?.stats ? (
          <>
            <div className="rail-estimate-row"><Clock3 size={16} /><strong>{formatDuration(slice.stats.timeSeconds)}</strong><span>время</span></div>
            <div className="rail-estimate-row"><ScaleIcon /><strong>{formatGrams(slice.stats.weightGrams)}</strong><span>материал</span></div>
            <div className="rail-source">Расчёт OrcaSlicer (оценка)</div>
            {slice.speedPlan && (
              <div className="rail-speed-plan" title={[...slice.speedPlan.notes, ...(slice.speedPlan.sources ?? []).map((source) => `${source.title}: ${source.url}`)].join('\n')}>
                Скорости: {slice.speedPlan.strategy === 'quality' ? 'качество' : slice.speedPlan.strategy === 'fast' ? 'быстро' : 'баланс'} · авто
              </div>
            )}
          </>
        ) : (
          <div className="rail-estimate-empty">Появится после слайсинга</div>
        )}
      </div>

      {slice?.status !== 'completed' ? (
        <>
          <button className="rail-primary" onClick={onPrepare} disabled={aiBusy || !model}><Sparkles size={16} /> {aiBusy ? 'Подготовка…' : activePlate ? `Подготовить пластину ${activePlate.index}` : 'Подготовить G-code'}</button>
          {needsPlateLayout && !project.plates?.length && (
            <button className="rail-primary" onClick={onPreparePlates} disabled={aiBusy || !model} title="Разложить все объекты по пластинам с поворотом и напечатать по очереди">
              <FileCode2 size={16} /> Разложить по пластинам ({project.models.length} {plural(project.models.length, 'модель', 'модели', 'моделей')})
            </button>
          )}
          {project.plates && project.plates.length > 1 && (
            <button className="rail-primary" onClick={onPreparePlates} disabled={aiBusy || !model} title="Пересчитать раскладку и заново подготовить все пластины">
              <FileCode2 size={16} /> Пересчитать пластины
            </button>
          )}
        </>
      ) : project.plates && project.plates.length > 1 ? (
        <button className="rail-primary" onClick={onPreparePlates} disabled={aiBusy || !model} title="Пересчитать раскладку и заново подготовить все пластины">
          <FileCode2 size={16} /> Пересчитать пластины
        </button>
      ) : null}
    </>
  )
}

function RailSetting({ label, value }: { label: string; value: string }) {
  return <div className="rail-setting"><span className="rail-check"><Check size={12} /></span><span>{label}</span><strong>{value}</strong></div>
}

function Suggestion({ icon, text, onClick }: { icon: React.ReactNode; text: string; onClick: () => void }) {
  return <button className="suggestion" onClick={onClick}>{icon}<span>{text}</span><ChevronRight size={14} /></button>
}

function formatTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' }).format(new Date(iso))
  } catch { return '' }
}

function PrinterIcon() {
  return <svg viewBox="0 0 64 64" aria-hidden="true"><path d="M18 26V12h28v14M14 26h36v22H14zM22 48v8h20v-8" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round"/><path d="M25 32h14M32 32v9" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"/></svg>
}

function SpoolIcon() {
  return <svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="20" fill="none" stroke="currentColor" strokeWidth="2.2"/><circle cx="32" cy="32" r="7" fill="none" stroke="currentColor" strokeWidth="2.2"/><circle cx="32" cy="32" r="14" fill="none" stroke="currentColor" strokeWidth="1.4" opacity=".6"/></svg>
}

function ScaleIcon() {
  return <Scale size={16} />
}
