import { randomUUID } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { nativeImage } from 'electron'
import type {
  ChatAttachment,
  ProjectState,
  VisionFinding,
  VisionReport
} from '../../shared/types'
import type { ProjectService } from './projects'
import type { SettingsService } from './settings'
import { renderReferenceViews, type ReferenceView } from './referenceRender'

const PHOTO_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp'])
const MAX_PHOTO_BYTES = 30 * 1024 * 1024
const MAX_PHOTOS = 8
const MAX_VISION_DIMENSION = 1800

export class VisionError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

export class PhotoService {
  constructor(private readonly projects: ProjectService) {}

  async addPhotos(paths: string[]): Promise<ChatAttachment[]> {
    if (!Array.isArray(paths) || paths.length === 0) return []
    if (paths.length > MAX_PHOTOS) throw new VisionError('too_many_photos', `Можно прикрепить не более ${MAX_PHOTOS} фотографий за раз.`)
    const project = this.projects.getActive()
    const dir = join(this.projects.getActiveDir(), 'attachments', 'photos')
    await mkdir(dir, { recursive: true })
    const added: ChatAttachment[] = []
    for (const sourcePath of paths) {
      const info = await stat(sourcePath)
      if (!info.isFile()) throw new VisionError('photo_not_file', `Не файл: ${sourcePath}`)
      if (info.size > MAX_PHOTO_BYTES) throw new VisionError('photo_too_large', `Фото больше 30 МБ: ${basename(sourcePath)}`)
      const ext = extname(sourcePath).toLowerCase()
      if (!PHOTO_EXTENSIONS.has(ext)) throw new VisionError('photo_format', `Формат не поддерживается: ${ext}`)
      const source = nativeImage.createFromPath(sourcePath)
      if (source.isEmpty()) throw new VisionError('photo_unreadable', `Не удалось прочитать изображение: ${basename(sourcePath)}`)
      const original = source.getSize()
      const ratio = Math.min(1, MAX_VISION_DIMENSION / Math.max(original.width, original.height))
      const width = Math.max(1, Math.round(original.width * ratio))
      const height = Math.max(1, Math.round(original.height * ratio))
      const resized = ratio < 1 ? source.resize({ width, height, quality: 'best' }) : source
      const thumbRatio = Math.min(1, 520 / Math.max(width, height))
      const thumb = resized.resize({ width: Math.max(1, Math.round(width * thumbRatio)), height: Math.max(1, Math.round(height * thumbRatio)), quality: 'good' })
      const photoId = randomUUID()
      const filePath = join(dir, `${photoId}.jpg`)
      const thumbPath = join(dir, `${photoId}.thumb.jpg`)
      const photoBytes = resized.toJPEG(88)
      const thumbBytes = thumb.toJPEG(80)
      if (photoBytes.length === 0 || thumbBytes.length === 0) throw new VisionError('photo_encode_failed', `Не удалось подготовить изображение: ${basename(sourcePath)}`)
      await writeFile(filePath, photoBytes)
      await writeFile(thumbPath, thumbBytes)
      const attachment: ChatAttachment = {
        id: photoId,
        name: basename(sourcePath),
        kind: 'photo',
        mimeType: 'image/jpeg',
        sizeBytes: photoBytes.length,
        width,
        height,
        createdAt: new Date().toISOString(),
        filePath: this.projects.rel(project.id, filePath),
        thumbnailPath: this.projects.rel(project.id, thumbPath)
      }
      await this.projects.appendAttachment(project.id, attachment)
      added.push(attachment)
    }
    return added
  }

  async preview(attachmentId: string): Promise<string> {
    const project = this.projects.getActive()
    const attachment = this.projects.getAttachment(project.id, attachmentId)
    const relative = attachment.thumbnailPath || attachment.filePath
    const absolute = this.projects.resolveProjectFile(project.id, relative)
    const image = nativeImage.createFromPath(absolute)
    if (image.isEmpty()) throw new VisionError('preview_unreadable', 'Не удалось прочитать миниатюру.')
    const size = image.getSize()
    const ratio = Math.min(1, 900 / Math.max(size.width, size.height))
    const shown = ratio < 1 ? image.resize({ width: Math.round(size.width * ratio), height: Math.round(size.height * ratio), quality: 'good' }) : image
    return `data:image/jpeg;base64,${shown.toJPEG(82).toString('base64')}`
  }

