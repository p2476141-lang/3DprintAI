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
  const boot = await page.evaluate(() => window.api.getBootstrap())
  const anycubic = boot.materials.filter((m) => /Anycubic/i.test(m.name))
  console.log('anycubic materials:', anycubic.map((m) => `${m.name} [${m.type}]`).join(', '))

  const sliced = await page.evaluate(() => window.api.prepareModel({ printerId: 'anycubic-kobra3', materialId: 'anycubic-petg' }))
  console.log('slice ok:', sliced.ok, sliced.error ?? '')
  if (sliced.ok) {
    console.log('validation:', sliced.data.slice.validation?.status)
    console.log('material used:', sliced.data.project.materialId)
    console.log('issues:', JSON.stringify(sliced.data.slice.validation?.issues ?? []))
  }
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}
