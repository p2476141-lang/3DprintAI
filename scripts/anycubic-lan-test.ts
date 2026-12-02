import { createCipheriv } from 'node:crypto'
import { createServer } from 'node:http'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AnycubicLanClient } from '../src/main/services/anycubicLanClient'

const token = '0123456789abcdef0123456789abcdef'
const iv = 'abcdefghijklmnop'
const credentials = JSON.stringify({ username: 'mqtt-user', password: 'mqtt-pass', deviceId: 'device-1' })
const cipher = createCipheriv('aes-128-cbc', Buffer.from(token.slice(16, 32), 'utf8'), Buffer.from(iv, 'utf8'))
const encryptedInfo = Buffer.concat([cipher.update(credentials, 'utf8'), cipher.final()]).toString('base64')

const requests: string[] = []
const server = createServer((request, response) => {
  requests.push(`${request.method} ${request.url}`)
  if (request.url === '/info') {
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({
      ctrlType: 'lan',
      token,
      modelId: '20025',
      ctrlInfoUrl: 'http://127.0.0.1:18910/ctrl',
      fileUploadurl: 'http://127.0.0.1:18910/upload'
    }))
    return
  }
  if (request.url?.startsWith('/ctrl')) {
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ code: 200, data: { token: iv, info: encryptedInfo } }))
    return
  }
  if (request.url === '/upload') {
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ code: 200, data: { gcode: 'test.gcode' } }))
    return
  }
  response.writeHead(404)
  response.end()
})

class FakeMqtt extends EventEmitter {
  constructor() {
    super()
    setTimeout(() => this.emit('connect'), 100)
  }
  subscribe(_topic: string, _options: unknown, callback: (error?: Error | null) => void): void {
    callback(null)
  }
  publish(_topic: string, payload: string): void {
    const message = JSON.parse(payload)
    let reply: any = null
    if (message.type === 'info') {
      reply = {
        type: 'info',
        action: 'report',
        data: {
          state: 'free',
          temp: { curr_nozzle_temp: 210, target_nozzle_temp: 210, curr_hotbed_temp: 60, target_hotbed_temp: 60 },
          project: { filename: 'test.gcode', progress: 12, remain_time: 30 }
        }
      }
    } else if (message.type === 'print') {
      reply = { type: 'print', action: message.action, data: {}, code: 200 }
    }
    if (reply) queueMicrotask(() => this.emit('message', 'anycubic/test', Buffer.from(JSON.stringify(reply))))
  }
  end(): void {
    this.emit('close')
  }
}

async function main(): Promise<void> {
  await new Promise<void>((resolve) => server.listen(18910, '127.0.0.1', resolve))
  const dir = mkdtempSync(join(tmpdir(), '3dprintai-anycubic-'))
  const gcode = join(dir, 'test.gcode')
  writeFileSync(gcode, '; test\nG28\n', 'utf8')
  try {
    const fake = new FakeMqtt()
    const client = new AnycubicLanClient('127.0.0.1', { mqttFactory: () => fake as any })
    const connected = await client.connect()
    console.log('connected', connected.snapshot)
    if (connected.snapshot.state !== 'idle') throw new Error('Anycubic state')
    const status = await client.status()
    if (status.nozzleTemp !== 210 || status.progress !== 12) throw new Error('Anycubic status')
    const uploaded = await client.upload(gcode)
    if (uploaded.remoteName !== 'test.gcode') throw new Error('Anycubic upload')
    await client.start('test.gcode')
    await client.control('pause')
    await client.control('resume')
    await client.control('cancel')
    await client.disconnect()
    if (!requests.some((line) => line.startsWith('GET /info')) || !requests.some((line) => line.startsWith('POST /ctrl')) || !requests.some((line) => line.startsWith('POST /upload'))) {
      throw new Error(`Anycubic HTTP sequence incomplete: ${requests.join(', ')}`)
    }
    console.log('anycubic-lan=ok')
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(dir, { recursive: true, force: true })
  }
}

void main()
