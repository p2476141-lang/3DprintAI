import { _electron as electron } from 'playwright'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = join(tmpdir(), `3dprintai-clean-${Date.now()}`)
const env = {
  ...process.env,
  ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
  DSH_3DPRINT_TEST_HIDDEN: '1',
  DSH_3DPRINT_NO_DISCOVERY: '1',
  DSH_3DPRINT_USER_DATA: profile
}
delete env.ELECTRON_RUN_AS_NODE

const app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], cwd: process.cwd(), env })
try {
  const page = await app.firstWindow()
  await page.waitForSelector('.ai-header', { timeout: 120000 })
  const boot = await page.evaluate(() => window.api.getBootstrap())
  const projects = boot.projects.map((project) => project.name)
  const modelCount = boot.project.models.length
  console.log(`Clean profile: devices=${boot.devices.length}, projects=${projects.length} (${projects.join(', ')}), models=${modelCount}, maintenance=${boot.maintenance ? boot.maintenance.history.length : 'none'}`)
  if (boot.devices.length !== 0) throw new Error('Clean profile contains printer devices.')
  if (modelCount !== 0) throw new Error('Clean profile contains a sample model.')
  if (boot.maintenance && boot.maintenance.history.length !== 0) throw new Error('Clean profile contains maintenance history.')
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}