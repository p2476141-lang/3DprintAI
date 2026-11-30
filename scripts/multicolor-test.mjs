import { _electron as electron } from 'playwright'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const source = 'C:\\Program Files\\OrcaSlicer\\resources\\handy_models\\OrcaBadge.3mf'
const profile = join(tmpdir(), `3dprintai-multicolor-${Date.now()}`)
const env = {
  ...process.env,
  ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
  DSH_3DPRINT_TEST_HIDDEN: '1',
  DSH_3DPRINT_NO_DISCOVERY: '1',
  DSH_3DPRINT_NO_SETUP: '1',
  DSH_3DPRINT_SEED_PROFILE_DEVICES: '1',
  DSH_3DPRINT_SEED_AMS_SLOTS: '1',
  DSH_3DPRINT_USER_DATA: profile
}
delete env.ELECTRON_RUN_AS_NODE

const app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], cwd: process.cwd(), env })
try {
  const page = await app.firstWindow()
  await page.waitForSelector('.ai-header', { timeout: 120000 })
  const imported = await page.evaluate((path) => window.api.importModelPaths([path]), source)
  console.log('import', imported.ok, imported.error)
  if (!imported.ok) process.exitCode = 1
  const boot = await page.evaluate(() => window.api.getBootstrap())
  const deviceId = boot.devices.find((device) => device.id === 'bambu-a1')?.id ?? boot.devices[0]?.id
  console.log('slots', JSON.stringify(boot.devices.find((device) => device.id === deviceId)?.slots))
  if (deviceId) await page.evaluate((id) => window.api.selectDevice(id), deviceId)
  const version = boot.project.models[0]?.versions.find((item) => item.id === boot.project.models[0]?.activeVersionId)
  console.log('materials', JSON.stringify(version?.materials))

  const result = await page.evaluate(() => window.api.sliceCurrent({ printerId: 'bambu-a1', materialId: 'bambu-pla-basic' }))
  console.log('slice', result.ok, result.error)
  if (result.ok) {
    const slice = result.data.slice
    console.log(JSON.stringify({
      status: slice.status,
      error: slice.error,
      purgeMatrix: slice.purgeMatrix,
      stats: slice.stats,
      validation: slice.validation?.status,
      profileNotes: slice.profileNotes,
      job: result.data.project.jobs.at(-1)
    }, null, 2))

    try {
      await page.getByText('G-code', { exact: true }).first().click()
      await page.waitForSelector('.purge-table', { timeout: 30_000 })
      await page.screenshot({ path: 'screenshots/multicolor-purge.png', fullPage: true })
      console.log('purge table rows', await page.locator('.purge-table tbody tr').count())
    } catch (error) {
      console.log('UI check failed', error instanceof Error ? error.message : String(error))
    }
  }
  if (!result.ok) process.exitCode = 1
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}