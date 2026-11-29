export function formatNumber(value: number | null | undefined, digits = 0): string {
  if (value == null || !Number.isFinite(value)) return '—'
  return value.toLocaleString('ru-RU', { maximumFractionDigits: digits, minimumFractionDigits: digits })
}

export function formatDimensions(dims: { x: number; y: number; z: number } | null | undefined): string {
  if (!dims) return '—'
  return `${formatNumber(dims.x, 1)}×${formatNumber(dims.y, 1)}×${formatNumber(dims.z, 1)}`
}

export function formatVolumeMm3(mm3: number | null | undefined): string {
  if (mm3 == null || !Number.isFinite(mm3)) return '—'
  return `${formatNumber(mm3 / 1000, 2)} см³`
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return '—'
  const totalMinutes = Math.max(1, Math.round(seconds / 60))
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours > 0) return `${hours} ч ${minutes} мин`
  return `${minutes} мин`
}

export function formatGrams(grams: number | null | undefined): string {
  if (grams == null || !Number.isFinite(grams)) return '—'
  return `${formatNumber(grams, grams < 10 ? 1 : 0)} г`
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  try {
    return new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso))
  } catch {
    return '—'
  }
}

export function plural(count: number, one: string, few: string, many: string): string {
  const n = Math.abs(count) % 100
  const n1 = n % 10
  if (n > 10 && n < 20) return many
  if (n1 > 1 && n1 < 5) return few
  if (n1 === 1) return one
  return many
}

export function scoreTone(score: number): 'good' | 'warn' | 'bad' {
  if (score >= 80) return 'good'
  if (score >= 50) return 'warn'
  return 'bad'
}

export function validationTone(status: string | null | undefined): 'good' | 'warn' | 'bad' | 'neutral' {
  if (status === 'valid' || status === 'completed') return 'good'
  if (status === 'warning') return 'warn'
  if (status === 'invalid' || status === 'failed') return 'bad'
  return 'neutral'
}

export function featureLabel(name: string): string {
  const labels: Record<string, string> = {
    perimeter: 'Периметры',
    infill: 'Заполнение',
    solid: 'Твёрдые слои',
    support: 'Поддержки',
    bridge: 'Мосты',
    skirt: 'Каёмка и юбка',
    other: 'Прочее'
  }
  return labels[name] ?? name
}
