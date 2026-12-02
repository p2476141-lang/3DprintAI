import { _electron as electron } from 'playwright'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = join(tmpdir(), `3dprintai-plates-flow-${Date.now()}`)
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
  let i = 0
  for (const model of boot.project.models) {
    const scale = scales[i++] ?? 300
    await page.evaluate(({ id, scale }) => window.api.transformModel(id, { scalePercent: { x: scale, y: scale, z: scale } }), { id: model.id, scale })
  }
  // Layout only, no slicing.
  const planned = await page.evaluate(() => window.api.planPlates({ printerId: 'bambu-a1', materialId: 'bambu-pla-basic-blue' }))
  if (!planned.ok) throw new Error(planned.error)
  console.log('planned', planned.data.project.plates.map((p) => ({ index: p.index, count: p.modelIds.length, slice: p.sliceId ?? null })))
  await page.waitForTimeout(700)
  console.log('tabs', await page.locator('.rail-plate-tab').count())
  console.log('tab0', (await page.locator('.rail-plate-tab').first().innerText()).replace(/\n/g, ' | '))
  console.log('prepare label', await page.getByRole('button', { name: /Подготовить пластину/ }).first().innerText())
  const plateId = planned.data.project.plates[0].id
  const sliced = await page.evaluate((id) => window.api.slicePlate(id), plateId)
  if (!sliced.ok) throw new Error(sliced.error)
  console.log('sliced', sliced.data.slice.plateLabel, sliced.data.slice.stats?.layerCount)
  await page.waitForTimeout(1200)
  console.log('tab0 after', (await page.locator('.rail-plate-tab').first().innerText()).replace(/\n/g, ' | '))
  console.log('print control', await page.getByRole('button', { name: /Загрузить G-code на принтер|Запустить печать/ }).count())
  await page.screenshot({ path: join(process.cwd(), 'screenshots', 'plate-flow.png') })

  // Importing a new model must drop the stale plate layout.
  const more = await page.evaluate((path) => window.api.importModelPaths([path]), sample)
  if (!more.ok) throw new Error(more.error)
  const afterImport = await page.evaluate(() => window.api.getBootstrap())
  console.log('plates after import', afterImport.project.plates ?? null)
  await page.waitForTimeout(500)
  console.log('plate tabs after import', await page.locator('.rail-plate-tab').count())
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}
