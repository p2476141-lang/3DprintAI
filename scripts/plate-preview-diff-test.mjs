import { _electron as electron } from 'playwright'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = join(tmpdir(), `3dprintai-plate-view2-${Date.now()}`)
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
  const scales = [100, 300, 300]
  let index = 0
  for (const model of boot.project.models) {
    const scale = scales[index++] ?? 300
    await page.evaluate(({ id, scale }) => window.api.transformModel(id, { scalePercent: { x: scale, y: scale, z: scale } }), { id: model.id, scale })
  }
  const sliced = await page.evaluate(() => window.api.slicePlates({ printerId: 'bambu-a1', materialId: 'bambu-pla-basic-blue' }))
  if (!sliced.ok) throw new Error(sliced.error)
  console.log('plates', JSON.stringify(sliced.data.project.plates.map((plate) => ({ index: plate.index, count: plate.modelIds.length }))))
  await page.waitForTimeout(1500)
  await page.locator('.rail-plate-card').screenshot({ path: join(process.cwd(), 'screenshots', 'plate-layout-a.png') })
  await page.locator('.rail-plate-tab').nth(1).click()
  await page.waitForTimeout(1800)
  await page.locator('.rail-plate-card').screenshot({ path: join(process.cwd(), 'screenshots', 'plate-layout-b.png') })
  console.log('label after switch', await page.locator('.rail-plate-card .rail-model-info').innerText())
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}
