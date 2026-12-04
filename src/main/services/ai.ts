import { randomUUID } from 'node:crypto'
import type {
  AiEvent, AiStatus, ChatAttachment, ChatMessage, DefectFixPlan, PrinterDevice, ProjectState, SettingsVerification, ToolStep, VisionReport
} from '../../shared/types'
import type { SettingsService } from './settings'
import type { ProjectService } from './projects'
import type { OrcaService } from './slicer'
import type { ToolRegistry } from './tools'
import type { VisionService } from './vision'
import type { DeviceManager } from './devices'
import { buildSystemPrompt } from './tools'
import { getMaterial, getPrinter } from './catalog'
import { defectToolArgs, planDefectFix } from './defects'

interface ChatToolCall {
  id?: string
  function: {
    name: string
    arguments: unknown
  }
}

interface ModelMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  tool_calls?: ChatToolCall[]
  tool_call_id?: string
  tool_name?: string
}

interface ActiveRun {
  controller: AbortController
  projectId: string
}

export interface AiCallbacks {
  emit: (event: AiEvent) => void
  projectUpdated: (project: ProjectState) => void
}

export class AIService {
  private activeRuns = new Map<string, ActiveRun>()
  private runningProject: string | null = null
  // Calibration is a multi-message dialog: screenshots and values must stay in
  // this context instead of being treated as ordinary print-defect photos.
  private calibrationSession: { active: boolean; index: number } = { active: false, index: 0 }
  private redirectCalibration = false
  private calibrationAdvice = false
  private filamentRedirect = false
  private pendingFixes = new Map<string, DefectFixPlan>()
  private readonly calibrationSteps = [
    {
      title: 'Temperature',
      text: '**Шаг 1 из 5 — Temperature**\nОткройте «Калибровки» → Temperature, напечатайте башню.\nПроверьте: принтер Bambu Lab A1, профиль Bambu PETG Basic.\nПришлите фото башни; скриншот Orca не нужен, если тест напечатан из приложения.',
      help: 'Смотрите на башню: лучшая температура — минимум паутины и наплывов, ровные стенки и прочные слои. Если разницы не видно, возьмите середину диапазона с катушки — например, 240 °C для PETG.'
    },
    {
      title: 'Max Volumetric Speed',
      text: '**Шаг 2 из 5 — Max Volumetric Speed**\nOrcaSlicer → Calibration → Max Volumetric Speed.\nНапечатайте тест и найдите скорость, где поверхность перестаёт быть глянцевой.\nПришлите фото теста и значение из OrcaSlicer.',
      help: 'Смотрите на верх и боковые стенки: где появляются пропуски, рваные линии или шершавая матовая поверхность — это предел. Если вся поверхность одинаковая, возьмите значение из профиля филамента и снизьте его на 10–20%.'
    },
    {
      title: 'Pressure Advance',
      text: '**Шаг 3 из 5 — Pressure Advance**\nOrcaSlicer → Calibration → Pressure Advance (Line или Tower).\nНапечатайте тест и выберите участок с ровными углами и без наплывов.\nПришлите фото и значение PA из OrcaSlicer.',
      help: 'Смотрите на углы и концы линий: лучший участок — ровные углы без наплывов и без недолива. Если не понятно, пришлите фото — покажу, на что смотреть.'
    },
    {
      title: 'Flow Ratio',
      text: '**Шаг 4 из 5 — Flow Ratio**\nOrcaSlicer → Calibration → Flow ratio → YOLO (Recommended).\nЭто не кубик: Orca создаст проект с 11 блоками. Для Bambu снимите галочку «Flow calibration».\nНапечатайте блоки, выберите лучший по верхней поверхности и пришлите фото + модификатор (например, +0.01).',
      help: '11 блоков отличаются потоком. Лучший — самый гладкий верх без щелей и без наплывов. Если все одинаковые, оставьте текущий flow и напишите «пропустить».'
    },
    {
      title: 'Retraction',
      text: '**Шаг 5 из 5 — Retraction**\nOrcaSlicer → Calibration → Retraction.\nНапечатайте тест и выберите вариант с минимумом паутины.\nПришлите фото и значение из OrcaSlicer.',
      help: 'Смотрите на паутину между башенками: лучший вариант — меньше всего нитей. Если разницы нет, оставьте текущий ретракт.'
    }
  ]

  constructor(
    private readonly settings: SettingsService,
    private readonly projects: ProjectService,
    private readonly tools: ToolRegistry,
    private readonly orca: OrcaService,
    private readonly vision: VisionService,
    private readonly devices: DeviceManager,
    private readonly callbacks: AiCallbacks
  ) {}

  private configuredPrinters(): PrinterDevice[] {
    return this.devices.list().filter((device) => !device.virtual && device.source !== 'profile')
  }

  private mentionedPrinter(text: string, printers: PrinterDevice[]): PrinterDevice | null {
    const normalized = text.toLowerCase()
    return printers.find((device) => {
      const name = device.name.trim().toLowerCase()
      const model = device.model.trim().toLowerCase()
      return (name.length >= 3 && normalized.includes(name)) || (model.length >= 3 && normalized.includes(model))
    }) ?? null
  }

  private printerQuestion(printers: PrinterDevice[]): string {
    const lines = printers.map((device) => `- **${device.name}** — ${device.model}${device.connection === 'online' ? ' · в сети' : ' · не в сети'}`)
    return [
      'На каком принтере напечатана деталь?',
      '',
      'Сейчас в профиле несколько активных принтеров:',
      ...lines,
      '',
      'Напишите название принтера — после этого разберу дефект с учётом его профиля, настроек и технической базы. Пока не знаю принтер, не буду подставлять чужие настройки.'
    ].join('\n')
  }

  private async selectPrinterForRun(projectId: string, text: string, hasPhotos: boolean): Promise<{ project: ProjectState; question: string | null }> {
    let project = this.projects.getActive()
    if (!hasPhotos) return { project, question: null }
    const printers = this.configuredPrinters()
    if (printers.length === 0) return { project, question: null }
    const mentioned = this.mentionedPrinter(text, printers)
    const selected = printers.length === 1 ? printers[0] : mentioned
    if (!selected) return { project, question: this.printerQuestion(printers) }
    if (project.deviceId !== selected.id || project.printerId !== (selected.profileId ?? project.printerId)) {
      project = await this.projects.setDevice(projectId, selected.id, selected.profileId ?? project.printerId)
    }
    return { project, question: null }
  }

  async status(): Promise<AiStatus> {
    const [text, vision] = await Promise.all([this.textStatus(), this.vision.status()])
    return {
      ...text,
      visionModel: vision.model,
      visionAvailable: vision.available,
      visionMessage: vision.message,
      visionModels: vision.models
    }
  }

