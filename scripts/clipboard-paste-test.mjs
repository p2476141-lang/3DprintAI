import { _electron as electron } from 'playwright'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = join(tmpdir(), `3dprintai-paste-${Date.now()}`)
const imagePath = join(process.cwd(), '.test-images', 'stringing.jpg')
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
  await app.evaluate(({ clipboard, nativeImage }, source) => {
    const image = nativeImage.createFromPath(source)
    if (image.isEmpty()) throw new Error('test image is empty')
    clipboard.writeImage(image)
  }, imagePath)
  await page.locator('.composer textarea').click()
  await page.keyboard.press('Control+V')
  await page.waitForSelector('.composer-photo', { timeout: 30000 })
  const photos = await page.locator('.composer-photo').count()
  const hint = await page.locator('.composer-photo-hint').innerText()
  if (photos !== 1) throw new Error(`expected 1 pasted photo, got ${photos}`)
  console.log(`photos=${photos}`)
  console.log(`hint=${hint}`)
  await page.screenshot({ path: 'screenshots/clipboard-paste.png' })
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}