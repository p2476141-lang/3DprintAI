import { _electron as electron } from 'playwright'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = join(tmpdir(), `3dprintai-setup-${Date.now()}`)
const env = {
  ...process.env,
  ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
  DSH_3DPRINT_USER_DATA: profile,
  DSH_3DPRINT_NO_DISCOVERY: '1'
}
delete env.ELECTRON_RUN_AS_NODE
delete env.DSH_3DPRINT_TEST_HIDDEN

const app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], cwd: process.cwd(), env })
try {
  const page = await app.firstWindow()
  await page.waitForSelector('.setup-modal', { timeout: 120000 })
  await page.screenshot({ path: 'screenshots/v17-setup-wizard.png' })
  console.log(`Setup wizard OK: ${await page.locator('.setup-header h2').innerText()}; ${await page.locator('.setup-summary').innerText()}`)
  await page.locator('.setup-footer .primary-button').click()
  await page.waitForSelector('.setup-modal', { state: 'detached', timeout: 60000 })
  const bootstrap = await page.evaluate(() => window.api.getBootstrap())
  console.log(`Setup completed: showSetup=${bootstrap.showSetup}`)
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}