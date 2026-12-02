import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type {
  KnowledgeArticle,
  KnowledgeCategory,
  KnowledgeSource,
  MaintenanceProcedure,
  MaintenanceTaskDefinition,
  ProcedureStep
} from '../../shared/types'
import { resourcesRoot } from '../paths'

interface KnowledgeCatalogFile {
  version: number
  updatedAt: string
  procedures: MaintenanceProcedure[]
  articles: KnowledgeArticle[]
  tasks: MaintenanceTaskDefinition[]
}

export interface KnowledgeSearchResult {
  id: string
  kind: 'procedure' | 'article'
  title: string
  summary: string
  source: KnowledgeSource
  category: KnowledgeCategory
}

const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif'
}

export class KnowledgeRepository {
  private catalog: KnowledgeCatalogFile | null = null
  private imageCache = new Map<string, string | null>()

  constructor(private readonly root = resourcesRoot()) {}

  private catalogPath(): string {
    return join(this.root, 'knowledge', 'catalog.json')
  }

  private printerArticlesPath(): string {
    return join(this.root, 'knowledge', 'printers.json')
  }

  async load(): Promise<KnowledgeCatalogFile> {
    if (!this.catalog) {
      const raw = await readFile(this.catalogPath(), 'utf8')
      const parsed = JSON.parse(raw) as KnowledgeCatalogFile
      if (!Array.isArray(parsed.procedures) || !Array.isArray(parsed.articles) || !Array.isArray(parsed.tasks)) {
        throw new Error('Файл технической базы знаний повреждён.')
      }
      try {
        const printerRaw = await readFile(this.printerArticlesPath(), 'utf8')
        const printerPack = JSON.parse(printerRaw) as { articles?: KnowledgeArticle[] }
        if (Array.isArray(printerPack.articles)) {
          const known = new Set(parsed.articles.map((article) => article.id))
          parsed.articles.push(...printerPack.articles.filter((article) => !known.has(article.id)))
        }
      } catch {
        // Model packs are optional; the base catalog must still load.
      }
      this.catalog = parsed
    }
    return this.catalog
  }

  async listProcedures(printerId?: string): Promise<MaintenanceProcedure[]> {
    const catalog = await this.load()
    return catalog.procedures
      .filter((procedure) => !printerId || procedure.printerModels.length === 0 || procedure.printerModels.includes(printerId))
      .sort((left, right) => left.title.localeCompare(right.title, 'ru'))
  }

  async getProcedure(procedureId: string): Promise<MaintenanceProcedure | null> {
    const catalog = await this.load()
    const procedure = catalog.procedures.find((item) => item.id === procedureId)
    if (!procedure) return null
    return {
      ...structuredClone(procedure),
      steps: await Promise.all(procedure.steps.map((step) => this.withImages(step)))
    }
  }

  private async withImages(step: ProcedureStep): Promise<ProcedureStep> {
    return {
      ...structuredClone(step),
      images: await Promise.all((step.images ?? []).map(async (image) => ({
        ...image,
        dataUrl: await this.readImageDataUrl(image.path)
      })))
    }
  }

  private async readImageDataUrl(relativePath: string): Promise<string | null> {
    if (this.imageCache.has(relativePath)) return this.imageCache.get(relativePath) ?? null
    const safe = relativePath.replace(/\\/g, '/').replace(/^\/+/, '')
    if (safe.includes('..')) return null
    const path = join(this.root, 'knowledge', 'images', safe)
    try {
      const buffer = await readFile(path)
      const mime = IMAGE_MIME[extname(path).toLowerCase()] ?? 'application/octet-stream'
      const dataUrl = `data:${mime};base64,${buffer.toString('base64')}`
      this.imageCache.set(relativePath, dataUrl)
      return dataUrl
    } catch {
      this.imageCache.set(relativePath, null)
      return null
    }
  }

  async getArticle(articleId: string): Promise<KnowledgeArticle | null> {
    const catalog = await this.load()
    const article = catalog.articles.find((item) => item.id === articleId)
    return article ? structuredClone(article) : null
  }

  async getTasks(printerId: string): Promise<MaintenanceTaskDefinition[]> {
    const catalog = await this.load()
    return catalog.tasks
      .filter((task) => task.printerModels.includes(printerId))
      .sort((left, right) => {
        if (left.priority !== right.priority) return left.priority === 'high' ? -1 : 1
        return left.title.localeCompare(right.title, 'ru')
      })
  }

  async search(query: string, printerId?: string, limit = 8): Promise<KnowledgeSearchResult[]> {
    const catalog = await this.load()
    const words = normalize(query).split(/\s+/).filter((word) => word.length > 2)
    const score = (haystack: string): number => {
      const text = normalize(haystack)
      let value = 0
      for (const word of words) {
        if (!text.includes(word)) continue
        value += 1 + (text.indexOf(word) < 80 ? 1 : 0)
      }
      return value
    }
    const applies = (models: string[]) => !printerId || models.length === 0 || models.includes(printerId)
    const results: Array<KnowledgeSearchResult & { score: number }> = []
    for (const procedure of catalog.procedures) {
      if (!applies(procedure.printerModels)) continue
      const body = procedure.steps.map((step) => `${step.title} ${step.body} ${step.check ?? ''}`).join(' ')
      const value = score(`${procedure.title} ${procedure.summary} ${body}`) + (normalize(query).includes(normalize(procedure.title)) ? 4 : 0)
      if (value > 0) results.push({ id: procedure.id, kind: 'procedure', title: procedure.title, summary: procedure.summary, source: procedure.source, category: procedure.category, score: value })
    }
    for (const article of catalog.articles) {
      if (!applies(article.printerModels)) continue
      const value = score(`${article.title} ${article.summary} ${article.tags.join(' ')} ${article.body}`)
      if (value > 0) results.push({ id: article.id, kind: 'article', title: article.title, summary: article.summary, source: article.source, category: article.category, score: value })
    }
    return results
      .sort((left, right) => {
        if ((left.source.official ? 1 : 0) !== (right.source.official ? 1 : 0)) return left.source.official ? -1 : 1
        return right.score - left.score
      })
      .slice(0, Math.max(1, Math.min(20, limit)))
      .map(({ score: _score, ...result }) => result)
  }
}

function normalize(value: string): string {
  return String(value || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]+/gi, ' ').trim()
}