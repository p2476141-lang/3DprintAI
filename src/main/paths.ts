import { app } from 'electron'
import { join } from 'node:path'

export function resourcesRoot(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'resources')
    : join(app.getAppPath(), 'resources')
}

export function userDataRoot(): string {
  return app.getPath('userData')
}
