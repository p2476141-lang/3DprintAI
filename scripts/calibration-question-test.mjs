import { _electron as electron } from 'playwright'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = join(tmpdir(), `3dprintai-calib-${Date.now()}`)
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
  const status = await page.evaluate(() => window.api.testAiConnection())
  if (!status.ok || !status.data?.available) throw new Error('AI unavailable')
  const before = await page.evaluate(() => window.api.getBootstrap())
  const count = before.project.messages.length
  const sent = await page.evaluate(() => window.api.sendAiMessage('как сделать первую калибровку и записать все параметры', []))
  if (!sent.ok) throw new Error(sent.error)
  const deadline = Date.now() + 300000
  let reply = ''
  let steps = []
  while (Date.now() < deadline) {
    await page.waitForTimeout(2000)
    const boot = await page.evaluate(() => window.api.getBootstrap())
    const assistant = boot.project.messages.slice(count).filter((m) => m.role === 'assistant')
    if (assistant.length) {
      const last = assistant[assistant.length - 1]
      reply = last.text
      steps = last.steps ?? []
      if (reply.trim()) break
    }
  }
  console.log('steps:', steps.map((s) => `${s.label}: ${s.status}`).join(' | '))
  console.log('has lubrication:', /смаз|направляющ/i.test(reply))
  console.log('has flow:', /flow rate|поток/i.test(reply))
  console.log('has pressure advance:', /pressure advance|давлен/i.test(reply))
  console.log('has temperature:', /температур/i.test(reply))
  console.log('length:', reply.length)
  console.log('tail:', JSON.stringify(reply.slice(-120)))
  console.log('--- full ---')
  console.log(reply)
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}
