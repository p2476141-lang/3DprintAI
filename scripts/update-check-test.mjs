import { _electron as electron } from 'playwright'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = join(tmpdir(), `3dprintai-update-${Date.now()}`)
const env = {
  ...process.env,
  ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
  DSH_3DPRINT_TEST_HIDDEN: '1',
  DSH_3DPRINT_NO_DISCOVERY: '1',
  DSH_3DPRINT_NO_SETUP: '1',
  DSH_3DPRINT_USER_DATA: profile
}
delete env.ELECTRON_RUN_AS_NODE
delete env.DSH_3DPRINT_NO_UPDATES

const app = await electron.launch({
  executablePath: 'D:\\3dprintAI\\release\\win-unpacked\\3dprintAI.exe',
  args: [`--user-data-dir=${profile}`],
  env
})
try {
  const page = await app.firstWindow()
  await page.waitForSelector('.ai-header', { timeout: 120000 })
  const result = await page.evaluate(() => window.api.checkForUpdates())
  console.log(JSON.stringify(result, null, 2))
  if (!result.ok || result.data?.state === 'error') process.exitCode = 1
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}