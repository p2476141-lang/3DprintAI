import { _electron as electron } from 'playwright'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = join(tmpdir(), `3dprintai-printer-ai-${Date.now()}`)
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
  const imported = await page.evaluate((path) => window.api.importModelPaths([path]), 'D:\\3dprintAI\\resources\\samples\\3DBenchy.stl')
  if (!imported.ok) throw new Error(imported.error)
  await page.evaluate(() => window.api.updateSettings({ ai: { model: 'qwen3.5:4b' } }))
  await page.evaluate(() => {
    window.__aiEvents = []
    window.api.onAiEvent((event) => window.__aiEvents.push(event))
  })
  const run = await page.evaluate(() => window.api.sendAiMessage('Выбери в проекте принтер prusa-mk4 и материал prusa-generic-pla. Затем нарежь модель через OrcaSlicer. Не запускай физическую печать и не подменяй профиль на Bambu A1.', []))
  if (!run.ok) throw new Error(run.error)
  await page.waitForFunction(() => (window.__aiEvents || []).some((event) => event.type === 'run-complete' || event.type === 'run-error'), null, { timeout: 300000 })
  const result = await page.evaluate(() => {
    const events = window.__aiEvents || []
    const final = events.find((event) => event.type === 'run-complete' || event.type === 'run-error') ?? null
    return {
      final,
      steps: events.filter((event) => event.type === 'step' && event.step.status === 'done').map((event) => event.step.name),
      project: null
    }
  })
  const boot = await page.evaluate(() => window.api.getBootstrap())
  const steps = result.steps
  const used = ['select_printer', 'select_material', 'slice_model'].every((name) => steps.includes(name))
  console.log(JSON.stringify({
    used,
    printer: boot.project.printerId,
    material: boot.project.materialId,
    steps,
    text: result.final?.message?.text?.slice(0, 700),
    error: result.final?.error
  }, null, 2))
  if (!used || boot.project.printerId !== 'prusa-mk4' || boot.project.materialId !== 'prusa-generic-pla') process.exitCode = 1
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}