  async visionImages(project: ProjectState, attachments: ChatAttachment[]): Promise<Array<{ attachment: ChatAttachment; base64: string }>> {
    return Promise.all(attachments.map(async (attachment) => {
      const path = this.projects.resolveProjectFile(project.id, attachment.filePath)
      const buffer = await readFile(path)
      return { attachment, base64: buffer.toString('base64') }
    }))
  }

  async referenceViews(project: ProjectState): Promise<ReferenceView[]> {
    const model = project.models.find((item) => item.id === project.activeModelId) ?? project.models[0]
    if (!model) return []
    const version = model.versions.find((item) => item.id === model.activeVersionId) ?? model.versions.at(-1)
    if (!version) return []
    try {
      const { buffer } = await this.projects.readGeometry(project.id, model.id, version.id)
      const positions = new Float32Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / 4)
      return renderReferenceViews(positions, 360)
    } catch {
      return []
    }
  }

  async remove(attachmentId: string): Promise<void> {
    const project = this.projects.getActive()
    const attachment = this.projects.getAttachment(project.id, attachmentId)
    await this.projects.removeAttachment(project.id, attachmentId)
    void attachment
  }
}

export interface VisionAnalysis {
  report: VisionReport
  model: string
  imagesAnalyzed: number
  referenceViewsUsed: number
}

export class VisionService {
  constructor(
    private readonly settings: SettingsService,
    private readonly projects: ProjectService,
    private readonly photos: PhotoService
  ) {}

  async status(): Promise<{ available: boolean; model: string; models: string[]; message: string }> {
    const config = this.visionConfig()
    if (config.provider !== 'ollama') {
      return {
        available: Boolean(config.apiKey), model: config.visionModel, models: [],
        message: config.apiKey ? 'Vision через OpenAI-совместимый API' : 'Не указан API-ключ Vision'
      }
    }
    try {
      const response = await fetch(`${normalizeOllamaBase(config.endpoint)}/api/tags`, { signal: AbortSignal.timeout(3500) })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const data = await response.json() as { models?: Array<{ name: string }> }
      const models = (data.models ?? []).map((m) => m.name).filter(Boolean)
      const chosen = pickVisionModel(config.visionModel, models)
      return chosen
        ? { available: true, model: chosen, models, message: `Vision: ${chosen}` }
        : { available: false, model: config.visionModel, models, message: 'Vision-модель не найдена в Ollama.' }
    } catch (error) {
      return { available: false, model: config.visionModel, models: [], message: `Vision недоступен: ${error instanceof Error ? error.message : String(error)}` }
    }
  }

