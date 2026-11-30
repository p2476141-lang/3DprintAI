import { _electron as electron } from 'playwright'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const source = 'D:\\3dprintAI\\.tmp-orca-multi\\out-embedded.3mf'
const profile = join(tmpdir(), `3dprintai-embedded-ai-${Date.now()}`)
const env = {
  ...process.env,
  ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
  DSH_3DPRINT_TEST_HIDDEN: '1',
  DSH_3DPRINT_NO_DISCOVERY: '1',
  DSH_3DPRINT_NO_SETUP: '1',
  DSH_3DPRINT_USER_DATA: profile
}
delete env.ELECTRON_RUN_AS_NODE

const app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], cwd: process.cwd(), env })
try {
  const page = await app.firstWindow()
  await page.waitForSelector('.ai-header', { timeout: 120000 })
  const imported = await page.evaluate((path) => window.api.importModelPaths([path]), source)
  if (!imported.ok) throw new Error(imported.error)
  await page.evaluate(() => window.api.updateSettings({ ai: { model: 'qwen3.5:4b' } }))
  await page.evaluate(() => {
    window.__aiEvents = []
    window.api.onAiEvent((event) => window.__aiEvents.push(event))
  })
  const run = await page.evaluate(() => window.api.sendAiMessage('Подготовь G-code для активного 3MF. В файле уже сохранён профиль принтера из OrcaSlicer. Не пересобирай профиль и не используй Bambu A1; примени настройки из 3MF через подходящий инструмент.', []))
  if (!run.ok) throw new Error(run.error)
  await page.waitForFunction(() => (window.__aiEvents || []).some((event) => event.type === 'run-complete' || event.type === 'run-error'), null, { timeout: 240000 })
  const final = await page.evaluate(() => {
    const events = window.__aiEvents || []
    return {
      final: events.find((event) => event.type === 'run-complete' || event.type === 'run-error') ?? null,
      steps: events.filter((event) => event.type === 'step').map((event) => ({ name: event.step.name, status: event.step.status, detail: event.step.detail }))
    }
  })
  const used = final.steps.some((step) => step.name === 'slice_embedded_3mf' && step.status === 'done')
  console.log(JSON.stringify({ usedEmbeddedTool: used, steps: final.steps, text: final.final?.message?.text?.slice(0, 700), error: final.final?.error }, null, 2))
  if (!used) process.exitCode = 1
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}