import { createServer } from 'node:http'

export function startMockMoonraker(options = {}) {
  const apiKey = options.apiKey ?? 'test-key'
  const state = { file: null, status: 'standby', progress: 0 }

  const json = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  const readBody = (req) => new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
  const auth = (req, res) => {
    if (req.headers['x-api-key'] !== apiKey) {
      json(res, 401, { error: { message: 'Invalid API key' } })
      return false
    }
    return true
  }
  const status = () => ({
    print_stats: {
      state: state.status === 'standby' ? 'standby' : state.status === 'printing' ? 'printing' : state.status === 'paused' ? 'paused' : state.status === 'cancelled' ? 'cancelled' : 'standby',
      filename: state.file,
      print_duration: state.status === 'printing' || state.status === 'paused' ? Math.round(state.progress * 36) : 0,
      message: ''
    },
    virtual_sdcard: { progress: state.progress / 100 },
    display_status: { progress: state.progress / 100 },
    webhooks: { state: 'ready', state_message: 'Printer is ready' },
    extruder: { temperature: 24.4, target: 0 },
    heater_bed: { temperature: 23.8, target: 0 }
  })

  const server = createServer(async (req, res) => {
    if (!auth(req, res)) return
    const url = new URL(req.url ?? '/', 'http://localhost')

    if (req.method === 'GET' && url.pathname === '/printer/info') {
      return json(res, 200, { result: { state: 'ready', hostname: 'Mock Moonraker', software_version: 'v0.9' } })
    }
    if (req.method === 'POST' && url.pathname === '/printer/objects/query') {
      await readBody(req).catch(() => null)
      if (state.status === 'printing') state.progress = Math.min(95, state.progress + 5)
      return json(res, 200, { result: { eventtime: Date.now() / 1000, status: status() } })
    }
    if (req.method === 'POST' && url.pathname === '/server/files/upload') {
      const body = await readBody(req)
      const match = body.toString('latin1').match(/filename="([^"]+)"/)
      const name = match?.[1] ?? 'upload.gcode'
      state.file = name
      return json(res, 201, { result: { item: { path: `gcodes/${name}`, name, size: body.length } } })
    }
    if (req.method === 'POST' && url.pathname === '/printer/print/start') {
      const name = url.searchParams.get('filename') ?? ''
      if (state.file !== name && state.file !== `gcodes/${name}`) return json(res, 404, { error: { message: 'File not found' } })
      state.status = 'printing'
      state.progress = 0
      return json(res, 200, { result: 'ok' })
    }
    if (req.method === 'POST' && url.pathname === '/printer/print/pause') {
      state.status = 'paused'
      return json(res, 200, { result: 'ok' })
    }
    if (req.method === 'POST' && url.pathname === '/printer/print/resume') {
      state.status = 'printing'
      return json(res, 200, { result: 'ok' })
    }
    if (req.method === 'POST' && url.pathname === '/printer/print/cancel') {
      state.status = 'cancelled'
      return json(res, 200, { result: 'ok' })
    }
    return json(res, 404, { error: { message: 'Not found' } })
  })

  return new Promise((resolve) => {
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        port,
        state,
        close: () => new Promise((done) => server.close(done))
      })
    })
  })
}