import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBambuAdapter, createPrinterAdapter, TRANSPORT_CAPABILITIES } from '../src/main/services/printerAdapters'
import { preferredTransports } from '../src/shared/printerTransports'

type Handler = (request: IncomingMessage, response: ServerResponse, body: Buffer) => void

function startServer(handler: Handler): Promise<{ url: string; close: () => Promise<void>; requests: string[] }> {
  const requests: string[] = []
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    request.on('end', () => {
      requests.push(`${request.method} ${request.url}`)
      handler(request, response, Buffer.concat(chunks))
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('no port')
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((done) => server.close(() => done())),
        requests
      })
    })
  })
}

const json = (response: ServerResponse, status: number, value: unknown): void => {
  response.writeHead(status, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify(value))
}

const dir = mkdtempSync(join(tmpdir(), '3dprintai-adapters-'))
const gcode = join(dir, 'test.gcode')
writeFileSync(gcode, '; test\nG28\n', 'utf8')

async function testOctoPrint(): Promise<void> {
  const server = await startServer((request, response, body) => {
    if (request.url === '/api/version') return json(response, 200, { server: '1.10.0', api: '0.1' })
    if (request.url === '/api/printer') return json(response, 200, { state: { text: 'Operational', flags: { operational: true } }, temperature: { tool0: { actual: 210, target: 210 }, bed: { actual: 60, target: 60 } } })
    if (request.url === '/api/job') {
      if (request.method === 'POST') { response.writeHead(204); response.end(); return }
      return json(response, 200, { job: { file: { name: 'test.gcode', display: 'test.gcode' } }, progress: { completion: 10, printTime: 60, printTimeLeft: 540 } })
    }
    if (request.url === '/api/files/local') return json(response, 201, { files: { local: { name: 'test.gcode' } } })
    if (request.url?.startsWith('/api/files/local/')) { response.writeHead(204); response.end(); return }
    response.writeHead(404); response.end()
  })
  try {
    const adapter = createPrinterAdapter('octoprint', server.url, '0123456789abcdef')
    const connected = await adapter.connect()
    if (connected.snapshot.state !== 'idle') throw new Error('OctoPrint state')
    const uploaded = await adapter.upload(gcode)
    if (uploaded.remoteName !== 'test.gcode') throw new Error('OctoPrint upload')
    await adapter.start('test.gcode')
    await adapter.control('pause')
    if (!server.requests.some((line) => line.includes('POST /api/job'))) throw new Error('OctoPrint start/control')
    console.log('octoprint-adapter=ok')
  } finally {
    await server.close()
  }
}

async function testMoonraker(): Promise<void> {
  const server = await startServer((request, response, body) => {
    if (request.url === '/printer/info') return json(response, 200, { result: { hostname: 'klipper', state: 'ready' } })
    if (request.url === '/printer/objects/query') return json(response, 200, { result: { status: { print_stats: { state: 'standby', filename: 'test.gcode' }, virtual_sdcard: { progress: 0 }, display_status: { progress: 0 }, webhooks: { state: 'ready' }, extruder: { temperature: 210, target: 210 }, heater_bed: { temperature: 60, target: 60 } } } })
    if (request.url === '/server/files/upload') return json(response, 201, { result: { item: { path: 'test.gcode' } } })
    if (request.url?.startsWith('/printer/print/')) { response.writeHead(200); response.end('{}'); return }
    response.writeHead(404); response.end()
  })
  try {
    const adapter = createPrinterAdapter('qidi', server.url, '')
    const connected = await adapter.connect()
    if (connected.snapshot.state !== 'idle') throw new Error('Moonraker state')
    const uploaded = await adapter.upload(gcode)
    if (uploaded.remoteName !== 'test.gcode') throw new Error('Moonraker upload')
    await adapter.start('test.gcode')
    await adapter.control('pause')
    await adapter.control('resume')
    await adapter.control('cancel')
    console.log('qidi-moonraker-adapter=ok')
  } finally {
    await server.close()
  }
}

async function testCrealityPrint(): Promise<void> {
  const server = await startServer((request, response) => {
    if (request.url === '/info') return json(response, 200, { model: 'K1', version: '1.0' })
    if (request.url?.startsWith('/upload/')) { response.writeHead(201); response.end(); return }
    response.writeHead(404); response.end()
  })
  try {
    const adapter = createPrinterAdapter('crealityprint', server.url, '')
    const connected = await adapter.connect()
    if (connected.snapshot.state !== 'idle') throw new Error('CrealityPrint state')
    const uploaded = await adapter.upload(gcode)
    if (uploaded.remoteName !== 'test.gcode') throw new Error('CrealityPrint upload')
    if (!adapter.capabilities.upload || !adapter.capabilities.start || adapter.capabilities.status) throw new Error('CrealityPrint capabilities')
    console.log('crealityprint-adapter=ok')
  } finally {
    await server.close()
  }
}

