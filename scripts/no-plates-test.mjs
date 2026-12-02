import { _electron as electron } from 'playwright'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = join(tmpdir(), `3dprintai-noplate-${Date.now()}`)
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
  await page.evaluate((path) => window.api.importModelPaths([path, path]), sample)
  await page.waitForTimeout(900)
  console.log('layout button', await page.getByRole('button', { name: /Разложить по пластинам/ }).count())
  console.log('plate tabs', await page.locator('.rail-plate-tab').count())
  console.log('prepare button', await page.getByRole('button', { name: /Подготовить G-code/ }).count())
  console.log('model chips', await page.locator('.rail-model-chip').count())
  const boot = await page.evaluate(() => window.api.getBootstrap())
  console.log('project plates', boot.project.plates ?? null)
  console.log('has planPlates api', await page.evaluate(() => typeof window.api.planPlates))
  await page.screenshot({ path: join(process.cwd(), 'screenshots', 'no-plates.png') })
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}
