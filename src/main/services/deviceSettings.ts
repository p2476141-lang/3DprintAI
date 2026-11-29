import type { PrintSettings } from '../../shared/types'

export function printSettingsFingerprint(settings: PrintSettings): string {
  const ordered: Record<string, unknown> = {}
  for (const key of Object.keys(settings).sort()) {
    const value = (settings as unknown as Record<string, unknown>)[key]
    if (value !== undefined) ordered[key] = value
  }
  return JSON.stringify(ordered)
}

export function samePrintSettings(left: PrintSettings | null | undefined, right: PrintSettings | null | undefined): boolean {
  if (!left || !right) return false
  return printSettingsFingerprint(left) === printSettingsFingerprint(right)
}