  private async textStatus(): Promise<AiStatus> {
    const config = this.settings.get().ai
    try {
      if (config.provider === 'ollama') {
        const base = normalizeOllamaBase(config.endpoint)
        const response = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(3500) })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const data = await response.json() as { models?: Array<{ name: string }> }
        const models = (data.models ?? []).map((m) => m.name).filter(Boolean)
        if (!models.includes(config.model)) {
          return {
            available: false, provider: 'Ollama', model: config.model, models,
            message: models.length === 0 ? 'В Ollama нет установленных моделей.' : `Модель ${config.model} не найдена. Доступны: ${models.slice(0, 4).join(', ')}.`
          }
        }
        return { available: true, provider: 'Ollama', model: config.model, models, message: `Ollama · ${config.model}` }
      }
      if (!config.apiKey) {
        return { available: false, provider: 'OpenAI-совместимый', model: config.model, models: [], message: 'Не указан API-ключ.' }
      }
      const base = normalizeOpenAiBase(config.endpoint)
      const response = await fetch(`${base}/models`, {
        headers: { Authorization: `Bearer ${config.apiKey}` },
        signal: AbortSignal.timeout(4500)
      })
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`)
      }
      const data = await response.json() as { data?: Array<{ id: string }> }
      const models = (data.data ?? []).map((m) => m.id).filter(Boolean)
      if (models.length > 0 && !models.includes(config.model)) {
        return { available: false, provider: 'OpenAI-совместимый', model: config.model, models, message: `Модель ${config.model} не найдена в API. Доступны: ${models.slice(0, 4).join(', ')}.` }
      }
      return { available: true, provider: 'OpenAI-совместимый', model: config.model, models, message: `${config.model} · подключение проверено` }
    } catch (error) {
      return {
        available: false, provider: config.provider === 'ollama' ? 'Ollama' : 'OpenAI-совместимый', model: config.model, models: [],
        message: `AI недоступен: ${error instanceof Error ? error.message : String(error)}`
      }
    }
  }

  async listModels(query?: { provider: 'ollama' | 'openai'; endpoint: string; apiKey?: string }): Promise<string[]> {
    const config = this.settings.get().ai
    const provider = query?.provider ?? config.provider
    const endpoint = query?.endpoint ?? config.endpoint
    const storedKey = provider === 'openai'
      ? (endpoint === config.visionEndpoint ? config.visionApiKey : config.apiKey)
      : ''
    const apiKey = query?.apiKey ?? storedKey
    if (provider === 'ollama') {
      const base = normalizeOllamaBase(endpoint)
      const response = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(5000) })
      if (!response.ok) throw new Error(`Ollama HTTP ${response.status}`)
      const data = await response.json() as { models?: Array<{ name: string }> }
      return (data.models ?? []).map((m) => m.name).filter(Boolean)
    }
    if (!apiKey) return []
    const response = await fetch(`${normalizeOpenAiBase(endpoint)}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(8000)
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const data = await response.json() as { data?: Array<{ id: string }> }
    return (data.data ?? []).map((m) => m.id).filter(Boolean)
  }

  async send(text: string, photoIds: string[] = []): Promise<{ runId: string }> {
    if (this.runningProject) throw new Error('AI уже выполняет запрос. Дождитесь завершения или остановите его.')
    const project = this.projects.getActive()
    const status = await this.status()
    if (!status.available) throw new Error(status.message)
    const uniquePhotoIds = [...new Set(photoIds)].slice(0, 8)
    const attachments = uniquePhotoIds.map((id) => this.projects.getAttachment(project.id, id))
    const pendingPrinterQuestion = [...project.messages].reverse().find((message) => message.role === 'assistant' && message.text.includes('На каком принтере напечатана деталь?'))
    const previousPhotoMessage = pendingPrinterQuestion
      ? [...project.messages].reverse().find((message) => message.role === 'user' && (message.attachments?.length ?? 0) > 0)
      : null
    const contextAttachments = attachments.length > 0 ? attachments : previousPhotoMessage?.attachments ?? []
    if (contextAttachments.length > 0) {
      const visionStatus = await this.vision.status()
      if (!visionStatus.available) throw new Error(visionStatus.message)
    }
    const active = this.projects.getActive()
    const cleaned = text.trim()
    const calibrationRequest = /(калибров|flow rate|pressure advance|temperature tower|температурн\w* башн|максимальн\w* поток|volumetric)/i.test(cleaned)
    const calibrationStop = /(закончил\w*|хватит|готово с калибровк|не надо калибров)/i.test(cleaned)
    const calibrationAdviceRequest = calibrationRequest && !calibrationStop && (attachments.length > 0
      || /(что|как|какой|выбрать|оцени|посмотри|правильн|лучше|результат|фото|после калибров)/i.test(cleaned))
      || (attachments.length > 0 && /(какое значение|что поставить|какую (зону|выбирать|выбрать|ставить)|какой (выбирать|выбрать)|что выбрать|нормальн|это норм|норма для|башенк|ретракт|retraction)/i.test(cleaned))
    this.redirectCalibration = false
    this.calibrationAdvice = false
    this.filamentRedirect = false
    if (calibrationAdviceRequest) {
      this.calibrationAdvice = true
      this.calibrationSession.active = false
      this.calibrationSession.index = 0
    } else if (calibrationRequest && !calibrationStop) {
      this.redirectCalibration = true
      this.calibrationSession.active = false
      this.calibrationSession.index = 0
      this.callbacks.emit({ type: 'ui-action', action: 'open-calibration' })
    }
    if (calibrationStop) {
      this.redirectCalibration = false
      this.calibrationSession.active = false
    }
    const filamentChangeRequest = /(поменял|сменил|заменил|поставил|установил)[^.!?]{0,60}(катушк|пластик|филамент|пруток|бобин)|(катушк|пластик|филамент|пруток|бобин)[^.!?]{0,40}(поменял|сменил|заменил|нов)/i.test(cleaned)
    if (filamentChangeRequest && !calibrationRequest && !calibrationAdviceRequest) {
      this.filamentRedirect = true
      this.calibrationSession.active = false
    }
    // Restore the wizard after an app restart: the last assistant message
    // carries the step number, so navigation commands keep working.
    if (!this.calibrationSession.active && /(назад|дальше|шаг|пропустить|готово)/i.test(cleaned)) {
      const lastAssistant = [...active.messages].reverse().find((message) => message.role === 'assistant')
      const stepMatch = lastAssistant ? /Шаг\s*(\d+)\s*из\s*5/i.exec(lastAssistant.text) : null
      if (stepMatch) {
        this.calibrationSession.active = true
        this.calibrationSession.index = Math.max(0, Math.min(4, Number(stepMatch[1]) - 1))
      }
    }
    const calibrationActive = this.calibrationSession.active
    const userText = cleaned || (attachments.length
      ? (calibrationActive
        ? 'Пользователь прислал скриншот OrcaSlicer или фото теста в рамках калибровки. Помоги с текущим шагом.'
        : 'Проанализируй фотографии и найди видимые дефекты печати.')
      : '')
    if (!userText) throw new Error('Введите запрос.')
    const runId = randomUUID()
    const messageId = randomUUID()
    const userMessage: ChatMessage = {
      id: randomUUID(),
      role: 'user',
      text: userText,
      createdAt: new Date().toISOString(),
      attachments
    }
    await this.projects.appendMessage(active.id, userMessage)
    this.callbacks.projectUpdated(this.projects.getActive())
    this.callbacks.emit({ type: 'run-start', runId, messageId, userMessage })
    if (/(где|куда|как).{0,80}(добав|измен|смен|найти|выбрать).{0,40}(филамент|материал|катушк)|открой.{0,40}(филамент|материал|катушк)/i.test(userText)) {
      this.callbacks.emit({ type: 'ui-action', action: 'open-material-catalog' })
    }

    const controller = new AbortController()
    this.activeRuns.set(runId, { controller, projectId: active.id })
    this.runningProject = active.id
    void this.run(runId, messageId, active.id, userText, contextAttachments, controller.signal)
    return { runId }
  }

  cancel(runId: string): void {
    const run = this.activeRuns.get(runId)
    if (!run) return
    run.controller.abort()
  }

  private async run(runId: string, messageId: string, projectId: string, userText: string, attachments: ChatAttachment[], signal: AbortSignal): Promise<void> {
    const calibrationActive = this.calibrationSession.active
    const calibrationAdvice = this.calibrationAdvice
    this.calibrationAdvice = false
    const printQualityMode = attachments.length > 0 && !calibrationActive && !calibrationAdvice
      && /(качество|дефект|караблик|benchy|кубик|что не так|оцени|нормально)/i.test(userText)
    const steps: ToolStep[] = []
    let finalText = ''
    let sliceId: string | undefined
    let visionReport: VisionReport | undefined
    let defectFix: DefectFixPlan | undefined
    let procedureInvite: ChatMessage['procedureInvite']
    let settingsVerification: SettingsVerification[] = []
    let pendingMaintenanceTitle: string | null = null
    try {
      const pendingFix = this.pendingFixes.get(projectId)
      if (pendingFix && /^(да|давай|ок|подтверждаю|применяй|попробуем|согласен)/i.test(userText.trim())) {
        this.pendingFixes.delete(projectId)
        if (/калибров/i.test(userText)) {
          this.callbacks.emit({ type: 'ui-action', action: 'open-calibration' })
          const assistantMessage: ChatMessage = {
            id: messageId,
            role: 'assistant',
            text: `Хорошо, открыл «Калибровки». Начните с теста: ${pendingFix.calibration?.test ?? 'Flow Ratio'}.`,
            createdAt: new Date().toISOString(),
            steps,
            kind: 'workflow'
          }
          await this.projects.appendMessage(projectId, assistantMessage)
          this.callbacks.projectUpdated(this.projects.getActive())
          this.callbacks.emit({ type: 'run-complete', runId, message: assistantMessage })
          return
        }
        if (pendingFix.changes.length > 0) {
          const result = await this.tools.execute('update_print_settings', defectToolArgs(pendingFix), { projectId, onProgress: () => {} })
          const assistantMessage: ChatMessage = {
            id: messageId,
            role: 'assistant',
            text: `Применил: ${pendingFix.changes.map((change) => `${change.key}: ${change.from} → ${change.to}`).join(', ')}.\n\n${result.summary}`,
            createdAt: new Date().toISOString(),
            steps,
            kind: 'workflow'
          }
          await this.projects.appendMessage(projectId, assistantMessage)
          this.callbacks.projectUpdated(this.projects.getActive())
          this.callbacks.emit({ type: 'run-complete', runId, message: assistantMessage })
          return
        }
      }
      if (pendingFix && /^(нет|не надо|отмена|отмени)/i.test(userText.trim())) {
        this.pendingFixes.delete(projectId)
        const assistantMessage: ChatMessage = {
          id: messageId,
          role: 'assistant',
          text: 'Хорошо, ничего не меняю. Если понадобится — скажите, какой тест или параметр поправить.',
          createdAt: new Date().toISOString(),
          steps,
          kind: 'workflow'
        }
        await this.projects.appendMessage(projectId, assistantMessage)
        this.callbacks.projectUpdated(this.projects.getActive())
        this.callbacks.emit({ type: 'run-complete', runId, message: assistantMessage })
        return
      }
      if (this.redirectCalibration) {
        this.redirectCalibration = false
        const assistantMessage: ChatMessage = {
          id: messageId,
          role: 'assistant',
          text: 'Открыл вкладку «Калибровки». Выберите тест и нажмите «Напечатать тест» — дальше приложение само подготовит и отправит его на принтер.',
          createdAt: new Date().toISOString(),
          steps,
          kind: 'workflow'
        }
        await this.projects.appendMessage(projectId, assistantMessage)
        this.callbacks.projectUpdated(this.projects.getActive())
        this.callbacks.emit({ type: 'run-complete', runId, message: assistantMessage })
        return
      }
      if (this.filamentRedirect) {
        this.filamentRedirect = false
        const kind = /petg/i.test(userText) ? 'PETG' : /tpu/i.test(userText) ? 'TPU' : /abs|asa/i.test(userText) ? 'ABS/ASA' : 'PLA'
        const sequence = kind === 'PETG'
          ? 'Flow Ratio → Temperature → Retraction'
          : kind === 'TPU'
            ? 'Temperature → Max Volumetric → Retraction'
            : kind === 'ABS/ASA'
              ? 'Temperature → Flow Ratio'
              : 'Flow Ratio → Temperature'
        const assistantMessage: ChatMessage = {
          id: messageId,
          role: 'assistant',
          text: `После смены пластика нужно сделать две вещи.\n\n1. Откройте «Настройки» и выберите модель и тип нового пластика — чтобы проект считал температуру, поток и ограничения уже для него.\n2. Перейдите в раздел «Калибровки» и обязательно выполните калибровку: ${sequence}.\n\nБез калибровки новый пластик может печатать с недоподачей, соплями или перегревом, даже если это та же марка. Вкладка «Калибровки» сама подготовит тест и отправит его на принтер.`,
          createdAt: new Date().toISOString(),
          steps,
          kind: 'workflow'
        }
        await this.projects.appendMessage(projectId, assistantMessage)
        this.callbacks.projectUpdated(this.projects.getActive())
        this.callbacks.emit({ type: 'run-complete', runId, message: assistantMessage })
        return
      }
      let project = await this.projects.openProject(projectId)
      const printerDecision = await this.selectPrinterForRun(projectId, userText, attachments.length > 0)
      project = printerDecision.project
      if (printerDecision.question) {
        const assistantMessage: ChatMessage = {
          id: messageId,
          role: 'assistant',
          text: printerDecision.question,
          createdAt: new Date().toISOString(),
          steps,
          kind: 'workflow'
        }
        await this.projects.appendMessage(projectId, assistantMessage)
        this.callbacks.projectUpdated(this.projects.getActive())
        this.callbacks.emit({ type: 'run-complete', runId, message: assistantMessage })
        return
      }
      const historyProject = project.messages.length > 0 && project.messages[project.messages.length - 1].role === 'user'
        ? { ...project, messages: project.messages.slice(0, -1) }
        : project
      const previousPhotoMessage = historyProject.messages
        .slice()
        .reverse()
        .find((message) => message.role === 'user' && (message.attachments?.length ?? 0) > 0)
      const currentMessageHasPhotos = (project.messages.at(-1)?.attachments?.length ?? 0) > 0
      const visionQuestion = attachments.length > 0 && !currentMessageHasPhotos && previousPhotoMessage
        ? previousPhotoMessage.text
        : userText
      const history = historyProject.messages
        .filter((message) => message.role === 'user' || message.role === 'assistant')
        .slice(-24)
      const conversation: ModelMessage[] = [{ role: 'system', content: buildSystemPrompt(project) }]
      for (const message of history) {
        let content = message.text
        if (message.attachments?.length) {
          content = `[К запросу приложено фотографий: ${message.attachments.length}]\n${content}`
        }
        if (message.visionReport) {
          content += `\n[Vision-отчёт по тем фотографиям, только наблюдения и гипотезы]: ${message.visionReport.summary}`
        }
        if (content.trim()) conversation.push({ role: message.role, content })
      }

      const intentText = `${visionQuestion}\n${userText}`
      const filamentChangeIntent = /(поменял|сменил|заменил|поставил|установил)[^.!?]{0,60}(катушк|пластик|филамент|пруток|бобин)|(катушк|пластик|филамент|пруток|бобин)[^.!?]{0,40}(поменял|сменил|заменил|нов)/i.test(intentText)
      if (calibrationActive) {
        conversation.push({
          role: 'system',
          content: [
            'РЕЖИМ КАЛИБРОВКИ АКТИВЕН. Это многошаговый диалог, а не разовый вопрос.',
            'Порядок калибровки по официальной вики OrcaSlicer: 1) Temperature, 2) Max Volumetric Speed, 3) Pressure Advance, 4) Flow Ratio, 5) Retraction.',
            'Текущий шаг: temperature (температурная башня). Не переходи к следующему шагу, пока пользователь не прислал результат текущего.',
            'В OrcaSlicer 2.5.x Flow Ratio — это НЕ кубик. Calibration → Flow ratio → YOLO (Recommended): создаётся проект с 11 блоками. После печати выбирается лучший блок, flow обновляется по формуле OldFlowRatio ± modifier. Вариант Pass 1/2 — 9 и 10 блоков, значения в процентах.',
            'Для Bambu Lab в настройках печати снимите галочку «Flow calibration» перед тестом.',
            'После завершения калибровки создайте новый проект, чтобы выйти из режима калибровки.',
            'Не анализируй модель проекта, не ищи дефекты печати и не показывай оценку изделия, если пользователь не просит об этом отдельно.',
            'Если пользователь прислал скриншот OrcaSlicer — прочитай, что на экране, и скажи РОВНО ОДНО следующее действие: куда нажать или что выбрать. Не выдавай сразу всю инструкцию.',
            'Если прислал фото напечатанного теста — оцени результат и попроси точное значение, которое он видит в OrcaSlicer.',
            'После каждого действия проси скриншот или фото и жди ответа. Один шаг за сообщение.',
            'Ответ — максимум 2–3 предложения: одно действие и один вопрос. Не используй нумерованные списки и не расписывай будущие шаги.',
            'Не загружай OrcaCube автоматически. Кубик — только альтернатива, если нет OrcaSlicer.',
            'Не предлагай подготовку G-code и не упоминай OctoPrint или Moonraker, если принтер Bambu: печать запускается в разделе «Принтеры».',
            'Физическую печать выполняет пользователь; не утверждай, что тест напечатан или калибровка выполнена.'
          ].join('\n')
        })
      }
      if (filamentChangeIntent) {
        conversation.push({
          role: 'system',
          content: [
            'ПОЛЬЗОВАТЕЛЬ СМЕНИЛ КАТУШКУ ПЛАСТИКА.',
            'Не пересказывай предыдущую работу по модели и не выдавай её итог за ответ на этот вопрос.',
            'Сначала уточни: тип пластика (PLA/PETG/ABS/ASA/TPU), производитель, марка/линейка, цвет; при необходимости — партия и сушился ли пластик.',
            'Затем кратко объясни порядок: обновить материал в проекте, прочистить сопло от остатков старого пластика (purge), проверить диаметр и влажность, откалибровать flow rate, pressure advance и температуру, сделать тестовую печать.',
            'Обязательно скажи, что даже одна марка у одного производителя отличается от партии к партии по пигменту, диаметру и влажности, поэтому калибровка после смены катушки рекомендуется.',
            'Не запускай печать и не меняй настройки без ответа пользователя.'
          ].join('\n')
        })
      }
      if (attachments.length > 0) {
        const step: ToolStep = {
          id: randomUUID(),
          name: 'vision_analysis',
          label: 'Анализ фотографий',
          status: 'running',
          detail: `Проверяю ${attachments.length} фото${attachments.length === 1 ? '' : ' и сопоставляю с моделью'}`,
          startedAt: new Date().toISOString()
        }
        steps.push(step)
        this.callbacks.emit({ type: 'step', runId, step: { ...step } })
        try {
          const equipmentIntent = /(сопл|хотэнд|hotend|экструдер|ремен|натяж|направляющ|вентилятор|кабел|разъ[её]м|ptfe|датчик|hms|каретк|подшипник|нагрев|термистор|дисплей|шестерн|хот-энд|дюза)/i.test(intentText)
          const analysis = await this.vision.analyze(attachments, visionQuestion, {
            mode: printQualityMode ? 'print_quality' : calibrationActive || calibrationAdvice ? 'calibration' : equipmentIntent ? 'equipment' : 'part'
          })
          visionReport = analysis.report
          step.status = 'done'
          step.detail = analysis.report.summary
          step.finishedAt = new Date().toISOString()
          this.callbacks.emit({ type: 'step', runId, step: { ...step } })
          conversation.push({
            role: 'system',
            content: (calibrationActive ? [
              'РЕЗУЛЬТАТ VISION-АНАЛИЗА В РЕЖИМЕ КАЛИБРОВКИ.',
              'Если это скриншот OrcaSlicer — перечисли видимые настройки (принтер, материал, flow, PA, температура) и скажи РОВНО ОДНО следующее действие: куда нажать или что изменить.',
              'Если это фото напечатанного теста — оцени результат и попроси точное значение из OrcaSlicer.',
              'Не ищи дефекты изделия и не показывай оценку модели, если пользователь не просит.',
              'Один шаг за сообщение, затем жди скриншот или ответ.',
              JSON.stringify(analysis.report).slice(0, 40_000)
            ] : [
              'РЕЗУЛЬТАТ РЕАЛЬНОГО VISION-АНАЛИЗА ФОТОГРАФИЙ.',
              'Используй только эти наблюдения как визуальные факты. Поле confirmed=true — подтверждённое наблюдение; confirmed=false — предположение.',
              'Сопоставляй отчёт с моделью проекта только если пользователь явно просил сравнение. Он может печатать другой проект, поэтому не заявляй, что объект «не соответствует модели», без такого запроса.',
              'Если на фото другой объект, всё равно используй подтверждённые видимые дефекты печати. Несовпадение с моделью не отменяет диагноз по самому изделию.',
              'Если пользователь просит исправить, можешь применить допустимые изменения настроек или геометрии инструментами. Не запускай физическую печать.',
              JSON.stringify(analysis.report).slice(0, 40_000)
            ]).join('\n')
          })
        } catch (error) {
          step.status = 'error'
          step.detail = error instanceof Error ? error.message : String(error)
          step.finishedAt = new Date().toISOString()
          this.callbacks.emit({ type: 'step', runId, step: { ...step } })
          conversation.push({
            role: 'system',
            content: `Vision-анализ фотографий не выполнен: ${step.detail}. Не придумывай содержимое фотографий; сообщи об ошибке и честно предложи повторить после настройки Vision-модели.`
          })
        }
      }

      if (printQualityMode && visionReport) {
        finalText = this.printQualityReply(visionReport)
        const assistantMessage: ChatMessage = {
          id: messageId,
          role: 'assistant',
          text: finalText,
          createdAt: new Date().toISOString(),
          steps,
          visionReport,
          kind: 'workflow'
        }
        await this.projects.appendMessage(projectId, assistantMessage)
        this.callbacks.projectUpdated(this.projects.getActive())
        this.callbacks.emit({ type: 'run-complete', runId, message: assistantMessage })
        return
      }
      const applyIntent = /(исправ|измен|примен|помен|настро|устрани|подбери|что делать|как убрать)/i.test(intentText)
      if (visionReport && applyIntent) {
        const activeProject = this.projects.getActive()
        const plan = planDefectFix(visionReport, activeProject.settings, getMaterial(activeProject.materialId), getPrinter(activeProject.printerId))
        if (plan.changes.length > 0 || plan.calibration) {
          this.pendingFixes.set(projectId, plan)
          const changes = plan.changes.map((change) => `${change.key}: ${change.from} → ${change.to}`).join(', ')
          const assistantMessage: ChatMessage = {
            id: messageId,
            role: 'assistant',
            text: `По фото: ${visionReport.summary}\n\nПредлагаю ${changes ? `изменить: ${changes}` : 'сделать калибровку'}${plan.calibration ? `\nИли сделать калибровку: ${plan.calibration.test} — ${plan.calibration.reason}` : ''}.\n\nПопробуем? Ответьте «да» — применю настройки. Если хотите сначала калибровку — ответьте «да, калибровку».`,
            createdAt: new Date().toISOString(),
            steps,
            kind: 'workflow'
          }
          await this.projects.appendMessage(projectId, assistantMessage)
          this.callbacks.projectUpdated(this.projects.getActive())
          this.callbacks.emit({ type: 'run-complete', runId, message: assistantMessage })
          return
        }
      }
      if (visionReport && applyIntent) {
        const activeProject = this.projects.getActive()
        const plan = planDefectFix(visionReport, activeProject.settings, getMaterial(activeProject.materialId), getPrinter(activeProject.printerId))
        defectFix = plan

        if (plan.changes.length > 0) {
          const fixStep: ToolStep = {
            id: randomUUID(),
            name: 'apply_defect_fix',
            label: 'Исправление дефекта',
            status: 'running',
            detail: `${plan.label}: применяю безопасные параметры`,
            startedAt: new Date().toISOString()
          }
          steps.push(fixStep)
          this.callbacks.emit({ type: 'step', runId, step: { ...fixStep } })
          try {
            const result = await this.tools.execute('update_print_settings', defectToolArgs(plan), {
              projectId,
              onProgress: (detail) => {
                fixStep.detail = detail
                this.callbacks.emit({ type: 'step', runId, step: { ...fixStep } })
              }
            })
            fixStep.status = 'done'
            fixStep.detail = result.summary
            fixStep.finishedAt = new Date().toISOString()
            const updated = this.projects.getActive()
            this.callbacks.projectUpdated(updated)
            conversation.push({
              role: 'system',
              content: [
                'ПЛАН ИСПРАВЛЕНИЯ УЖЕ ПРИМЕНЁН К ПРОЕКТУ И СОХРАНЁН.',
                'Не спрашивай разрешения и не предлагай «хотите, чтобы я изменил» — изменения уже внесены.',
                'Объясни, что именно изменено и почему. Если нужна калибровка, предложи конкретный тест и дай ссылку только как обоснование, а не как обязательный шаг.',
                JSON.stringify({
                  label: plan.label,
                  confidence: plan.confidence,
                  changes: plan.changes,
                  calibration: plan.calibration,
                  notes: plan.notes
                }).slice(0, 12_000)
              ].join('\n')
            })
            this.callbacks.emit({ type: 'step', runId, step: { ...fixStep } })
          } catch (error) {
            fixStep.status = 'error'
            fixStep.detail = error instanceof Error ? error.message : String(error)
            fixStep.finishedAt = new Date().toISOString()
            conversation.push({
              role: 'system',
              content: `ПЛАН ИСПРАВЛЕНИЯ НЕ ПРИМЕНЁН: ${fixStep.detail}. Не утверждай, что настройки изменены.`
            })
            this.callbacks.emit({ type: 'step', runId, step: { ...fixStep } })
          }
        } else if (plan.calibration) {
          conversation.push({
            role: 'system',
            content: [
              'ПО ФОТО НЕЛЬЗЯ УВЕРЕННО ПРИМЕНИТЬ ИЗМЕНЕНИЯ БЕЗ КАЛИБРОВКИ.',
              'Предложи конкретный тест и объясни причину. Ссылку дай только как источник процедуры.',
              JSON.stringify({ label: plan.label, confidence: plan.confidence, calibration: plan.calibration, notes: plan.notes }).slice(0, 8_000)
            ].join('\n')
          })
        }
      }

      conversation.push({ role: 'user', content: userText })

      const wantsProcedure = /(как|помог|инструкц|покаж|подтян|почист|замен|открой|проведи|пройди|научи)/i.test(userText)
      const maintenanceIntent = !calibrationActive && /(обслуж|регламент|почист|смаз|натяж|ремен|сопл|хотэнд|hotend|экструдер|вентилятор|направляющ|ремонт|замен)/i.test(userText)
      if (wantsProcedure && maintenanceIntent && project.deviceId) {
        const plannerStep: ToolStep = {
          id: randomUUID(),
          name: 'planner_maintenance',
          label: 'Планирование обслуживания',
          status: 'running',
          detail: 'Ищу официальную процедуру для выбранного принтера',
          startedAt: new Date().toISOString()
        }
        steps.push(plannerStep)
        this.callbacks.emit({ type: 'step', runId, step: { ...plannerStep } })
        try {
          const search = await this.tools.execute('search_knowledge', { query: userText, device_id: project.deviceId }, {
            projectId,
            onProgress: () => undefined
          })
          const firstProcedure = Array.isArray((search.data as any).results)
            ? (search.data as any).results.find((item: any) => item.kind === 'procedure')
            : null
          if (firstProcedure) {
            const procedure = await this.tools.execute('get_maintenance_procedure', { procedure_id: firstProcedure.id, device_id: project.deviceId }, {
              projectId,
              onProgress: () => undefined
            })
            if (procedure.ui?.type === 'procedure') {
              procedureInvite = {
                deviceId: procedure.ui.deviceId,
                procedureId: procedure.ui.procedureId,
                title: procedure.ui.title,
                sourceUrl: procedure.ui.sourceUrl
              }
            }
            conversation.push({
              role: 'system',
              content: [
                'PLANNER НАШЁЛ ОФИЦИАЛЬНУЮ ПРОЦЕДУРУ ДЛЯ ЭТОГО ПРИНТЕРА.',
                'Используй её шаги, source и URL. Не говори, что инструкция не найдена.',
                'Не добавляй шаги от другой модели. Не утверждай, что работа выполнена.',
                JSON.stringify({ search: search.data, procedure: procedure.data }).slice(0, 24_000)
              ].join('\n')
            })
            plannerStep.status = 'done'
            plannerStep.detail = `Найдена официальная процедура: ${procedure.ui?.type === 'procedure' ? procedure.ui.title : firstProcedure.title}`
          } else {
            conversation.push({
              role: 'system',
              content: 'PLANNER: точной официальной процедуры для этой модели не найдено. Честно скажи об этом и не подменяй её инструкцией другой модели.'
            })
            plannerStep.status = 'done'
            plannerStep.detail = 'Точной официальной процедуры для этой модели не найдено'
          }
        } catch (error) {
          plannerStep.status = 'error'
          plannerStep.detail = error instanceof Error ? error.message : String(error)
          conversation.push({ role: 'system', content: `PLANNER: поиск процедуры не выполнен (${plannerStep.detail}). Не выдумывай инструкцию.` })
        }
        plannerStep.finishedAt = new Date().toISOString()
        this.callbacks.emit({ type: 'step', runId, step: { ...plannerStep } })
      }

      const diagnosticIntent = /(дефект|шум|вибрац|полос|слой|недоподач|переподач|засор|струн|string|отсло|короб|трещ|люфт|неисправ|ошибк|hms|качеств|пропуск)/i.test(userText)
      if (diagnosticIntent && project.deviceId) {
        const diagnosticStep: ToolStep = {
          id: randomUUID(),
          name: 'planner_history',
          label: 'Учёт технической истории',
          status: 'running',
          detail: 'Проверяю наработку, обслуживание и прошлые неисправности принтера',
          startedAt: new Date().toISOString()
        }
        steps.push(diagnosticStep)
        this.callbacks.emit({ type: 'step', runId, step: { ...diagnosticStep } })
        try {
          const status = await this.tools.execute('get_maintenance_status', { device_id: project.deviceId }, {
            projectId,
            onProgress: () => undefined
          })
          conversation.push({
            role: 'system',
            content: [
              'ПЛАНИРОВЩИК ПРОВЕРИЛ ТЕХНИЧЕСКУЮ ИСТОРИЮ ПРИНТЕРА.',
              'Учитывай её при диагностике, но не объявляй просроченное обслуживание доказанной причиной дефекта.',
              JSON.stringify(status.data).slice(0, 16_000)
            ].join('\n')
          })
          diagnosticStep.status = 'done'
          diagnosticStep.detail = status.summary
        } catch (error) {
          diagnosticStep.status = 'error'
          diagnosticStep.detail = error instanceof Error ? error.message : String(error)
        }
        diagnosticStep.finishedAt = new Date().toISOString()
        this.callbacks.emit({ type: 'step', runId, step: { ...diagnosticStep } })
      }

      const config = this.settings.get().ai
      if (calibrationActive) {
        finalText = await this.calibrationReply(userText, visionReport?.summary, projectId)
      } else if (calibrationAdvice) {
        finalText = this.calibrationAdviceReply(visionReport, userText)
      }
      if (!finalText) for (let turn = 0; turn < 12; turn++) {
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
        const response = config.provider === 'ollama'
          ? await this.callOllama(conversation as any, signal)
          : await this.callOpenAI(conversation as any, signal)
        const assistant = response.message
        const toolCalls = normalizeToolCalls(assistant.tool_calls)
        if (toolCalls.length === 0) {
          finalText = (assistant.content || '').trim()
          break
        }
        conversation.push({
          role: 'assistant',
          content: assistant.content || '',
          tool_calls: toolCalls.map((call) => ({ id: call.id, function: { name: call.function.name, arguments: call.function.arguments } }))
        } as ModelMessage)
        for (const call of toolCalls) {
          if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
          const step: ToolStep = {
            id: randomUUID(),
            name: call.function.name,
            label: this.tools.label(call.function.name),
            status: 'running',
            startedAt: new Date().toISOString()
          }
          steps.push(step)
          this.callbacks.emit({ type: 'step', runId, step: { ...step } })
          try {
            const args = normalizeArguments(call.function.arguments)
            if (calibrationActive && /^(slice_model|prepare_model|validate_gcode|analyze_model|repair_model|auto_orient|load_calibration_cube)$/.test(call.function.name)) {
              throw new Error('Во время калибровки не запускай подготовку модели, слайсинг и ремонт. Помоги пользователю с текущим шагом OrcaSlicer.')
            }
            if (defectFix && call.function.name === 'update_print_settings') {
              throw new Error('Настройки уже применены автоматически по плану исправления. Повторное изменение запрещено, чтобы не перезаписать безопасные значения.')
            }
            const result = await this.tools.execute(call.function.name, args, {
              projectId,
              onProgress: (detail) => {
                step.detail = detail
                this.callbacks.emit({ type: 'step', runId, step: { ...step } })
              }
            })
            step.status = 'done'
            step.detail = result.summary
            step.finishedAt = new Date().toISOString()
            const slice = (result.data as any)?.slice_id
            if (typeof slice === 'string') sliceId = slice
            const verification = (result.data as any)?.settings_verification
            if (Array.isArray(verification) && verification.length > 0) settingsVerification = verification as SettingsVerification[]
            const pending = (result.data as any)?.pending
            if (pending?.title) pendingMaintenanceTitle = String(pending.title)
            if (result.ui?.type === 'material_catalog') {
              this.callbacks.emit({ type: 'ui-action', action: 'open-material-catalog' })
            }
            if (result.ui?.type === 'procedure') {
              procedureInvite = {
                deviceId: result.ui.deviceId,
                procedureId: result.ui.procedureId,
                title: result.ui.title,
                sourceUrl: result.ui.sourceUrl
              }
            }
            conversation.push({
              role: 'tool',
              content: JSON.stringify(result.data).slice(0, 30_000),
              tool_call_id: call.id,
              tool_name: call.function.name
            })
            this.callbacks.projectUpdated(this.projects.getActive())
            this.callbacks.emit({ type: 'step', runId, step: { ...step } })
          } catch (error) {
            step.status = 'error'
            step.detail = error instanceof Error ? error.message : String(error)
            step.finishedAt = new Date().toISOString()
            conversation.push({
              role: 'tool',
              content: JSON.stringify({ error: step.detail }).slice(0, 10_000),
              tool_call_id: call.id,
              tool_name: call.function.name
            })
            this.callbacks.emit({ type: 'step', runId, step: { ...step } })
          }
        }
      }
      if (!finalText) {
        try {
          finalText = await this.summarize(conversation, signal, userText)
        } catch {
          // The deterministic status summary below still reports actual tool results.
        }
      }
      if (steps.length > 0) {
        const verifiedProject = this.projects.getActive()
        const criticalTools = new Set([
          'analyze_model', 'repair_model', 'transform_model', 'resize_model', 'auto_orient',
          'center_on_bed', 'update_print_settings', 'slice_model', 'slice_embedded_3mf', 'validate_gcode',
          'create_custom_material'
        ])
        const machineFactsChanged = steps.some((step) => step.status === 'done' && criticalTools.has(step.name))
        if (!finalText || (machineFactsChanged && !filamentChangeIntent && !calibrationActive && !numbersAreGrounded(finalText, verifiedProject))) {
          finalText = factualSummary(verifiedProject, visionReport)
        }
      }
      if (!finalText) {
        finalText = fallbackSummary(steps)
      }
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
      if (settingsVerification.length > 0) {
        const failed = settingsVerification.filter((item) => !item.applied)
        const note = failed.length > 0
          ? `\n\n**Проверка Orca:** ${settingsVerification.length - failed.length} из ${settingsVerification.length} параметров подтверждены. Не применены: ${failed.map((item) => `${item.key} (ожидалось ${String(item.requested)}, получено ${String(item.actual)})`).join('; ')}.`
          : `\n\n**Проверка Orca:** все ${settingsVerification.length} явно заданных параметров подтверждены в effective-settings.`
        if (!/проверка orca|effective-settings|подтверждены/i.test(finalText)) finalText += note
      }
      if (pendingMaintenanceTitle && !/ожидает подтверждения/i.test(finalText)) {
        finalText += `\n\nЗапись «${pendingMaintenanceTitle}» ожидает подтверждения в интерфейсе; в историю она ещё не внесена.`
      }
      if (defectFix?.calibration && !/калибров/i.test(finalText)) {
        finalText += `\n\n**Калибровка:** ${defectFix.calibration.test} — ${defectFix.calibration.reason}\n${defectFix.calibration.url}`
      }
      if (visionReport && /(тест|калибров|tower|flow ratio|pressure advance|retraction|volumetric)/i.test(visionReport.summary)
        && !/Рекомендованный порядок/.test(finalText) && !/это Retraction-тест/.test(finalText)) {
        finalText += '\n\n**Рекомендованный порядок калибровки:**\n1. Просушить пластик.\n2. Temperature.\n3. Retraction.\n4. Flow Ratio.\n5. Max Volumetric.'
      }
      const assistantMessage: ChatMessage = {
        id: messageId,
        role: 'assistant',
        text: finalText,
        createdAt: new Date().toISOString(),
        steps,
        kind: 'workflow',
        sliceId,
        visionReport,
        defectFix,
        procedureInvite
      }
      await this.projects.appendMessage(projectId, assistantMessage)
      this.callbacks.projectUpdated(this.projects.getActive())
      this.callbacks.emit({ type: 'run-complete', runId, message: assistantMessage })
    } catch (error) {
      const aborted = error instanceof DOMException && error.name === 'AbortError' || signal.aborted
      const text = aborted ? 'Остановлено пользователем.' : `Не удалось завершить запрос: ${error instanceof Error ? error.message : String(error)}`
      const assistantMessage: ChatMessage = {
        id: messageId,
        role: 'assistant',
        text,
        createdAt: new Date().toISOString(),
        steps: steps.map((step) => step.status === 'running' ? { ...step, status: 'error', detail: 'Выполнение прервано', finishedAt: new Date().toISOString() } : step),
        kind: 'workflow',
        error: true,
        visionReport
      }
      try {
        await this.projects.appendMessage(projectId, assistantMessage)
        this.callbacks.projectUpdated(this.projects.getActive())
      } catch {
        // Keep the original error visible even if persistence failed.
      }
      this.callbacks.emit({ type: 'run-error', runId, error: text, message: assistantMessage })
    } finally {
      this.activeRuns.delete(runId)
      if (this.runningProject === projectId) this.runningProject = null
    }
  }

  private printQualityReply(report: VisionReport): string {
    const confirmed = report.findings.filter((finding) => finding.confirmed || finding.severity === 'serious')
    if (confirmed.length === 0) {
      return '**Дефектов не видно.** Печать выглядит нормально: стенки, углы и верхняя поверхность без явных разрывов, сдвигов и наплывов.\n\nЕсли хочешь точнее — пришли фото сбоку и сверху при ровном свете.'
    }
    const failed = confirmed.some((finding) => finding.severity === 'serious' || /failure|сорван|упал|оторв/i.test(`${finding.category} ${finding.title}`))
    const bullets = confirmed.slice(0, 3).map((finding) =>
      `- **${finding.title}** — ${finding.visibleEvidence}${finding.probableCauses[0] ? ` Причина: ${finding.probableCauses[0]}` : ''}`).join('\n')
    const action = report.recommendations[0] ?? confirmed[0]?.recommendations[0] ?? 'Сделать фото сбоку и сверху, затем повторить тест.'
    return `**${failed ? 'Печать сорвалась или близка к этому.' : 'Есть дефекты.'}**\n\n${bullets}\n\n**Что сделать:** ${action}`
  }

  private calibrationAdviceReply(report: VisionReport | undefined, text: string): string {
    if (!report) {
      return 'Чтобы дать точный совет, пришлите фото напечатанного теста. Укажите, какой это тест: Flow Ratio, Temperature, Pressure Advance, Retraction или Max Volumetric.'
    }
    const summary = report.summary.trim()
    const lower = summary.toLowerCase()
    const retractionPhoto = /((две|два|двумя|двух)[^.]{0,30}(колонн|башен|башн|цилиндр|столбик|столб))|((колонн|башен|башн|цилиндр|столбик|столб)[^.]{0,30}(подлож|площадк))/i.test(lower)
    if (retractionPhoto) {
      const current = this.projects.getActive().settings.retractionLength ?? 0.8
      return `**По фото:** это Retraction-тест Orca — площадка с двумя башенками. Его высота около 9–10 мм, 9 зон по 1 мм: снизу вверх 1 = 0.2 мм, 9 = 1.0 мм.\n\n**Ступенчатость на цилиндрах — нормальный слой, а не дефект.** Для этого теста важно только одно: есть ли струны между башнями.\n\n**Что поставить:** сейчас в профиле ${current} мм. Если между башнями чисто — оставь ${current}. Если есть паутина — попробуй на 0.1–0.2 мм больше, для Bowden — на 0.5 мм.\n\nСкажи, есть ли струны между башнями, и я назову конкретную зону.`
    }
    if (/не видно|не различ|не удалось|плохо видно|переснимите/.test(lower)) {
      return `**По фото:** ${summary}\n\nПереснимите тест сверху, при ровном свете, чтобы были видны все блоки или линии. Без этого выбрать значение нельзя.`
    }
    if (/одинаков|без явных|не отлича|сложно сравнить/.test(lower)) {
      return `**По фото:** ${summary}\n\nЕсли разницы действительно нет — оставьте текущее значение, профиль менять не нужно. Для точного выбора снимите крупным планом 3 блока или зоны при боковом свете: на ровном свете разница почти не видна.`
    }
    const kind = /flow/i.test(text) ? 'flow'
      : /temperature|температур/i.test(text) ? 'temperature'
        : /pressure|pa\b/i.test(text) ? 'pressure_advance'
          : /retraction|ретракт/i.test(text) ? 'retraction'
            : /volumetric|поток/i.test(text) ? 'max_volumetric'
              : null
    const action = kind === 'flow'
      ? 'Новый Flow Ratio = текущий × (1 + модификатор выбранного блока / 100).'
      : kind === 'temperature'
        ? 'Сохраните температуру выбранной зоны.'
        : kind === 'pressure_advance'
          ? 'Pressure Advance = номер линии / 1000.'
          : kind === 'retraction'
            ? 'Длина ретракта = 0.2 + (номер зоны − 1) × 0.1 мм.'
            : kind === 'max_volumetric'
              ? 'Объёмный поток = 5 + (номер зоны − 1) мм³/с.'
              : 'Сохраните значение выбранной зоны.'
    const stringing = /паутин|волос|струн|string|сопл/i.test(lower)
    const order = [
      '1. Просушить пластик: PETG — 60–65 °C 4–6 ч, PLA — 45–50 °C 3–4 ч.',
      '2. Temperature: выбрать зону без паутины и перегрева.',
      '3. Retraction: убрать струны и капли.',
      '4. Flow Ratio: выровнять подачу.',
      '5. Max Volumetric: определить предел потока.'
    ].join('\n')
    if (stringing) {
      return `**По фото:** ${summary}\n\n**Что это значит:** это не дефект самого теста, а струны/паутина. Причины по порядку: влажный пластик, слишком высокая температура, недостаточный ретракт.\n\n**Рекомендованный порядок:**\n${order}\n\n**Что делать сейчас:** просушить катушку, затем Temperature и Retraction. Для текущего теста смотрите не на волосы, а на стенки ступеней: где начинается недопечатка или расслоение.`
    }
    return `**По фото:** ${summary}\n\n**Что сохранить:** ${action}\n\n**Если результат неоднозначный — порядок такой:**\n${order}\n\nЕсли тест напечатан из приложения, скриншот Orca не нужен — пришлите фото напечатанного теста. После калибровки откройте «Калибровки», выберите тот же тест и нажмите кнопку с номером зоны.`
  }

  private async calibrationReply(text: string, visionSummary: string | undefined, projectId: string): Promise<string> {
    const hasValue = /^[\d.,]+$/.test(text.trim()) || /(flow|pa\b|pressure|температур|поток|значение|получилось|выбрал)\D{0,25}\d/i.test(text)
    const wantsNext = /(готово|дальше|напечатал|напечатала|сделал|сделала|закончил|закончила|\bок\b|\bok\b|next)/i.test(text)
    const skip = /(пропуст|skip|оставь текущ|оставить текущ)/i.test(text)
    const confused = /(не разбира|не понима|не понял|одинаков|не вижу|сложно|что искать|не знаю|как понять)/i.test(text)
    const stepNumber = /(?:шаг|шагу|step)\D{0,8}(\d+)/i.exec(text) ?? /(?:к|ко)\s*(\d+)\s*(?:шаг|шагу)/i.exec(text)
    if (stepNumber) {
      const target = Math.max(0, Math.min(this.calibrationSteps.length - 1, Number(stepNumber[1]) - 1))
      this.calibrationSession.index = target
      const step = this.calibrationSteps[target]
      return `Возвращаемся к шагу ${target + 1}.\n\n${step.text}\n\nКогда закончите — напишите «дальше» или пришлите скриншот.`
    }
    const back = /(назад|предыдущ|вернись|вернуться|в начало|с начала)/i.test(text)
    if (back) {
      const toStart = /(в начало|с начала)/i.test(text)
      this.calibrationSession.index = toStart ? 0 : Math.max(0, this.calibrationSession.index - 1)
      const step = this.calibrationSteps[this.calibrationSession.index]
      return `Возвращаемся к шагу ${this.calibrationSession.index + 1}.\n\n${step.text}\n\nКогда закончите — напишите «дальше» или пришлите скриншот.`
    }
    let prefix = ''
    if (hasValue && !skip) {
      const raw = Number((text.match(/-?\d+([.,]\d+)?/) ?? [''])[0].replace(',', '.'))
      if (Number.isFinite(raw)) {
        const kinds = ['temperature', 'max_volumetric', 'pressure_advance', 'flow', 'retraction'] as const
        const kind = kinds[this.calibrationSession.index]
        let value = raw
        if (kind === 'flow' && Math.abs(raw) < 0.3) {
          value = (this.projects.getActive().settings.flowRatio ?? 0.98) + raw
        }
        try {
          await this.tools.execute('apply_calibration_result', {
            kind,
            value,
            note: 'Калибровка через AI-технолога',
            device_id: this.projects.getActive().deviceId
          }, { projectId, onProgress: () => undefined })
          prefix = 'Значение сохранено. '
        } catch {
          prefix = 'Не удалось сохранить значение автоматически, сохраните его в OrcaSlicer вручную. '
        }
      }
    }
    if (skip || hasValue || wantsNext) {
      if (this.calibrationSession.index < this.calibrationSteps.length - 1) {
        this.calibrationSession.index++
        if (!prefix) prefix = skip ? 'Пропускаем шаг. ' : 'Принято. '
      } else {
        return 'Калибровка завершена. Создайте новый проект в OrcaSlicer, чтобы выйти из режима калибровки, и сохраните профиль филамента.'
      }
    }
    const step = this.calibrationSteps[this.calibrationSession.index]
    if (confused && !skip && !hasValue && !wantsNext) {
      return `${step.help}\n\nЕсли не хочешь разбираться — напиши «пропустить», и я оставлю текущее значение.`
    }
    const isStart = /калибров/i.test(text) && this.calibrationSession.index === 0
    if (!isStart && !skip && !hasValue && !wantsNext) {
      return `${step.help}\n\nЧто ввести: число из OrcaSlicer (например 18.5), фото теста или слово «пропустить».`
    }
    const vision = visionSummary ? `Что видно: ${visionSummary}\n\n` : ''
    return `${prefix}${vision}${step.text}\n\nЧто ввести: число из OrcaSlicer, фото теста или «пропустить».\n\nКогда закончите — напишите «дальше» или пришлите скриншот.`
  }

  private async summarize(conversation: ModelMessage[], signal: AbortSignal, userQuestion: string): Promise<string> {
    const summaryMessages: ModelMessage[] = [
      ...conversation,
      {
        role: 'system',
        content: [
          'Ответь на последний вопрос пользователя по-русски. Не вызывай инструменты.',
          `Вопрос пользователя: ${userQuestion}`,
          'Если вопрос не о подготовке модели — не пересказывай предыдущую работу, не пиши «итог выполнения работ» и не описывай, что уже сделано с моделью.',
          'Если пользователь сменил катушку пластика — уточни тип, производителя, марку и цвет, затем объясни необходимость калибровки flow rate, pressure advance и температуры и тестовой печати.',
          'Отвечай коротко: что видно, вероятная причина, одно следующее действие. Не больше трёх пунктов.',
          'Не предлагай менять настройки, если дефект не подтверждён. Не выдумывай значения, которых нет в профиле.',
          'Не выдумывай данные, которых нет в разговоре.'
        ].join('\n')
      },
      { role: 'user', content: 'Ответь на мой последний вопрос.' }
    ]
    const config = this.settings.get().ai
    if (config.provider === 'ollama') {
      const base = normalizeOllamaBase(config.endpoint)
      const response = await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: config.model,
          stream: false,
          messages: summaryMessages,
          options: { temperature: 0.2, num_ctx: 16384, num_predict: 1400 }
        }),
        signal
      })
      if (!response.ok) throw new Error(`Ollama summary HTTP ${response.status}`)
      const data = await response.json() as { message?: { content?: string } }
      return (data.message?.content ?? '').trim()
    }
    const response = await fetch(`${normalizeOpenAiBase(config.endpoint)}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify({ model: config.model, messages: summaryMessages, temperature: 0.2, max_tokens: 900 }),
      signal
    })
    if (!response.ok) throw new Error(`AI summary HTTP ${response.status}`)
    const data = await response.json() as { choices?: Array<{ message?: { content?: string } }> }
    return (data.choices?.[0]?.message?.content ?? '').trim()
  }

  private async callOllama(messages: ModelMessage[], signal: AbortSignal): Promise<{ message: { content: string; tool_calls?: unknown[] } }> {
    const config = this.settings.get().ai
    const base = normalizeOllamaBase(config.endpoint)
    const response = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: config.model,
        stream: false,
        messages,
        tools: this.tools.definitions(),
        options: { temperature: 0.15, num_ctx: 16384, num_predict: 3200 }
      }),
      signal
    })
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 1000)
      throw new Error(`Ollama HTTP ${response.status}: ${detail}`)
    }
    const data = await response.json() as { message?: { content?: string; tool_calls?: unknown[] } }
    if (!data.message) throw new Error('Ollama вернул ответ без сообщения.')
    return { message: { content: data.message.content ?? '', tool_calls: data.message.tool_calls } }
  }

  private async callOpenAI(messages: ModelMessage[], signal: AbortSignal): Promise<{ message: { content: string; tool_calls?: unknown[] } }> {
    const config = this.settings.get().ai
    const response = await fetch(`${normalizeOpenAiBase(config.endpoint)}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify({
        model: config.model,
        messages,
        tools: this.tools.definitions(),
        temperature: 0.15,
        max_tokens: 2200
      }),
      signal
    })
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 1000)
      throw new Error(`AI HTTP ${response.status}: ${detail}`)
    }
    const data = await response.json() as { choices?: Array<{ message?: { content?: string; tool_calls?: unknown[] } }> }
    const message = data.choices?.[0]?.message
    if (!message) throw new Error('AI вернул пустой ответ.')
    return { message: { content: message.content ?? '', tool_calls: message.tool_calls } }
  }
}

