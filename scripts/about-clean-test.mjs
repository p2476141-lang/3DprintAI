import { _electron as electron } from 'playwright'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = join(tmpdir(), `3dprintai-about-${Date.now()}`)
const env = {
  ...process.env,
  ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
  DSH_3DPRINT_TEST_HIDDEN: '1',
  DSH_3DPRINT_NO_DISCOVERY: '1',
  DSH_3DPRINT_NO_SINGLE_INSTANCE: '1',
  DSH_3DPRINT_SEED_PROFILE_DEVICES: '1',
  DSH_3DPRINT_USER_DATA: profile
}
delete env.ELECTRON_RUN_AS_NODE

const app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], cwd: process.cwd(), env })
try {
  const page = await app.firstWindow()
  await page.waitForSelector('.ai-header', { timeout: 120000 })
  await page.getByText('О программе', { exact: true }).first().click()
  await page.waitForSelector('.about-layout', { timeout: 15000 })
  const text = await page.locator('.about-layout').innerText()
  if (text.includes('Принципы работы')) throw new Error('principles block still rendered')
  if (text.includes('Импорт и 3D-просмотр')) throw new Error('capabilities block still rendered')
  console.log(text.split('\n').filter(Boolean).slice(0, 14).join('\n'))
  await page.screenshot({ path: 'screenshots/about-clean.png' })
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}