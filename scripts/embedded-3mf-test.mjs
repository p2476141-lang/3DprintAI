import { _electron as electron } from 'playwright'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const source = 'D:\\3dprintAI\\.tmp-orca-multi\\out-embedded.3mf'
const profile = join(tmpdir(), `3dprintai-embedded-${Date.now()}`)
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
  const imported = await page.evaluate((path) => window.api.importModelPaths([path]), source)
  if (!imported.ok) throw new Error(imported.error)
  const boot = await page.evaluate(() => window.api.getBootstrap())
  const version = boot.project.models[0]?.versions.find((item) => item.id === boot.project.models[0]?.activeVersionId)
  console.log('embedded settings', JSON.stringify(version?.embeddedSettings))
  console.log('materials', JSON.stringify(version?.materials))
  if (!version?.embeddedSettings) throw new Error('embedded settings not detected')

  await page.getByText('Модели и подготовка', { exact: true }).first().click()
  await page.waitForSelector('text=G-code из 3MF', { timeout: 15000 })
  await page.screenshot({ path: 'screenshots/embedded-3mf.png' })
  console.log('embedded 3MF button visible')

  const result = await page.evaluate(() => window.api.sliceEmbedded())
  console.log('slice', result.ok, result.error)
  if (!result.ok) throw new Error(result.error)
  console.log(JSON.stringify({
    printerId: result.data.slice.printerId,
    embeddedSettings: result.data.slice.embeddedSettings,
    status: result.data.slice.status,
    purgeMatrix: result.data.slice.purgeMatrix,
    stats: result.data.slice.stats,
    notes: result.data.slice.profileNotes
  }, null, 2))
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}