import { _electron as electron } from 'playwright'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = join(tmpdir(), `3dprintai-cube-${Date.now()}`)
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
  const imported = await page.evaluate(() => window.api.createCalibrationCube(30))
  console.log('cube', imported.ok, imported.error)
  const boot = await page.evaluate(() => window.api.getBootstrap())
  const cube = boot.project.models.find((m) => m.name.includes('OrcaCube'))
  console.log('model', cube?.id, cube?.name, cube?.versions[0]?.analysis?.dimensions)
  const sliced = await page.evaluate(() => window.api.prepareModel({ printerId: 'bambu-a1', materialId: 'bambu-pla-basic-blue' }))
  console.log('slice', sliced.ok, sliced.error)
  if (sliced.ok) {
    const v = sliced.data.slice.validation
    console.log('validation', v?.status)
    console.log(JSON.stringify(v?.issues, null, 2))
    console.log('stats', sliced.data.slice.stats?.layerCount, sliced.data.slice.stats?.weightGrams)
  }
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}
