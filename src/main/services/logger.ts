import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

const MAX_LOG_BYTES = 512 * 1024
let logPath: string | null = null

/**
 * Diagnostics must never contain credentials, device names, serial numbers,
 * IP addresses or user profile paths. Redact them before they reach disk.
 */
export function redact(value: string): string {
  return String(value ?? '')
    .replace(/\b[A-Za-z]:\\Users\\[^\\\s"']+/gi, '<home>')
    .replace(/\b[A-Za-z]:\\[^\s"']+/g, '<path>')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '<ip>')
    .replace(/\b[0-9a-f]{1,4}(?::[0-9a-f]{0,4}){2,7}\b/gi, '<ip>')
    .replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, '<email>')
    .replace(/\b(?:sk|ghp|gho|ghu|ghs|ghr)-?[A-Za-z0-9_-]{8,}\b/g, '<token>')
    .replace(/\bBearer\s+[A-Za-z0-9._-]+/gi, 'Bearer <token>')
    .replace(/(accessCode|access_code|apiKey|api_key|password|secret|token|authorization)\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1=<redacted>')
    .replace(/\b[0-9A-Z]{10,24}\b/g, '<id>')
}

export function initLogger(root: string): void {
  try {
    const dir = join(root, 'logs')
    mkdirSync(dir, { recursive: true })
    logPath = join(dir, 'main.log')
    if (existsSync(logPath) && statSync(logPath).size > MAX_LOG_BYTES) {
      try {
        const previous = join(dir, 'main.previous.log')
        if (existsSync(previous)) unlinkSync(previous)
        renameSync(logPath, previous)
      } catch {
        // Keep the current file; logging is more useful than a failed rotation.
      }
    }
  } catch {
    logPath = null
  }
}

function write(level: 'INFO' | 'WARN' | 'ERROR', message: string, data?: Record<string, unknown>): void {
  if (!logPath) return
  const suffix = data ? ` ${redact(JSON.stringify(data))}` : ''
  const line = `${new Date().toISOString()} ${level} ${redact(message)}${suffix}\n`
  try {
    appendFileSync(logPath, line, 'utf8')
  } catch {
    // Diagnostics must never break the app.
  }
}

export function logInfo(message: string, data?: Record<string, unknown>): void {
  write('INFO', message, data)
}

export function logWarn(message: string, data?: Record<string, unknown>): void {
  write('WARN', message, data)
}

export function logError(message: string, data?: Record<string, unknown>): void {
  write('ERROR', message, data)
}

export function readLog(): string {
  if (!logPath || !existsSync(logPath)) return ''
  try {
    return readFileSync(logPath, 'utf8').split('\n').slice(-4000).join('\n')
  } catch {
    return ''
  }
}

export function getLogPath(): string | null {
  return logPath
}
