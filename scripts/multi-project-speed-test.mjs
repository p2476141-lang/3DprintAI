import { _electron as electron } from 'playwright'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = join(tmpdir(), `3dprintai-multi-${Date.now()}`)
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
  const benchy = await page.evaluate(() => window.api.prepareModel({}))
  if (!benchy.ok) throw new Error(`Benchy slice failed: ${benchy.error}`)
  console.log('BENCHY', JSON.stringify({ outer: benchy.data.slice.settings.outerWallSpeed, infill: benchy.data.slice.settings.infillSpeed, support: benchy.data.slice.settings.supportSpeed, strategy: benchy.data.slice.speedPlan?.strategy, seconds: benchy.data.slice.stats?.timeSeconds }))

  const imported = await page.evaluate(() => window.api.importModelPaths(['D:/3dprintAI/resources/samples/OrcaCube-v2.3mf']))
  if (!imported.ok) throw new Error(`OrcaCube import failed: ${imported.error}`)
  const cube = await page.evaluate(() => window.api.prepareModel({}))
  if (!cube.ok) throw new Error(`OrcaCube slice failed: ${cube.error}`)
  console.log('ORCACUBE', JSON.stringify({ outer: cube.data.slice.settings.outerWallSpeed, infill: cube.data.slice.settings.infillSpeed, support: cube.data.slice.settings.supportSpeed, strategy: cube.data.slice.speedPlan?.strategy, seconds: cube.data.slice.stats?.timeSeconds }))

  const pla = await page.evaluate(() => window.api.prepareModel({ materialId: 'bambu-pla-basic-blue' }))
  if (!pla.ok) throw new Error(`PLA slice failed: ${pla.error}`)
  console.log('ORCACUBE_PLA', JSON.stringify({ projectMaterial: pla.data.project.materialId, sliceMaterial: pla.data.slice.materialId, outer: pla.data.slice.settings.outerWallSpeed, infill: pla.data.slice.settings.infillSpeed, support: pla.data.slice.settings.supportSpeed, strategy: pla.data.slice.speedPlan?.strategy, seconds: pla.data.slice.stats?.timeSeconds }))

  const petg = await page.evaluate(() => window.api.prepareModel({ materialId: 'bambu-petg-hf-black' }))
  if (!petg.ok) throw new Error(`PETG slice failed: ${petg.error}`)
  console.log('ORCACUBE_PETG', JSON.stringify({ projectMaterial: petg.data.project.materialId, sliceMaterial: petg.data.slice.materialId, outer: petg.data.slice.settings.outerWallSpeed, infill: petg.data.slice.settings.infillSpeed, support: petg.data.slice.settings.supportSpeed, strategy: petg.data.slice.speedPlan?.strategy, seconds: petg.data.slice.stats?.timeSeconds }))
  await page.screenshot({ path: 'screenshots/multi-project-speed.png' })
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}