function normalizeToolCalls(raw: unknown): ChatToolCall[] {
  if (!Array.isArray(raw)) return []
  const result: ChatToolCall[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const call = item as any
    const name = call.function?.name
    if (typeof name !== 'string' || !name) continue
    result.push({
      id: typeof call.id === 'string' ? call.id : undefined,
      function: { name, arguments: call.function?.arguments ?? {} }
    })
  }
  return result
}

function normalizeArguments(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
    } catch {
      return {}
    }
  }
  return {}
}

function fallbackSummary(steps: ToolStep[]): string {
  if (steps.length === 0) return 'Запрос обработан, но результат пуст. Уточните задачу.'
  const completed = steps.filter((step) => step.status === 'done')
  if (completed.length === 0) return 'Не удалось выполнить действия. Проверьте сообщения об ошибках в шагах.'
  return `Готово. Выполнено действий: ${completed.length}. ${completed.map((step) => `${step.label}: ${step.detail ?? 'выполнено'}`).join(' ')}`
}

function factNumbers(project: ProjectState): Set<string> {
  const values = new Set<string>()
  const add = (value: number | null | undefined, digits = 3): void => {
    if (value == null || !Number.isFinite(value)) return
    for (let d = 0; d <= digits; d++) values.add(String(Number(value.toFixed(d))))
  }
  const model = project.models.find((item) => item.id === project.activeModelId) ?? project.models[0]
  const version = model?.versions.find((item) => item.id === model.activeVersionId) ?? model?.versions.at(-1)
  if (version) {
    add(version.analysis.dimensions.x); add(version.analysis.dimensions.y); add(version.analysis.dimensions.z)
    add(version.analysis.volumeMm3 / 1000); add(version.analysis.triangleCount); add(version.analysis.printabilityScore)
    add(version.analysis.overhangPercent); add(version.analysis.boundaryEdges); add(version.analysis.nonManifoldEdges)
    add(version.analysis.degenerateTriangles); add(version.analysis.shells)
  }
  add(project.settings.layerHeight); add(project.settings.infillPercent); add(project.settings.walls)
  add(project.settings.speedMmS); add(project.settings.brimWidth)
  const material = getMaterial(project.materialId)
  add(material.nozzleMin); add(material.nozzleMax); add(material.nozzleRecommended); add(material.bedTemp)
  add(material.bedTempMin); add(material.bedTempMax); add(material.maxVolumetricSpeed); add(material.densityGPerCm3)
  add(material.dryingTemperatureC); add(material.dryingHours)
  const slice = [...project.slices].filter((item) => item.modelId === model?.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
  if (slice?.stats) {
    add(slice.stats.timeSeconds)
    if (slice.stats.timeSeconds != null) {
      add(slice.stats.timeSeconds / 60, 0)
      add(slice.stats.timeSeconds / 60 < 1 ? 1 : Math.floor(slice.stats.timeSeconds / 60), 0)
      add(slice.stats.timeSeconds / 3600, 0)
      add(Math.floor((slice.stats.timeSeconds % 3600) / 60), 0)
    }
    add(slice.stats.weightGrams, 2)
    add(slice.stats.layerCount)
    add(slice.stats.volumeCm3, 2)
  }
  if (slice?.settings) {
    add(slice.settings.layerHeight); add(slice.settings.infillPercent); add(slice.settings.walls); add(slice.settings.speedMmS)
  }
  return values
}

function numbersAreGrounded(text: string, project: ProjectState): boolean {
  const allowed = factNumbers(project)
  const normalized = text.replace(/\u00A0/g, ' ')
  const matches = normalized.match(/(?<!\d)(?:\d{1,3}(?: \d{3})+|\d+(?:[.,]\d+)?)(?!\d)/g) ?? []
  for (const token of matches) {
    const clean = token.replace(/ /g, '').replace(',', '.')
    const asNumber = Number(clean)
    if (!Number.isFinite(asNumber)) continue
    if (Number.isInteger(asNumber) && asNumber >= 0 && asNumber <= 10) continue
    if (allowed.has(String(Number(clean)))) continue
    return false
  }
  return true
}

function factualSummary(project: ProjectState, visionReport?: VisionReport): string {
  const model = project.models.find((item) => item.id === project.activeModelId) ?? project.models[0]
  const version = model?.versions.find((item) => item.id === model.activeVersionId) ?? model?.versions.at(-1)
  const slice = [...project.slices].filter((item) => item.modelId === model?.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
  const lines: string[] = []
  if (visionReport) {
    lines.push(`Фото: ${visionReport.summary}`)
    if (visionReport.findings.length > 0) {
      lines.push(`Видимые дефекты: ${visionReport.findings.map((item) => `${item.title} (${item.confirmed ? 'наблюдение' : 'предположение'})`).join('; ')}.`)
    }
    if (visionReport.assumptions.length > 0) {
      lines.push(`Гипотезы: ${visionReport.assumptions.slice(0, 3).join('; ')}.`)
    }
  }
  if (model) lines.push(`Модель «${model.name}» подготовлена.`)
  const material = getMaterial(project.materialId)
  lines.push(`Материал: ${material.name} (${material.type}${material.manufacturer ? `, ${material.manufacturer}` : ''}); профиль ${material.profileName}.`)
  if (version) {
    const a = version.analysis
    lines.push(`Геометрия: ${a.dimensions.x.toFixed(1)}×${a.dimensions.y.toFixed(1)}×${a.dimensions.z.toFixed(1)} мм, объём ${(a.volumeMm3 / 1000).toFixed(2)} см³, треугольников ${a.triangleCount.toLocaleString('ru-RU')}.`)
    lines.push(a.watertight ? 'Сетка герметична, явных дефектов не найдено.' : `Сетка негерметична: граничных рёбер ${a.boundaryEdges}, неманифолдных ${a.nonManifoldEdges}.`)
  }
  if (slice?.stats) {
    const minutes = slice.stats.timeSeconds == null ? '—' : `${Math.round(slice.stats.timeSeconds / 60)} мин`
    lines.push(`G-code создан и проверен. Расчётная оценка: ${minutes}, ${slice.stats.weightGrams?.toFixed(1) ?? '—'} г, ${slice.stats.layerCount ?? '—'} слоёв.`)
  } else if (model) {
    lines.push('G-code ещё не создавался. Для продолжения нужен слайсинг.')
  }
  lines.push('AI не запускал физическую печать. Отправка задания на принтер выполняется только вручную в разделе «Принтеры» после отдельного подтверждения.')
  return lines.join('\n')
}

function normalizeOllamaBase(endpoint: string): string {
  let base = (endpoint || 'http://127.0.0.1:11434').trim().replace(/\/+$/, '')
  if (base.endsWith('/v1')) base = base.slice(0, -3)
  return base
}

function normalizeOpenAiBase(endpoint: string): string {
  let base = (endpoint || 'https://api.openai.com/v1').trim().replace(/\/+$/, '')
  if (!/\/v1$/i.test(base)) base += '/v1'
  return base
}
