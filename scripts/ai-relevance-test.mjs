import { _electron as electron } from 'playwright'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = join(tmpdir(), `3dprintai-relevance-${Date.now()}`)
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

const questions = [
  { text: 'что такое pressure advance?', expect: /(pressure advance|давлен|pa\b|экструз)/i },
  { text: 'какой стол выбрать для PETG?', expect: /(petg|pei|текстур|стол)/i },
  { text: 'почему плохой первый слой?', expect: /(перв\w* слой|адгези|z-?offset|стол|сопл)/i }
]

const app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], cwd: process.cwd(), env })
try {
  const page = await app.firstWindow()
  await page.waitForSelector('.ai-header', { timeout: 120000 })
  const status = await page.evaluate(() => window.api.testAiConnection())
  console.log('ai', status.ok, status.data?.available, status.data?.model)
  if (!status.ok || !status.data?.available) throw new Error('AI unavailable')

  for (const question of questions) {
    const before = await page.evaluate(() => window.api.getBootstrap())
    const count = before.project.messages.length
    const sent = await page.evaluate((text) => window.api.sendAiMessage(text, []), question.text)
    if (!sent.ok) throw new Error(sent.error)
    const deadline = Date.now() + 240000
    let reply = ''
    while (Date.now() < deadline) {
      await page.waitForTimeout(2000)
      const boot = await page.evaluate(() => window.api.getBootstrap())
      const assistant = boot.project.messages.slice(count).filter((m) => m.role === 'assistant')
      if (assistant.length) {
        reply = assistant[assistant.length - 1].text
        if (reply.trim()) break
      }
    }
    const relevant = question.expect.test(reply)
    const workSummary = /Итог выполнения работ|Что реально сделано/i.test(reply)
    console.log('\n=== Q:', question.text)
    console.log('relevant:', relevant, '| work summary:', workSummary, '| length:', reply.length)
    console.log(reply.slice(0, 400).replace(/\n{2,}/g, '\n'))
  }
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}