  async analyze(attachments: ChatAttachment[], userQuestion: string, options: { mode?: 'part' | 'equipment' | 'calibration' | 'print_quality'; procedureContext?: string } = {}): Promise<VisionAnalysis> {
    if (attachments.length === 0) throw new VisionError('no_photos', 'Не передано ни одной фотографии.')
    const project = this.projects.getActive()
    const config = this.visionConfig()
    const visionModel = await this.resolveModel()
    const images = await this.photos.visionImages(project, attachments.slice(0, MAX_PHOTOS))
    const equipment = options.mode === 'equipment'
    const calibration = options.mode === 'calibration'
    const printQuality = options.mode === 'print_quality'
    // Only compare with the active project model when the user explicitly asks.
    // The photo may belong to another project that is currently printing.
    const compareWithModel = !equipment && !calibration && /(сравн|соответств|эталон|та же модель|это модель|сходится|похож)/i.test(userQuestion)
    const reference = compareWithModel ? await this.photos.referenceViews(project) : []
    const payloadImages: string[] = [...reference.map((view) => view.data.toString('base64')), ...images.map((image) => image.base64)]
    const prompt = calibration
      ? buildCalibrationPrompt(attachments, userQuestion)
      : printQuality
        ? buildPrintQualityPrompt(attachments, userQuestion)
        : equipment
          ? buildEquipmentPrompt(project, attachments, userQuestion, options.procedureContext)
          : buildVisionPrompt(project, attachments, reference, userQuestion, compareWithModel)
    let rawText = ''
    let usedProvider = config.provider === 'ollama' ? 'Ollama' : 'OpenAI-совместимый API'
    if (config.provider === 'ollama') {
      const response = await fetch(`${normalizeOllamaBase(config.endpoint)}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: visionModel,
          stream: false,
          format: 'json',
          messages: [
            { role: 'system', content: prompt },
            { role: 'user', content: 'Верни JSON по заданной схеме.', images: payloadImages }
          ],
          options: { temperature: 0.1, num_ctx: 16384, num_predict: 4096 }
        }),
        signal: AbortSignal.timeout(240_000)
      })
      if (!response.ok) {
        const detail = (await response.text()).slice(0, 500)
        throw new VisionError('vision_http_error', `Vision-модель вернула HTTP ${response.status}: ${detail}`)
      }
      const data = await response.json() as { message?: { content?: string } }
      rawText = data.message?.content ?? ''
    } else {
      const content: any[] = [{ type: 'text', text: prompt }]
      for (const view of reference) {
        content.push({ type: 'image_url', image_url: { url: `data:image/png;base64,${view.data.toString('base64')}` } })
      }
      for (let i = 0; i < images.length; i++) {
        content.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${images[i].base64}` } })
      }
      const response = await fetch(`${normalizeOpenAiBase(config.endpoint)}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
        body: JSON.stringify({
          model: visionModel,
          messages: [{ role: 'user', content }],
          temperature: 0.1,
          max_tokens: 4096
        }),
        signal: AbortSignal.timeout(240_000)
      })
      if (!response.ok) {
        const detail = (await response.text()).slice(0, 500)
        throw new VisionError('vision_http_error', `Vision-модель вернула HTTP ${response.status}: ${detail}`)
      }
      const data = await response.json() as { choices?: Array<{ message?: { content?: string } }> }
      rawText = data.choices?.[0]?.message?.content ?? ''
    }
    const parsed = parseVisionAnswer(rawText)
    const report: VisionReport = {
      id: randomUUID(),
      analyzedAt: new Date().toISOString(),
      provider: usedProvider,
      model: visionModel,
      subject: equipment || calibration ? 'equipment' : 'print',
      equipmentNode: parsed.equipmentNode,
      visibleCondition: parsed.visibleCondition,
      summary: parsed.summary,
      findings: parsed.findings,
      assumptions: parsed.assumptions,
      notVisible: parsed.notVisible,
      needs: parsed.needs,
      photoQuality: parsed.photoQuality,
      materialRecognition: equipment || calibration ? null : parsed.materialRecognition,
      modelComparison: {
        used: !equipment && reference.length > 0,
        summary: reference.length > 0 ? parsed.modelComparisonSummary : null,
        notes: reference.length > 0 ? parsed.modelComparisonNotes : []
      },
      recommendations: parsed.recommendations,
      limitations: equipment
        ? [
            'Vision-анализ оборудования описывает только видимые признаки на фотографиях.',
            'Внутренний дефект, износ подшипника или неисправность датчика нельзя подтвердить только по фото.',
            'Оценка не заменяет разборку, измерение и официальную сервисную процедуру.'
          ]
        : calibration
          ? [
              'Vision читает только то, что видно на скриншоте или фото.',
              'Значения настроек нужно подтверждать в OrcaSlicer, а не по картинке.',
              'Один шаг калибровки за сообщение; печать выполняет пользователь.'
            ]
          : [
              'Vision-анализ описывает только видимые признаки на фотографиях.',
              'Причины дефектов являются вероятностными гипотезами, а не измеренными фактами.',
              'Оценка не заменяет осмотр изделия и проверку G-code.'
            ],
      additionalPhotos: parsed.additionalPhotos,
      photoIds: attachments.map((item) => item.id)
    }
    return { report, model: visionModel, imagesAnalyzed: images.length, referenceViewsUsed: reference.length }
  }

  private async resolveModel(): Promise<string> {
    const config = this.visionConfig()
    if (config.provider !== 'ollama') {
      if (!config.apiKey) throw new VisionError('vision_api_key_missing', 'Не указан API-ключ для Vision.')
      return config.visionModel
    }
    const response = await fetch(`${normalizeOllamaBase(config.endpoint)}/api/tags`, { signal: AbortSignal.timeout(4000) })
    if (!response.ok) throw new VisionError('vision_unavailable', `Ollama HTTP ${response.status}`)
    const data = await response.json() as { models?: Array<{ name: string }> }
    const models = (data.models ?? []).map((m) => m.name).filter(Boolean)
    const chosen = pickVisionModel(config.visionModel, models)
    if (!chosen) {
      throw new VisionError('vision_model_missing', `Vision-модель ${config.visionModel} не найдена в Ollama. Установите qwen3-vl:4b-instruct.`)
    }
    return chosen
  }

  private visionConfig(): { provider: 'ollama' | 'openai'; endpoint: string; apiKey: string; visionModel: string } {
    const ai = this.settings.get().ai
    const provider = ai.visionProvider ?? 'ollama'
    const endpoint = ai.visionEndpoint?.trim() || (provider === 'ollama' ? 'http://127.0.0.1:11434' : ai.endpoint)
    return {
      provider,
      endpoint,
      apiKey: provider === 'openai' ? (ai.visionApiKey || ai.apiKey) : '',
      visionModel: ai.visionModel
    }
  }
}

interface ParsedVision {
  summary: string
  findings: VisionFinding[]
  assumptions: string[]
  notVisible: string[]
  needs: string[]
  photoQuality: string
  recommendations: string[]
  modelComparisonSummary: string | null
  modelComparisonNotes: string[]
  materialRecognition: VisionReport['materialRecognition']
  equipmentNode: string | null
  visibleCondition: string[]
  additionalPhotos: string[]
}

function buildCalibrationPrompt(attachments: ChatAttachment[], userQuestion: string): string {
  const imageLabels = attachments.map((_, index) => `изображение ${index + 1} — скриншот OrcaSlicer или фото теста пользователя;`).join('\n')
  return [
    'Ты помогаешь пользователю пройти калибровку в OrcaSlicer. Это не анализ дефектов изделия.',
    'Официальный порядок OrcaSlicer: Temperature → Max Volumetric Speed → Pressure Advance → Flow Ratio → Retraction.',
    'Flow Ratio в OrcaSlicer 2.5.x — не кубик: Calibration → Flow ratio → YOLO (Recommended), проект с 11 блоками; Pass 1/2 — 9 и 10 блоков.',
    'Сначала определи, что на изображении:',
    '— скриншот окна OrcaSlicer: прочитай видимые настройки (принтер, материал, flow rate, pressure advance, температура, выбранный тест) и скажи, куда нажать или что выбрать дальше;',
    '— если тест уже напечатан из приложения 3dprintAI, скриншот Orca не нужен: оценивай фото напечатанного теста и не проси экран.',
    '— фото напечатанного теста: оцени результат и обязательно назови конкретный лучший блок, зону или линию: номер/положение и почему именно он. Если тест Flow Ratio — назови модификатор блока; Temperature — температуру зоны; Pressure Advance — K; Retraction — длину; Max Volumetric — мм³/с.',
    'Если фото не позволяет уверенно выбрать — прямо скажи «не видно» и что переснять. Не давай общий ответ «выберите лучший».',
    'Не ищи дефекты печати на скриншоте интерфейса и не описывай модель проекта.',
    'Не выдавай всю инструкцию сразу: только один следующий шаг и один вопрос в конце.',
    'Если на скриншоте не видно нужного окна, честно скажи, что именно открыть.',
    'Верни строго один JSON-объект без markdown:',
    JSON.stringify({
      summary: 'что видно и какой следующий шаг',
      photo_quality: 'достаточно|частично|недостаточно',
      findings: [],
      assumptions: ['что нельзя подтвердить по изображению'],
      not_visible: ['что не видно'],
      needs: ['какой скриншот или данные нужны'],
      material_recognition: { present: false, manufacturer: null, material_type: null, product_line: null, color: null, evidence: '', confidence: 'low', uncertain_fields: [] },
      model_comparison: null,
      recommendations: ['ровно одно следующее действие'],
      limitations: ['калибровка выполняется в OrcaSlicer, приложение только подсказывает']
    }, null, 2),
    '',
    `Вопрос пользователя: ${userQuestion || 'Помоги с текущим шагом калибровки.'}`,
    'Порядок изображений:',
    imageLabels || 'изображение пользователя'
  ].join('\n')
}

function buildPrintQualityPrompt(attachments: ChatAttachment[], userQuestion: string): string {
  const imageLabels = attachments.map((_, index) => `изображение ${index + 1} — фото напечатанной детали;`).join('\n')
  return [
    'Ты оцениваешь качество готовой FDM-печати по фотографии. Это не калибровочный тест и не экран слайсера.',
    'Сначала реши: дефект виден или нет. Не выдумывай дефекты на чистой печати.',
    'Чистая печать — это ровные стенки без полос, гладкая верхняя поверхность, чистые углы и отсутствие нитей. Если стенки грубые, слои волнистые или поверхность «песочная» — это дефект поверхности, а не норма.',
    'Если деталь висит под соплом, лежит куском, развалилась или геометрия явно deformed — это сорванная печать, severity=serious.',
    'Проверяй по порядку: сорвана ли печать; сдвиги слоёв; недопечатка/разрывы; переподача/наплывы; струны; коробление; мосты/нависания; поверхность.',
    'Если деталь висит под соплом, лежит куском или развалилась — это сорванная печать, severity=serious.',
    'Для каждого дефекта: что именно видно, где, вероятность и одна причина. Не предлагай менять настройки, которых нет в профиле.',
    'Если дефектов нет — findings пустой, summary «дефектов не видно».',
    'Не проси скриншот Orca. Если фото не позволяет оценить — скажи, какой ракурс нужен.',
    'Верни строго один JSON-объект без markdown:',
    JSON.stringify({
      summary: '1–2 предложения: дефект есть или нет',
      photo_quality: 'достаточно|частично|недостаточно',
      findings: [{
        title: 'название дефекта',
        category: 'stringing|layer_shift|warping|under_extrusion|over_extrusion|surface|support|adhesion|failure|other',
        visible_evidence: 'что именно видно',
        location: 'где в кадре',
        confidence: 'low|medium|high',
        severity: 'info|warning|serious',
        probable_causes: ['одна вероятная причина'],
        recommendations: ['одно действие'],
        confirmed: true,
        photo_index: 1
      }],
      assumptions: [],
      not_visible: ['что нельзя оценить по фото'],
      needs: ['какой ракурс нужен, если недостаточно'],
      material_recognition: { present: false, manufacturer: null, material_type: null, product_line: null, color: null, evidence: '', confidence: 'low', uncertain_fields: [] },
      model_comparison: null,
      recommendations: ['ровно одно следующее действие'],
      limitations: ['по фото видна только внешняя поверхность']
    }, null, 2),
    '',
    `Вопрос пользователя: ${userQuestion || 'Оцени качество печати.'}`,
    'Изображения:',
    imageLabels || 'фото пользователя'
  ].join('\n')
}

function buildVisionPrompt(project: ProjectState, attachments: ChatAttachment[], reference: ReferenceView[], userQuestion: string, compareWithModel: boolean): string {
  const model = project.models.find((item) => item.id === project.activeModelId) ?? project.models[0]
  const version = model?.versions.find((item) => item.id === model.activeVersionId) ?? model?.versions.at(-1)
  const setting = project.settings
  const imageLabels = [
    ...reference.map((view, index) => `изображение ${index + 1} — эталонная ${view.name === 'front' ? 'фронтальная' : view.name === 'side' ? 'боковая' : 'верхняя'} проекция исходной 3D-модели;`),
    ...attachments.map((_, index) => `изображение ${reference.length + index + 1} — фотография пользователя №${index + 1};`)
  ].join('\n')
  return [
    'Ты — инженер по качеству 3D-печати и анализируешь РЕАЛЬНЫЕ фотографии пользователя.',
    'Описывай только то, что действительно видно. Не придумывай дефекты и измерения. Если признак не виден — не добавляй его.',
    'Категорически не определяй тип пластика, производителя или марку по цвету, блеску или форме изделия. Это можно делать только по читаемой этикетке, упаковке или катушке. Если маркировки нет — не называй PLA/PETG/ABS и не пиши «материал PLA»; укажи, что материал по фото не определяется.',
    'Различай подтверждённое наблюдение (confirmed: true) и предположение/возможную причину (confirmed: false). Причина всегда является гипотезой.',
    'Указывай место дефекта на кадре по возможности словами: например «верхняя часть, справа», «между башнями», «первый слой у левого края».',
    'Оценивай уверенность только по видимости: high — дефект отчётливо виден, medium — виден частично, low — возможен, но неоднозначен.',
    'Фотографии могут быть сняты под углом и с бликами; не выдавай блики, тени или фактуру материала за дефекты.',
    'Если изображение — скриншот OrcaSlicer или другого слайсера, прочитай видимые значения (flow rate, pressure advance, температура, скорость) и перечисли их в summary. Не описывай интерфейс как дефект печати и не ищи дефекты на скриншоте.',
    'Если на фотографии видны катушка, упаковка или этикетка филамента, прочитай только реально видимый текст: производителя, тип, марку, цвет. Не угадывай нечитаемые поля — перечисли их в uncertain_fields. Если катушки или этикетки нет, верни material_recognition.present=false.',
    compareWithModel
      ? 'Если переданы эталонные проекции модели, сравни с ними только форму и явные отклонения; не утверждай, что дефект вызван геометрией, без видимых оснований.'
      : 'Сравнение с моделью проекта НЕ запрошено. Не сравнивай объект с моделью, не пиши «не соответствует модели» и верни model_comparison: null.',
    compareWithModel
      ? 'Не предполагай автоматически, что объект на фотографии — это исходная модель проекта. Фотография может быть другого изделия. Сначала сравни силуэт и характерные элементы. Если на фото другой объект, напиши в model_comparison.summary: «На фото другой объект, сопоставление с моделью проекта невозможно». Никогда не пиши «форма соответствует эталонной модели», если не видишь явного совпадения характерных элементов.'
      : 'Фотография может относиться к другому проекту, который печатается сейчас. Анализируй только видимые дефекты самого объекта.',
    'Даже если объект не совпадает с моделью проекта, обязательно опиши видимые дефекты печати на самом объекте: stringing, warping, сдвиг слоёв, недоподачу, переподачу, плохие мосты, адгезию. Не отказывайся от анализа и не требуй другого фото только из-за несовпадения с моделью. Несовпадение с моделью — это отдельное наблюдение, а не причина скрывать видимые дефекты.',
    'Ты не должен давать команды на печать и не должен утверждать, что печать запущена.',
    '',
    `Вопрос пользователя: ${userQuestion || 'Проанализируй фотографии и найди видимые дефекты.'}`,
    `Проект: ${project.name}.`,
    compareWithModel
      ? (model && version
        ? `Исходная модель в проекте: ${model.name}; размеры ${version.analysis.dimensions.x}×${version.analysis.dimensions.y}×${version.analysis.dimensions.z} мм; объём ${(version.analysis.volumeMm3 / 1000).toFixed(2)} см³; герметичность: ${version.analysis.watertight ? 'да' : 'нет'}. Не считай, что фотография относится к этой модели, пока не совпадут силуэт и характерные элементы.`
        : 'Исходная STL/3MF-модель в проекте отсутствует. Не предлагай автоматическое исправление геометрии.')
      : 'Сопоставление с моделью проекта не запрошено. Не упоминай модель проекта и не сравнивай с ней объект.',
    compareWithModel
      ? `Материал проекта: ${project.materialId}; слой ${setting.layerHeight} мм; заполнение ${setting.infillPercent}%; поддержки ${setting.supports}; скорость ${setting.speedMmS} мм/с.`
      : '',
    '',
    'Порядок изображений:',
    imageLabels || 'фотографии пользователя',
    '',
    'Верни строго один JSON-объект без markdown и без текста вокруг:',
    JSON.stringify({
      summary: 'краткий вывод по-русски',
      photo_quality: 'достаточно|частично|недостаточно',
      findings: [{
        title: 'название видимого дефекта', category: 'stringing|layer_shift|warping|under_extrusion|over_extrusion|surface|support|stringing|adhesion|other',
        visible_evidence: 'что именно видно', location: 'где в кадре', confidence: 'low|medium|high', severity: 'info|warning|serious',
        probable_causes: ['вероятная причина'], recommendations: ['что проверить или изменить'], confirmed: true, photo_index: 1
      }],
      assumptions: ['предположение, которое нельзя подтвердить по фото'],
      not_visible: ['что нельзя оценить по этим фотографиям'],
      needs: ['какие данные или ракурсы нужны'],
      material_recognition: {
        present: false,
        manufacturer: null,
        material_type: null,
        product_line: null,
        color: null,
        evidence: 'какой текст или маркировка видны',
        confidence: 'low|medium|high',
        uncertain_fields: ['что не удалось прочитать']
      },
      model_comparison: compareWithModel ? { summary: 'сравнение с эталонными проекциями или null', notes: ['наблюдение'] } : null,
      recommendations: ['общие рекомендации'],
      limitations: ['ограничение анализа']
    }, null, 2)
  ].join('\n')
}

function parseVisionAnswer(raw: string): ParsedVision {
  const cleaned = (raw || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
  let payload: any
  try {
    payload = JSON.parse(cleaned)
  } catch {
    const start = cleaned.indexOf('{')
    const end = cleaned.lastIndexOf('}')
    if (start >= 0 && end > start) {
      const candidate = cleaned.slice(start, end + 1)
      try { payload = JSON.parse(candidate) } catch {
        try { payload = JSON.parse(candidate.replace(/,\s*([}\]])/g, '$1')) } catch { payload = null }
      }
    }
  }
  if (!payload || typeof payload !== 'object') {
    throw new VisionError('vision_json_invalid', 'Vision-модель вернула ответ, который не удалось разобрать как JSON.')
  }
  const textArray = (value: unknown): string[] => Array.isArray(value)
    ? value.map((item) => typeof item === 'string' ? item.trim() : '').filter(Boolean).slice(0, 20)
    : []
  const findings: VisionFinding[] = []
  for (const item of Array.isArray(payload.findings) ? payload.findings : []) {
    if (!item || typeof item !== 'object') continue
    const title = String(item.title || '').trim()
    const evidence = String(item.visible_evidence || item.evidence || '').trim()
    if (!title || !evidence) continue
    const confidence = ['low', 'medium', 'high'].includes(item.confidence) ? item.confidence : 'low'
    const severity = ['info', 'warning', 'serious'].includes(item.severity) ? item.severity : 'info'
    findings.push({
      id: randomUUID(),
      title: title.slice(0, 160),
      category: String(item.category || 'other').slice(0, 80),
      visibleEvidence: evidence.slice(0, 1000),
      location: item.location ? String(item.location).slice(0, 300) : null,
      confidence,
      severity,
      probableCauses: textArray(item.probable_causes),
      recommendations: textArray(item.recommendations),
      confirmed: item.confirmed === true && confidence !== 'low',
      photoIndex: Number.isInteger(item.photo_index) ? Number(item.photo_index) : null
    })
  }
  const materialRecognition = parseMaterialRecognition(payload.material_recognition)
  const notVisible = textArray(payload.not_visible)
  if (!materialRecognition) {
    const note = 'Тип, производитель и марка материала по этим фотографиям не определены.'
    if (!notVisible.includes(note)) notVisible.push(note)
  }
  return {
    summary: String(payload.summary || 'Видимые признаки описаны в отчёте.').slice(0, 2000),
    findings,
    assumptions: textArray(payload.assumptions),
    notVisible,
    needs: textArray(payload.needs),
    photoQuality: String(payload.photo_quality || 'не определена').slice(0, 80),
    recommendations: textArray(payload.recommendations),
    modelComparisonSummary: payload.model_comparison?.summary ? String(payload.model_comparison.summary).slice(0, 1000) : null,
    modelComparisonNotes: textArray(payload.model_comparison?.notes),
    materialRecognition,
    equipmentNode: payload.equipment_node ? String(payload.equipment_node).trim().slice(0, 200) : null,
    visibleCondition: textArray(payload.visible_condition),
    additionalPhotos: textArray(payload.additional_photos)
  }
}

function parseMaterialRecognition(raw: unknown): VisionReport['materialRecognition'] {
  if (!raw || typeof raw !== 'object') return null
  const data = raw as Record<string, unknown>
  const textOrNull = (value: unknown): string | null => {
    if (typeof value !== 'string') return null
    const trimmed = value.trim()
    return trimmed && trimmed.toLowerCase() !== 'null' ? trimmed.slice(0, 200) : null
  }
  const confidence = ['low', 'medium', 'high'].includes(String(data.confidence)) ? data.confidence as 'low' | 'medium' | 'high' : 'low'
  const present = data.present === true
  if (!present && !data.manufacturer && !data.material_type && !data.product_line) return null
  return {
    present,
    manufacturer: textOrNull(data.manufacturer),
    materialType: textOrNull(data.material_type),
    productLine: textOrNull(data.product_line),
    color: textOrNull(data.color),
    evidence: textOrNull(data.evidence),
    confidence,
    uncertainFields: Array.isArray(data.uncertain_fields)
      ? data.uncertain_fields.map((item) => String(item).trim()).filter(Boolean).slice(0, 12)
      : []
  }
}

function pickVisionModel(configured: string, models: string[]): string | null {
  if (models.includes(configured)) return configured
  for (const fallback of ['qwen3-vl:4b-instruct', 'qwen3-vl:4b']) {
    if (models.includes(fallback)) return fallback
  }
  return null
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

function buildEquipmentPrompt(project: ProjectState, attachments: ChatAttachment[], userQuestion: string, procedureContext?: string): string {
  return [
    'Ты — сервисный инженер по 3D-принтерам. Анализируешь реальные фотографии оборудования, узлов и сообщений на экране.',
    'Сначала определи, какой узел или элемент изображён: сопло, хотэнд, экструдер, ремень, натяжитель, направляющая, подшипник, вентилятор, кабель, разъём, PTFE-трубка, датчик, стол или экран с ошибкой.',
    'Описывай только видимые признаки: загрязнение, нагар, износ, повреждение, ослабление, люфт, деформацию, цвет, следы пластика. Не утверждай, что внутренний дефект подтверждён только по фотографии.',
    'Если видимость недостаточна, перечисли нужные ракурсы в additional_photos и not_visible. Если узел не определяется однозначно, не давай уверенных указаний.',
    'Не придумывай моменты затяжки, температуры, последовательность разборки и другие критические параметры. Для процедуры используй официальную документацию, которую предоставит Planner.',
    'Не утверждай, что работа выполнена, и не давай команд на печать.',
    procedureContext ? `Контекст процедуры: ${procedureContext}` : 'Контекст процедуры не передан.',
    `Вопрос пользователя: ${userQuestion || 'Определи узел и видимые проблемы.'}`,
    `Принтер проекта: ${project.printerId}; материал: ${project.materialId}. Не переноси признаки с другой модели принтера без подтверждения.`,
    'Верни строго один JSON без markdown:',
    JSON.stringify({
      summary: 'краткий вывод по-русски',
      equipment_node: 'название видимого узла или null',
      photo_quality: 'достаточно|частично|недостаточно',
      visible_condition: ['видимый признак'],
      findings: [{
        title: 'видимый признак/проблема',
        category: 'nozzle|hotend|extruder|belt|rail|fan|cable|ptfe|sensor|bed|screen|other',
        visible_evidence: 'что именно видно',
        location: 'где в кадре',
        confidence: 'low|medium|high',
        severity: 'info|warning|serious',
        probable_causes: ['вероятная причина, не подтверждённая'],
        recommendations: ['безопасная проверка'],
        confirmed: true,
        photo_index: 1
      }],
      assumptions: ['предположение'],
      not_visible: ['что нельзя оценить'],
      needs: ['какие данные нужны'],
      additional_photos: ['какой ракурс запросить'],
      recommendations: ['общие безопасные рекомендации'],
      limitations: ['ограничение анализа']
    }, null, 2)
  ].join('\n')
}
