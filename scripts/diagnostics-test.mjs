import { _electron as electron } from 'playwright'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = join(tmpdir(), `3dprintai-diagnostics-${Date.now()}`)
const outputDir = await mkdtemp(join(tmpdir(), '3dprintai-diagnostics-out-'))
const zipPath = join(outputDir, 'diagnostics.zip')
const extractDir = join(outputDir, 'extracted')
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
  await page.evaluate(() => window.api.addManualDevice({
    name: 'Secret Printer',
    profileId: 'bambu-a1',
    host: '192.168.77.88',
    serial: 'SERIAL12345',
    accessCode: 'ACCESSCODE999'
  }))
  await app.evaluate(({ dialog }, target) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: target })
  }, zipPath)
  const result = await page.evaluate(() => window.api.saveDiagnostics())
  if (!result.ok || !result.data) throw new Error(`saveDiagnostics failed: ${JSON.stringify(result)}`)
  if (!existsSync(zipPath)) throw new Error('diagnostics zip was not created')

  execFileSync('powershell.exe', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${extractDir}' -Force`], { stdio: 'ignore' })
  const files = ['README.txt', 'system.txt', 'printers.txt', 'main.log']
  for (const file of files) {
    if (!existsSync(join(extractDir, file))) throw new Error(`missing ${file}`)
  }
  const text = (await Promise.all(files.map((file) => readFile(join(extractDir, file), 'utf8')))).join('\n')
  for (const secret of ['Secret Printer', '192.168.77.88', 'SERIAL12345', 'ACCESSCODE999']) {
    if (text.includes(secret)) throw new Error(`personal value leaked into diagnostics: ${secret}`)
  }
  const log = await readFile(join(profile, 'logs', 'main.log'), 'utf8')
  for (const secret of ['Secret Printer', '192.168.77.88', 'SERIAL12345', 'ACCESSCODE999']) {
    if (log.includes(secret)) throw new Error(`personal value leaked into log: ${secret}`)
  }
  console.log(`zip=${zipPath}`)
  console.log(`files=${files.join(',')}`)
  console.log('sensitive-values=absent')
  await page.getByText('Настройки', { exact: true }).first().click()
  await page.waitForSelector('.settings-card', { timeout: 15000 })
  await page.locator('.settings-card').filter({ hasText: 'Логи приложения' }).first().scrollIntoViewIfNeeded()
  await page.screenshot({ path: 'screenshots/diagnostics-settings.png' })
} finally {
  await app.close()
  await rm(profile, { recursive: true, force: true })
  await rm(outputDir, { recursive: true, force: true })
}