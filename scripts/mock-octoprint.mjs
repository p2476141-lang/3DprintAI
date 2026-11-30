import { createServer } from 'node:http'

export function startMockOctoPrint(options = {}) {
  const apiKey = options.apiKey ?? 'test-key'
  const state = {
    file: null,
    selected: null,
    status: 'idle',
    progress: 0,
    uploads: 0
  }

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
      json(res, 403, { error: 'Invalid API key' })
      return false
    }
    return true
  }

  const flags = () => ({
    operational: state.status === 'idle',
    printing: state.status === 'printing',
    paused: state.status === 'paused',
    pausing: false,
    cancelling: false,
    closedOrError: state.status === 'cancelled',
    error: false
  })

  const stateText = () => state.status === 'printing' ? 'Printing' : state.status === 'paused' ? 'Paused' : state.status === 'cancelled' ? 'Cancelled' : 'Operational'

  const server = createServer(async (req, res) => {
    if (!auth(req, res)) return
    const url = new URL(req.url ?? '/', 'http://localhost')

    if (req.method === 'GET' && url.pathname === '/api/version') {
      return json(res, 200, { server: 'Mock OctoPrint', api: '0.1' })
    }

    if (req.method === 'GET' && url.pathname === '/api/printer') {
      return json(res, 200, {
        state: { text: stateText(), flags: flags() },
        temperature: { tool0: { actual: 24.3, target: 0 }, bed: { actual: 23.9, target: 0 } }
      })
    }

    if (req.method === 'GET' && url.pathname === '/api/job') {
      if (state.status === 'printing') state.progress = Math.min(95, state.progress + 5)
      return json(res, 200, {
        job: {
          file: state.file ? { name: state.file, display: state.file, origin: 'local' } : null,
          estimatedPrintTime: 3600
        },
        progress: {
          completion: state.status === 'printing' || state.status === 'paused' ? state.progress : null,
          printTime: state.status === 'printing' || state.status === 'paused' ? Math.round(state.progress * 36) : null,
          printTimeLeft: state.status === 'printing' || state.status === 'paused' ? Math.round((100 - state.progress) * 36) : null
        }
      })
    }

    if (req.method === 'POST' && url.pathname === '/api/files/local') {
      const body = await readBody(req)
      const match = body.toString('latin1').match(/filename="([^"]+)"/)
      const name = match?.[1] ?? 'upload.gcode'
      state.file = name
      state.uploads += 1
      return json(res, 201, { files: { local: { name, origin: 'local' } } })
    }

    if (req.method === 'POST' && url.pathname.startsWith('/api/files/local/')) {
      const name = decodeURIComponent(url.pathname.slice('/api/files/local/'.length))
      if (state.file !== name) return json(res, 404, { error: 'File not found' })
      state.selected = name
      return json(res, 204, {})
    }

    if (req.method === 'POST' && url.pathname === '/api/job') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}')
      if (body.command === 'start') {
        if (!state.selected) return json(res, 409, { error: 'No file selected' })
        state.status = 'printing'
        state.progress = 0
        return json(res, 204, {})
      }
      if (body.command === 'pause') {
        state.status = body.action === 'resume' ? 'printing' : 'paused'
        return json(res, 204, {})
      }
      if (body.command === 'cancel') {
        state.status = 'cancelled'
        return json(res, 204, {})
      }
      return json(res, 400, { error: 'Unknown command' })
    }

    return json(res, 404, { error: 'Not found' })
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