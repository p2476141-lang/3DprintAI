import { _electron as electron } from 'playwright'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = join(tmpdir(), `3dprintai-plate-view-${Date.now()}`)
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
  const sample = join(process.cwd(), 'resources', 'samples', '3DBenchy.stl')
  const imported = await page.evaluate((path) => window.api.importModelPaths([path, path, path]), sample)
  if (!imported.ok) throw new Error(imported.error)
  const boot = await page.evaluate(() => window.api.getBootstrap())
  for (const model of boot.project.models) {
    await page.evaluate(({ id }) => window.api.transformModel(id, { scalePercent: { x: 300, y: 300, z: 300 } }), { id: model.id })
  }
  const sliced = await page.evaluate(() => window.api.slicePlates({ printerId: 'bambu-a1', materialId: 'bambu-pla-basic-blue' }))
  if (!sliced.ok) throw new Error(sliced.error)
  await page.waitForTimeout(1500)
  const canvasCount = await page.locator('.rail-plate-card canvas').count()
  console.log('canvas', canvasCount)
  await page.locator('.rail-plate-card').screenshot({ path: join(process.cwd(), 'screenshots', 'plate-preview-1.png') })
  await page.locator('.rail-plate-tab').nth(1).click()
  await page.waitForTimeout(1500)
  await page.locator('.rail-plate-card').screenshot({ path: join(process.cwd(), 'screenshots', 'plate-preview-2.png') })
  console.log('active', (await page.locator('.rail-plate-tab.active').innerText()).replace(/\n/g, ' | '))
  console.log('label', await page.locator('.rail-plate-card .rail-model-info').innerText())
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}
