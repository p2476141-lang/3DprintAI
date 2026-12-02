import { _electron as electron } from 'playwright'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = join(tmpdir(), `3dprintai-gate-${Date.now()}`)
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

  const boot0 = await page.evaluate(() => window.api.getBootstrap())
  console.log('initial models', boot0.project.models.length, 'button', await page.getByRole('button', { name: /Разложить по пластинам/ }).count())

  // Small imports must not show the layout button.
  await page.evaluate((path) => window.api.importModelPaths([path, path]), sample)
  await page.waitForTimeout(600)
  console.log('small button', await page.getByRole('button', { name: /Разложить по пластинам/ }).count())
  console.log('rail count', await page.locator('.rail-count').innerText())

  // Enlarge three models so they no longer fit one plate.
  const boot = await page.evaluate(() => window.api.getBootstrap())
  const big = boot.project.models.slice(-3)
  for (const model of big) {
    await page.evaluate(({ id }) => window.api.transformModel(id, { scalePercent: { x: 300, y: 300, z: 300 } }), { id: model.id })
  }
  await page.reload()
  await page.waitForSelector('.ai-header', { timeout: 120000 })
  await page.waitForTimeout(900)
  console.log('big button', await page.getByRole('button', { name: /Разложить по пластинам/ }).count())
  console.log('button text', await page.getByRole('button', { name: /Разложить по пластинам/ }).first().innerText())
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}
