import { app } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { UpdateStatus } from '../shared/types'

const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000
const INITIAL_DELAY_MS = 15_000

type UpdaterOptions = {
  send: (status: UpdateStatus) => void
  hasActivePrint: () => boolean
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (/no published versions|404|not found/i.test(message)) {
    return 'На GitHub пока нет опубликованных релизов. Для тестовой версии это нормально.'
  }
  if (/net::|ENOTFOUND|ECONN|ETIMEDOUT|network|internet/i.test(message)) {
    return 'Не удалось связаться с GitHub. Проверьте интернет и попробуйте ещё раз.'
  }
  return `Не удалось проверить обновления: ${message}`
}

export class UpdaterService {
  private status: UpdateStatus = { state: 'idle' }
  private interval: NodeJS.Timeout | null = null
  private initial: NodeJS.Timeout | null = null
  private checking = false
  private availableVersion: string | null = null

  constructor(private readonly options: UpdaterOptions) {
    autoUpdater.autoDownload = true
    autoUpdater.autoInstallOnAppQuit = false
    autoUpdater.allowPrerelease = false
    autoUpdater.allowDowngrade = false

    autoUpdater.on('checking-for-update', () => this.set({ state: 'checking' }))
    autoUpdater.on('update-available', (info) => {
      this.availableVersion = info.version
      this.set({ state: 'available', version: info.version })
    })
    autoUpdater.on('update-not-available', () => {
      this.set({ state: 'not-available', version: app.getVersion() })
    })
    autoUpdater.on('download-progress', (progress) => {
      this.set({
        state: 'downloading',
        version: this.availableVersion ?? undefined,
        percent: Math.max(0, Math.min(100, Math.round(progress.percent)))
      })
    })
    autoUpdater.on('update-downloaded', (info) => {
      this.availableVersion = info.version
      this.set({ state: 'downloaded', version: info.version })
    })
    autoUpdater.on('error', (error) => {
      this.set({ state: 'error', message: errorMessage(error) })
    })
  }

  start(): void {
    if (!app.isPackaged) {
      this.set({ state: 'disabled', message: 'Проверка обновлений доступна в установленной версии.' })
      return
    }
    if (process.env.PORTABLE_EXECUTABLE_DIR) {
      this.set({ state: 'portable' })
      return
    }
    if (process.env.DSH_3DPRINT_NO_UPDATES === '1') return

    this.initial = setTimeout(() => { void this.check() }, INITIAL_DELAY_MS)
    this.interval = setInterval(() => { void this.check() }, CHECK_INTERVAL_MS)
  }

  getStatus(): UpdateStatus {
    return this.status
  }

  async check(): Promise<UpdateStatus> {
    if (!app.isPackaged) {
      this.set({ state: 'disabled', message: 'Проверка обновлений доступна в установленной версии.' })
      return this.status
    }
    if (process.env.PORTABLE_EXECUTABLE_DIR) {
      this.set({ state: 'portable' })
      return this.status
    }
    if (this.status.state === 'downloaded') return this.status
    if (this.checking) return this.status

    this.checking = true
    this.set({ state: 'checking' })
    try {
      const result = await autoUpdater.checkForUpdates()
      if (!result) {
        this.set({ state: 'not-available', version: app.getVersion() })
      } else if (this.status.state === 'checking') {
        // Normally an event already updated the status; this is the fallback.
        const remote = result.updateInfo?.version
        if (remote && remote !== app.getVersion()) {
          this.availableVersion = remote
          this.set({ state: 'available', version: remote })
        } else {
          this.set({ state: 'not-available', version: app.getVersion() })
        }
      }
      return this.status
    } catch (error) {
      this.set({ state: 'error', message: errorMessage(error) })
      return this.status
    } finally {
      this.checking = false
    }
  }

  async install(): Promise<{ ok: boolean; error?: string }> {
    if (this.status.state !== 'downloaded') {
      return { ok: false, error: 'Обновление ещё не скачано.' }
    }
    if (this.options.hasActivePrint()) {
      return { ok: false, error: 'Идёт печать. Установите обновление после её завершения.' }
    }

    setTimeout(() => {
      autoUpdater.quitAndInstall(false, true)
    }, 250)
    return { ok: true }
  }

  dispose(): void {
    if (this.initial) clearTimeout(this.initial)
    if (this.interval) clearInterval(this.interval)
    this.initial = null
    this.interval = null
  }

  private set(status: UpdateStatus): void {
    this.status = status
    this.options.send(status)
  }
}