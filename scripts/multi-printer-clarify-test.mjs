import { _electron as electron } from 'playwright'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = join(tmpdir(), `3dprintai-printerask-${Date.now()}`)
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
  const setup = await page.evaluate(async () => {
    const first = await window.api.addManualDevice({ name: 'Bambu A1', profileId: 'bambu-a1', host: '192.168.1.251', serial: 'TEST-BAMBU-1', accessCode: '' })
    const second = await window.api.addManualDevice({ name: 'Creality Ender 3 V3', profileId: 'creality-ender3-v3', host: '192.168.1.252', serial: 'TEST-CREALITY-1', accessCode: '' })
    return { first, second }
  })
  if (!setup.first.ok || !setup.second.ok) throw new Error(`add devices failed: ${setup.first.error ?? setup.second.error}`)
  const photo = await page.evaluate((source) => window.api.addPhotoPaths([source]), imagePath)
  if (!photo.ok || !photo.data?.length) throw new Error('photo add failed')
  const sent = await page.evaluate((id) => window.api.sendAiMessage('На фото дефект печати. Что это?', [id]), photo.data[0].id)
  if (!sent.ok || !sent.data) throw new Error(`send failed: ${sent.error}`)

  let question = ''
  for (let attempt = 0; attempt < 80; attempt++) {
    await page.waitForTimeout(500)
    const boot = await page.evaluate(() => window.api.getBootstrap())
    const assistant = [...boot.project.messages].reverse().find((message) => message.role === 'assistant')
    if (assistant?.text.includes('На каком принтере напечатана деталь?')) {
      question = assistant.text
      break
    }
  }
  if (!question) throw new Error('printer clarification question was not shown')
  console.log('question=true')

  await page.evaluate(() => window.api.sendAiMessage('Bambu A1', []))
  let selected = null
  for (let attempt = 0; attempt < 60; attempt++) {
    await page.waitForTimeout(500)
    const boot = await page.evaluate(() => window.api.getBootstrap())
    if (boot.project.deviceId) {
      const device = boot.devices.find((item) => item.id === boot.project.deviceId)
      if (device?.name === 'Bambu A1') { selected = device.id; break }
    }
  }
  if (!selected) throw new Error('Bambu A1 was not selected after clarification')
  console.log(`selected=${selected}`)
  await page.screenshot({ path: 'screenshots/multi-printer-clarify.png' })
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}