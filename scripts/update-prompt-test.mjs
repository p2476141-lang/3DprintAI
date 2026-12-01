import { _electron as electron } from 'playwright'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = join(tmpdir(), `3dprintai-update-prompt-${Date.now()}`)
const env = {
  ...process.env,
  ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
  DSH_3DPRINT_TEST_HIDDEN: '1',
  DSH_3DPRINT_NO_DISCOVERY: '1',
  DSH_3DPRINT_NO_SINGLE_INSTANCE: '1',
  DSH_3DPRINT_NO_UPDATES: undefined,
  DSH_3DPRINT_TEST_FAKE_UPDATE: '1.7.8',
  DSH_3DPRINT_USER_DATA: profile
}
delete env.ELECTRON_RUN_AS_NODE
delete env.DSH_3DPRINT_NO_UPDATES

const app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], cwd: process.cwd(), env })
try {
  const page = await app.firstWindow()
  await page.waitForSelector('.update-modal', { timeout: 120000 })
  const title = await page.locator('.update-modal h2').innerText()
  const buttons = await page.locator('.update-modal-actions button').allInnerTexts()
  if (!title.includes('1.7.8')) throw new Error(`unexpected title: ${title}`)
  if (!buttons.some((text) => text.includes('Обновить')) || !buttons.some((text) => text.includes('Позже'))) {
    throw new Error(`missing prompt actions: ${buttons.join(' | ')}`)
  }
  console.log(`title=${title}`)
  console.log(`buttons=${buttons.join(' | ')}`)
  await page.screenshot({ path: 'screenshots/update-prompt.png' })
  await page.getByRole('button', { name: 'Позже' }).click()
  await page.waitForSelector('.update-modal', { state: 'detached', timeout: 10000 })
  console.log('dismiss=ok')
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}