import type { PrintSettings } from '../../shared/types'

const AUTO_DERIVED_SPEED_KEYS = new Set<keyof PrintSettings>([
  'speedMmS', 'outerWallSpeed', 'innerWallSpeed', 'infillSpeed', 'supportSpeed',
  'supportInterfaceSpeed', 'travelSpeed', 'initialLayerSpeed', 'bridgeSpeed', 'acceleration', 'jerk', 'fanMax'
])

export function printSettingsFingerprint(settings: PrintSettings): string {
  const ordered: Record<string, unknown> = {}
  const auto = settings.speedMode !== 'manual'
  for (const key of Object.keys(settings).sort()) {
    if (key === 'speedMode') continue
    if (auto && AUTO_DERIVED_SPEED_KEYS.has(key as keyof PrintSettings)) continue
    const value = (settings as unknown as Record<string, unknown>)[key]
    if (value !== undefined) ordered[key] = value
  }
  ordered.speedMode = auto ? 'auto' : 'manual'
  return JSON.stringify(ordered)
}

export function samePrintSettings(left: PrintSettings | null | undefined, right: PrintSettings | null | undefined): boolean {
  if (!left || !right) return false
  return printSettingsFingerprint(left) === printSettingsFingerprint(right)
}
