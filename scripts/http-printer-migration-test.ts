import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OctoPrintManager } from '../src/main/services/octoprint'
import type { SecureStore } from '../src/main/services/devices'

const dir = mkdtempSync(join(tmpdir(), '3dprintai-migration-'))
const secure: SecureStore = {
  available: () => true,
  encrypt: (value) => `enc:${value}`,
  decrypt: (value) => value.replace(/^enc:/, '')
}
writeFileSync(join(dir, 'http-printers.json'), JSON.stringify({
  schemaVersion: 1,
  devices: [
    { id: 'old-octo', name: 'Old Octo', baseUrl: 'http://192.168.1.50:5000', apiKeyEncrypted: 'enc:secret-key', protocol: 'octoprint', createdAt: '2025-01-01T00:00:00.000Z' },
    { id: 'old-moon', name: 'Old Moon', baseUrl: 'http://192.168.1.51:7125', apiKeyEncrypted: 'enc:', protocol: 'moonraker', createdAt: '2025-01-01T00:00:00.000Z' }
  ]
}), 'utf8')

async function main(): Promise<void> {
  try {
    const manager = new OctoPrintManager(dir, secure, () => undefined)
    const devices = await manager.list()
    console.log(devices.map((device) => ({ name: device.name, protocol: device.protocol, transport: device.transport })))
    if (devices.find((device) => device.id === 'old-octo')?.transport !== 'octoprint') throw new Error('octoprint migration failed')
    if (devices.find((device) => device.id === 'old-moon')?.transport !== 'moonraker') throw new Error('moonraker migration failed')
    console.log('http-printer-migration=ok')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

void main()
