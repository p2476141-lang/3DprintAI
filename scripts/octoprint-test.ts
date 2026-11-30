import { strict as assert } from 'node:assert'
import { writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { startMockOctoPrint } from './mock-octoprint.mjs'
import { OctoPrintClient, OctoPrintError } from '../src/main/services/octoprintClient'

async function main(): Promise<void> {
  const mock = await startMockOctoPrint({ apiKey: 'test-key' })
  const path = join(tmpdir(), `3dprintai-octo-${Date.now()}.gcode`)
  await writeFile(path, 'G28\nG1 Z5 F600\n', 'utf8')
  try {
    const client = new OctoPrintClient({ baseUrl: mock.baseUrl, apiKey: 'test-key' })
    const connected = await client.connect()
    assert.equal(connected.version, 'Mock OctoPrint')
    assert.equal(connected.snapshot.state, 'idle')

    const uploaded = await client.upload(path, 'test-part.gcode')
    assert.equal(uploaded.remoteName, 'test-part.gcode')
    assert.ok(uploaded.size > 0)

    await client.start(uploaded.remoteName)
    const printing = await client.status()
    assert.equal(printing.state, 'printing')
    assert.ok((printing.progress ?? 0) > 0)
    assert.equal(printing.jobFile, 'test-part.gcode')

    await client.control('pause')
    assert.equal((await client.status()).state, 'paused')
    await client.control('resume')
    assert.equal((await client.status()).state, 'printing')
    await client.control('cancel')
    assert.equal((await client.status()).state, 'cancelled')

    const bad = new OctoPrintClient({ baseUrl: mock.baseUrl, apiKey: 'wrong' })
    await assert.rejects(() => bad.status(), (error) => error instanceof OctoPrintError && error.auth && error.code === 'auth_failed')

    console.log('OctoPrint client OK: connect, upload, start, pause, resume, cancel, auth')
  } finally {
    await rm(path, { force: true })
    await mock.close()
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})