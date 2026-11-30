import { existsSync } from 'node:fs'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { AppSettings, PublicAppSettings } from '../../shared/types'

const DEFAULTS: AppSettings = {
  schemaVersion: 2,
  ai: {
    provider: 'ollama',
    endpoint: 'http://127.0.0.1:11434',
    model: 'qwen3.5:9b',
    visionModel: 'qwen3-vl:4b-instruct',
    apiKey: '',
    visionProvider: 'ollama',
    visionEndpoint: 'http://127.0.0.1:11434',
    visionApiKey: ''
  },
  orcaPath: '',
  activeProjectId: null,
  seeded: false,
  setupCompleted: false
}

export class SettingsService {
  private readonly path: string
  private data: AppSettings = structuredClone(DEFAULTS)

  constructor(private readonly root: string) {
    this.path = join(root, 'settings.json')
  }

  async load(): Promise<AppSettings> {
    try {
      const parsed = JSON.parse(await readFile(this.path, 'utf8'))
      if (!parsed?.schemaVersion) {
        // No marker means a file from an unrelated/older build: never inherit
        // an unknown endpoint or API key.
        this.data = structuredClone(DEFAULTS)
      } else {
        // v1 -> v2 adds the local vision model and device registry defaults.
        this.data = {
          ...structuredClone(DEFAULTS),
          ...parsed,
          schemaVersion: 2,
          ai: { ...DEFAULTS.ai, ...(parsed?.ai ?? {}) }
        }
      }
    } catch {
      this.data = structuredClone(DEFAULTS)
    }
    await this.save()
    return this.data
  }

  async save(): Promise<void> {
    await mkdir(this.root, { recursive: true })
    await writeFile(this.path, JSON.stringify(this.data, null, 2), 'utf8')
  }

  get(): AppSettings {
    return this.data
  }

  async update(patch: { ai?: Partial<AppSettings['ai']>; orcaPath?: string }): Promise<AppSettings> {
    if (patch.ai) this.data.ai = { ...this.data.ai, ...patch.ai }
    if (typeof patch.orcaPath === 'string') this.data.orcaPath = patch.orcaPath
    await this.save()
    return this.data
  }

  async setActiveProject(projectId: string | null): Promise<void> {
    this.data.activeProjectId = projectId
    await this.save()
  }

  async markSeeded(): Promise<void> {
    this.data.seeded = true
    await this.save()
  }

  async markSetupCompleted(): Promise<void> {
    this.data.setupCompleted = true
    await this.save()
  }

  public(): PublicAppSettings {
    return {
      ai: {
        provider: this.data.ai.provider,
        endpoint: this.data.ai.endpoint,
        model: this.data.ai.model,
        visionModel: this.data.ai.visionModel,
        hasApiKey: Boolean(this.data.ai.apiKey),
        visionProvider: this.data.ai.visionProvider,
        visionEndpoint: this.data.ai.visionEndpoint,
        hasVisionApiKey: Boolean(this.data.ai.visionApiKey)
      },
      orcaPath: this.data.orcaPath
    }
  }
}

export function detectOrcaPath(configured: string): string | null {
  const candidates = [
    configured,
    'C:\\Program Files\\OrcaSlicer\\orca-slicer.exe',
    'C:\\Program Files\\OrcaSlicer\\OrcaSlicer.exe',
    join(process.env.LOCALAPPDATA || '', 'OrcaSlicer', 'orca-slicer.exe'),
    join(process.env.ProgramFiles || 'C:\\Program Files', 'OrcaSlicer', 'orca-slicer.exe')
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return null
}
