import { _electron as electron } from 'playwright'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = join(tmpdir(), `3dprintai-adaptive-${Date.now()}`)
const env = {
  ...process.env,
  ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
  DSH_3DPRINT_TEST_HIDDEN: '1',
  DSH_3DPRINT_NO_DISCOVERY: '1',
  DSH_3DPRINT_NO_SINGLE_INSTANCE: '1',
  DSH_3DPRINT_SEED_PROFILE_DEVICES: '1',
  DSH_3DPRINT_SEED_SAMPLE_PROJECT: '1',
  DSH_3DPRINT_USER_DATA: profile
}
delete env.ELECTRON_RUN_AS_NODE

const app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], cwd: process.cwd(), env })
try {
  const page = await app.firstWindow()
  await page.waitForSelector('.ai-header', { timeout: 120000 })
  const result = await page.evaluate(() => window.api.prepareModel({}))
  if (!result.ok || !result.data) {
    const boot = await page.evaluate(() => window.api.getBootstrap())
    const failedSlice = boot.project.slices.at(-1)
    const device = boot.devices.find((item) => item.id === boot.project.deviceId) ?? boot.devices.find((item) => item.id === 'bambu-a1')
    console.log(JSON.stringify({ error: result.error, sliceSettings: failedSlice?.settings, deviceSettings: device?.settings, speedPlan: failedSlice?.speedPlan }, null, 2))
    throw new Error(`slice failed: ${result.error}`)
  }
  const slice = result.data.slice
  console.log(JSON.stringify({
    speedMode: slice.settings.speedMode,
    outerWallSpeed: slice.settings.outerWallSpeed,
    infillSpeed: slice.settings.infillSpeed,
    speedPlan: slice.speedPlan,
    seconds: slice.stats?.timeSeconds
  }, null, 2))
  if ((slice.settings.outerWallSpeed ?? 0) <= 60) throw new Error('adaptive outer wall speed was not applied')
  if (!slice.speedPlan) throw new Error('speed plan metadata is missing')
  await page.screenshot({ path: 'screenshots/adaptive-speed.png' })
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}