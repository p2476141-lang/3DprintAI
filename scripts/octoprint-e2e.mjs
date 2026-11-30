import { _electron as electron } from 'playwright'
import { rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startMockOctoPrint } from './mock-octoprint.mjs'
import { startMockMoonraker } from './mock-moonraker.mjs'

const mock = await startMockOctoPrint({ apiKey: 'test-key' })
const moon = await startMockMoonraker({ apiKey: 'test-key' })
const profile = join(tmpdir(), `3dprintai-octo-e2e-${Date.now()}`)
mkdirSync(profile, { recursive: true })
const gcode = join(profile, 'e2e-octoprint.gcode')
writeFileSync(gcode, 'G28\nG1 Z5 F600\n', 'utf8')
const env = {
  ...process.env,
  ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
  DSH_3DPRINT_TEST_HIDDEN: '1',
  DSH_3DPRINT_NO_DISCOVERY: '1',
  DSH_3DPRINT_NO_SETUP: '1',
  DSH_3DPRINT_USER_DATA: profile
}
delete env.ELECTRON_RUN_AS_NODE

const app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], cwd: process.cwd(), env })
try {
  const page = await app.firstWindow()
  await page.waitForSelector('.ai-header', { timeout: 120000 })
  const added = await page.evaluate(({ baseUrl }) => window.api.octoPrintAdd({ name: 'Mock OctoPrint', baseUrl, apiKey: 'test-key' }), { baseUrl: mock.baseUrl })
  console.log('add', added.ok, added.error, added.data?.id)
  if (!added.ok) throw new Error(added.error)
  const connected = await page.evaluate((id) => window.api.octoPrintConnect(id), added.data.id)
  console.log('connect', connected.ok, connected.error, connected.data?.connection, connected.data?.status)
  if (!connected.ok || connected.data.connection !== 'online' || connected.data.status !== 'idle') throw new Error('connect failed')
  const boot = await page.evaluate(() => window.api.getBootstrap())
  const listed = boot.octoprintDevices?.find((device) => device.id === added.data.id)
  console.log('bootstrap', listed?.connection, listed?.status, listed?.baseUrl)
  if (!listed) throw new Error('device not in bootstrap')

  const uploaded = await page.evaluate(({ id, path }) => window.api.octoPrintUpload(id, path), { id: added.data.id, path: gcode })
  console.log('upload', uploaded.ok, uploaded.error, uploaded.data)
  if (!uploaded.ok) throw new Error(uploaded.error)
  const started = await page.evaluate(({ id, name }) => window.api.octoPrintStart(id, name, 'ПЕЧАТЬ'), { id: added.data.id, name: uploaded.data.remoteName })
  console.log('start', started.ok, started.error)
  if (!started.ok) throw new Error(started.error)
  const afterStart = await page.evaluate(() => window.api.getBootstrap())
  console.log('status after start', afterStart.octoprintDevices?.[0]?.status, afterStart.octoprintDevices?.[0]?.progress)

  const paused = await page.evaluate((id) => window.api.octoPrintControl(id, 'pause'), added.data.id)
  console.log('pause', paused.ok, paused.data?.status)
  const resumed = await page.evaluate((id) => window.api.octoPrintControl(id, 'resume'), added.data.id)
  console.log('resume', resumed.ok, resumed.data?.status)
  const cancelled = await page.evaluate((id) => window.api.octoPrintControl(id, 'cancel'), added.data.id)
  console.log('cancel', cancelled.ok, cancelled.data?.status)

  const moonAdded = await page.evaluate(({ baseUrl }) => window.api.octoPrintAdd({ name: 'Mock Moonraker', baseUrl, apiKey: 'test-key' }), { baseUrl: moon.baseUrl })
  if (!moonAdded.ok) throw new Error(moonAdded.error)
  const moonConnected = await page.evaluate((id) => window.api.octoPrintConnect(id), moonAdded.data.id)
  console.log('moon connect', moonConnected.ok, moonConnected.error, moonConnected.data?.protocol, moonConnected.data?.status)
  if (!moonConnected.ok || moonConnected.data.protocol !== 'moonraker' || moonConnected.data.status !== 'idle') throw new Error('Moonraker auto-detect failed')
  const moonUpload = await page.evaluate(({ id, path }) => window.api.octoPrintUpload(id, path), { id: moonAdded.data.id, path: gcode })
  if (!moonUpload.ok) throw new Error(moonUpload.error)
  const moonStart = await page.evaluate(({ id, name }) => window.api.octoPrintStart(id, name, 'ПЕЧАТЬ'), { id: moonAdded.data.id, name: moonUpload.data.remoteName })
  if (!moonStart.ok) throw new Error(moonStart.error)
  const moonStatus = await page.evaluate((id) => window.api.octoPrintControl(id, 'cancel'), moonAdded.data.id)
  console.log('moon start/cancel', moonStatus.ok, moonStatus.data?.status)

  await page.getByText('Принтеры', { exact: true }).first().click()
  await page.waitForSelector('.octoprint-panel', { timeout: 15000 })
  await page.locator('.octoprint-panel').scrollIntoViewIfNeeded()
  await page.screenshot({ path: 'screenshots/octoprint-panel.png' })
  console.log('octoprint panel visible')
} finally {
  await app.close()
  await mock.close()
  await moon.close()
  rmSync(profile, { recursive: true, force: true })
}