async function testFlashforge(): Promise<void> {
  const server = await startServer((request, response) => {
    if (request.url === '/detail') return json(response, 200, { code: 0, detail: { status: 'idle' } })
    if (request.url === '/uploadGcode') return json(response, 200, { code: 0 })
    response.writeHead(404); response.end()
  })
  try {
    const adapter = createPrinterAdapter('flashforge', server.url, 'TESTSERIAL:TESTCHECK')
    const connected = await adapter.connect()
    if (connected.snapshot.state !== 'idle') throw new Error('Flashforge state')
    const uploaded = await adapter.upload(gcode)
    if (uploaded.remoteName !== 'test.gcode') throw new Error('Flashforge upload')
    if (!adapter.capabilities.upload || !adapter.capabilities.start) throw new Error('Flashforge capabilities')
    console.log('flashforge-adapter=ok')
  } finally {
    await server.close()
  }
}

async function testElegoo(): Promise<void> {
  const server = await startServer((request, response) => {
    if (request.url?.startsWith('/system/info')) return json(response, 200, { error_code: 0, system_info: { sn: 'TESTSN' } })
    if (request.url === '/upload') return json(response, 200, { error_code: 0 })
    response.writeHead(404); response.end()
  })
  try {
    const adapter = createPrinterAdapter('elegoo', server.url, '123456')
    const connected = await adapter.connect()
    if (connected.snapshot.state !== 'idle') throw new Error('Elegoo state')
    const uploaded = await adapter.upload(gcode)
    if (uploaded.remoteName !== 'test.gcode') throw new Error('Elegoo upload')
    if (!adapter.capabilities.upload || adapter.capabilities.start) throw new Error('Elegoo capabilities')
    console.log('elegoo-adapter=ok')
  } finally {
    await server.close()
  }
}

async function testPrusaLink(): Promise<void> {
  let paused = false
  const server = await startServer((request, response, body) => {
    if (request.url === '/api/version') return json(response, 200, { version: '0.8.0', api: '1.0.0', text: 'PrusaLink 0.8.0' })
    if (request.url === '/api/v1/status') return json(response, 200, { printer: { state: paused ? 'PAUSED' : 'PRINTING', temp_nozzle: 215, target_nozzle: 215, temp_bed: 60, target_bed: 60 }, job: { id: 42, progress: 20, time_remaining: 1000, file: { name: 'test.gcode', display_name: 'test.gcode' } } })
    if (request.url === '/api/v1/storage') return json(response, 200, { storage_list: [{ path: '/local', available: true, read_only: false }] })
    if (request.url?.startsWith('/api/v1/files/local/')) {
      if (request.method === 'PUT') { response.writeHead(201); response.end(); return }
      if (request.method === 'POST') { response.writeHead(204); response.end(); return }
    }
    if (request.url?.startsWith('/api/v1/job/')) {
      if (request.url.endsWith('/pause')) paused = true
      response.writeHead(204); response.end(); return
    }
    response.writeHead(404); response.end()
  })
  try {
    const adapter = createPrinterAdapter('prusalink', server.url, '0123456789abcdef')
    const connected = await adapter.connect()
    if (connected.snapshot.state !== 'printing') throw new Error('PrusaLink state')
    const uploaded = await adapter.upload(gcode)
    if (uploaded.remoteName !== 'test.gcode') throw new Error('PrusaLink upload')
    await adapter.start('test.gcode')
    await adapter.control('pause')
    await adapter.control('resume')
    await adapter.control('cancel')
    console.log('prusalink-adapter=ok')
  } finally {
    await server.close()
  }
}

async function main(): Promise<void> {
  try {
    await testOctoPrint()
    await testMoonraker()
    await testPrusaLink()
    await testCrealityPrint()
    await testFlashforge()
    await testElegoo()
    if (!TRANSPORT_CAPABILITIES.crealityprint.connect || !TRANSPORT_CAPABILITIES.crealityprint.upload || TRANSPORT_CAPABILITIES.crealityprint.status) throw new Error('CrealityPrint capabilities')
    const bambu = createBambuAdapter({ host: '127.0.0.1', serial: 'TESTSERIAL', accessCode: '12345678' })
    if (bambu.transport !== 'bambu' || !bambu.capabilities.ams || !bambu.capabilities.start) throw new Error('Bambu adapter capabilities')
    const exportOnly = createPrinterAdapter('export', 'http://127.0.0.1', '')
    if (exportOnly.capabilities.upload || exportOnly.capabilities.start) throw new Error('Export-only capabilities')
    let unsupported = false
    try { createPrinterAdapter('anycubic', 'http://127.0.0.1:1', '').connect() } catch { unsupported = true }
    if (!unsupported) throw new Error('Anycubic unsupported adapter did not fail')
    if (preferredTransports('QIDI')[0] !== 'qidi') throw new Error('QIDI transport resolver')
    if (preferredTransports('Prusa')[0] !== 'prusalink') throw new Error('Prusa transport resolver')
    if (preferredTransports('Anycubic')[0] !== 'octoprint') throw new Error('Anycubic fallback resolver')
    if (preferredTransports('Bambu Lab')[0] !== 'bambu') throw new Error('Bambu resolver')
    console.log('adapter-capabilities=ok')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

void main()
