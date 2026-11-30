import { _electron as electron } from 'playwright'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = join(tmpdir(), `3dprintai-anycubic-${Date.now()}`)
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
  const imported = await page.evaluate((path) => window.api.importModelPaths([path]), 'D:\\3dprintAI\\resources\\samples\\3DBenchy.stl')
  if (!imported.ok) throw new Error(imported.error)
  const boot = await page.evaluate(() => window.api.getBootstrap())
  const printer = boot.printers.find((item) => item.id === 'anycubic-kobra3')
  const material = boot.materials.find((item) => item.id === 'anycubic-pla')
  console.log('printer', JSON.stringify(printer))
  console.log('material', JSON.stringify(material))
  if (!printer?.profileReady) throw new Error('Anycubic profile not ready')
  if (!material) throw new Error('Anycubic material missing')
  const result = await page.evaluate(() => window.api.sliceCurrent({ printerId: 'anycubic-kobra3', materialId: 'anycubic-pla' }))
  console.log('slice', result.ok, result.error)
  if (!result.ok) throw new Error(result.error)
  console.log(JSON.stringify({
    printerId: result.data.slice.printerId,
    materialId: result.data.slice.materialId,
    status: result.data.slice.status,
    stats: result.data.slice.stats,
    validation: result.data.slice.validation?.status,
    issues: result.data.slice.validation?.issues,
    profiles: result.data.slice.profileNotes
  }, null, 2))
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}