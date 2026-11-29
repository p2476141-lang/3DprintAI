import { _electron as electron } from 'playwright'
import { existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = join(tmpdir(), `3dprintai-smoke-${Date.now()}`)
const env = { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: 'true', DSH_3DPRINT_TEST_HIDDEN: '1', DSH_3DPRINT_SEED_PROFILE_DEVICES: '1', DSH_3DPRINT_SEED_SAMPLE_PROJECT: '1', DSH_3DPRINT_USER_DATA: profile }
delete env.ELECTRON_RUN_AS_NODE

const packaged = 'release/win-unpacked/3dprintAI.exe'
const options = existsSync(packaged)
  ? { executablePath: packaged, args: [`--user-data-dir=${profile}`], env }
  : { args: ['.', `--user-data-dir=${profile}`], cwd: process.cwd(), env }

const app = await electron.launch(options)
try {
  const page = await app.firstWindow()
  await page.waitForSelector('.ai-header', { timeout: 120000 })
  await page.waitForFunction(() => document.querySelector('.readiness-chip')?.textContent?.length > 0, null, { timeout: 120000 })
  const title = await page.locator('.ai-header h1').innerText()
  const hasViewer = await page.locator('.rail-model-card canvas').count()
  const resourceCards = await page.locator('.sidebar-resource').count()
  const hasProjectRail = await page.locator('.project-rail').count()
  if (hasProjectRail === 0) throw new Error('Smoke test failed: project rail missing')
  await page.locator('.nav-item', { hasText: 'Принтеры' }).click()
  await page.waitForSelector('.printer-tile', { timeout: 60000 })
  const maintenanceButtons = await page.locator('.printer-tile-maint').count()
  if (maintenanceButtons === 0) throw new Error('Smoke test failed: per-printer maintenance missing')
  if (title !== 'AI-Технолог' || hasViewer === 0 || resourceCards !== 0) {
    throw new Error(`Smoke test failed: title=${title}, 3D canvas=${hasViewer}, resource cards=${resourceCards}`)
  }
  console.log(`Smoke OK: ${title}, 3D canvas=${hasViewer}, resource cards=${resourceCards}, project rail=${hasProjectRail}, printer tiles=${await page.locator('.printer-tile').count()}, maintenance buttons=${maintenanceButtons}`)
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}