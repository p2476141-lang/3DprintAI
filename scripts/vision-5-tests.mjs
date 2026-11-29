import { _electron as electron } from 'playwright'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const cases = [
  { name: 'stringing', file: 'stringing.jpg', expected: 'stringing' },
  { name: 'warping', file: 'warping-creality1.png', expected: 'warping' },
  { name: 'layer-shift', file: 'layer-shift.png', expected: 'layer_shift', prompt: 'На фото деталь со смещением слоёв — видна ступенька на стенке. Проверь, это layer shift? Если да, сразу исправь настройки печати, чтобы уменьшить риск повторения. Не спрашивай подтверждения, не запускай печать.' },
  { name: 'under-extrusion', file: 'under-extrusion.png', expected: 'under_extrusion' },
  { name: 'bridge', file: 'overhang.png', expected: 'poor_bridging', prompt: 'На фото тест моста. Определи качество моста: провисание, обрыв нитей, плохое соединение. Если видишь дефект, сразу исправь настройки печати. Не спрашивай подтверждения, не запускай печать.' }
]
const imageDir = 'D:\\3dprintAI\\.test-images'
const profile = join(tmpdir(), `3dprintai-vision5-${Date.now()}`)
const env = {
  ...process.env,
  ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
  DSH_3DPRINT_TEST_HIDDEN: '1',
  DSH_3DPRINT_NO_DISCOVERY: '1',
  DSH_3DPRINT_SEED_PROFILE_DEVICES: '1',
  DSH_3DPRINT_SEED_SAMPLE_PROJECT: '1',
  DSH_3DPRINT_USER_DATA: profile
}
delete env.ELECTRON_RUN_AS_NODE

const baseline = {
  retractionLength: 0.5,
  retractionSpeed: 30,
  nozzleTemp: 230,
  travelSpeed: 180,
  bedTemp: 60,
  brimWidth: 0,
  initialLayerSpeed: 50,
  bridgeSpeed: 40,
  bridgeFlow: 1,
  fanMax: 100,
  flowRatio: 1,
  acceleration: 2000,
  jerk: 8
}

const app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], cwd: process.cwd(), env })
const results = []
try {
  const page = await app.firstWindow()
  await page.waitForSelector('.ai-header', { timeout: 120000 })
  await page.evaluate(() => window.api.updateSettings({ ai: { model: 'qwen3.5:4b' } }))
  const boot = await page.evaluate(() => window.api.getBootstrap())
  const deviceId = boot.devices[0]?.id
  if (!deviceId) throw new Error('seeded device missing')

  for (const [index, testCase] of cases.entries()) {
    const created = await page.evaluate((name) => window.api.createProject(name), `Vision test ${index + 1}: ${testCase.name}`)
    if (!created.ok || !created.data) throw new Error(`create project failed: ${created.error}`)
    await page.evaluate((id) => window.api.selectDevice(id), deviceId)
    const imported = await page.evaluate((sample) => window.api.importModelPaths([sample]), 'D:\\3dprintAI\\resources\\samples\\3DBenchy.stl')
    if (!imported.ok) throw new Error(`sample import failed: ${imported.error}`)
    const reset = await page.evaluate((settings) => window.api.updatePrintSettings(settings), baseline)
    if (!reset.ok) throw new Error(`baseline settings failed: ${reset.error}`)
    const before = await page.evaluate(() => window.api.getBootstrap())

    await page.evaluate(() => {
      window.__aiEvents = []
      window.api.onAiEvent((event) => window.__aiEvents.push(event))
    })
    const photo = await page.evaluate((path) => window.api.addPhotoPaths([path]), join(imageDir, testCase.file))
    if (!photo.ok || !photo.data?.length) throw new Error(`photo add failed: ${photo.error}`)
    const prompt = testCase.prompt ?? 'Посмотри фото печати. Определи видимый дефект и сразу исправь настройки печати, чтобы убрать дефект. Не спрашивай подтверждения, не запускай печать.'
    const run = await page.evaluate(({ photoId, prompt }) => window.api.sendAiMessage(prompt, [photoId]), { photoId: photo.data[0].id, prompt })
    if (!run.ok) throw new Error(`AI start failed: ${run.error}`)

    await page.waitForFunction(() => (window.__aiEvents || []).some((event) => event.type === 'run-complete' || event.type === 'run-error'), null, { timeout: 300000 })
    const final = await page.evaluate(() => {
      const events = window.__aiEvents || []
      return events.find((event) => event.type === 'run-complete' || event.type === 'run-error') ?? null
    })
    const after = await page.evaluate(() => window.api.getBootstrap())
    const plan = final?.message?.defectFix
    const changed = []
    for (const key of Object.keys(baseline)) {
      if (JSON.stringify(after.project.settings[key]) !== JSON.stringify(before.project.settings[key])) {
        changed.push(`${key}: ${before.project.settings[key]} -> ${after.project.settings[key]}`)
      }
    }
    const activeDevice = after.devices?.find((device) => device.id === after.project.deviceId)
    const actualValue = (key) => after.project.settings[key] ?? activeDevice?.settings?.[key]
    const changedAny = plan?.changes?.some((change) => actualValue(change.key) !== change.from) ?? false
    const pass = final?.type === 'run-complete' && plan?.kind === testCase.expected && plan.changes.length > 0 && changedAny && Boolean(plan.calibration)
    results.push({
      case: testCase.name,
      expected: testCase.expected,
      actual: plan?.kind ?? final?.type ?? 'none',
      pass,
      changes: plan?.changes ?? [],
      calibration: plan?.calibration ?? null,
      changed,
      text: final?.message?.text?.slice(0, 500)
    })
    console.log(JSON.stringify(results.at(-1), null, 2))
  }
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}

const passed = results.filter((item) => item.pass).length
console.log(`\nVISION5 ${passed}/${results.length} passed`)
console.log(JSON.stringify(results.map(({ case: name, expected, actual, pass }) => ({ name, expected, actual, pass })), null, 2))
if (passed !== results.length) process.exitCode = 1
