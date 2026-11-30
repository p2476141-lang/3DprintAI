import { _electron as electron } from 'playwright'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = join(tmpdir(), `3dprintai-lan-guide-${Date.now()}`)
const env = {
  ...process.env,
  ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
  DSH_3DPRINT_TEST_HIDDEN: '1',
  DSH_3DPRINT_NO_DISCOVERY: '1',
  DSH_3DPRINT_NO_SINGLE_INSTANCE: '1',
  DSH_3DPRINT_NO_SETUP: '1',
  DSH_3DPRINT_USER_DATA: profile
}
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], cwd: process.cwd(), env })
try {
  const page = await app.firstWindow()
  await page.waitForSelector('.ai-header', { timeout: 120000 })
  await page.getByText('Принтеры', { exact: true }).first().click()
  await page.getByRole('button', { name: 'Добавить вручную' }).click()
  await page.waitForSelector('.bambu-lan-guide', { timeout: 15000 })
  const text = await page.locator('.bambu-lan-guide').innerText()
  console.log(text.slice(0, 800))
  const images = await page.locator('.bambu-lan-photos img').count()
  console.log('images', images)
  if (images !== 3) process.exitCode = 1
  await page.screenshot({ path: 'screenshots/bambu-lan-guide.png' })
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}