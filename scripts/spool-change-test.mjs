import { _electron as electron } from 'playwright'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = join(tmpdir(), `3dprintai-spool-${Date.now()}`)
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
  console.log('ai', status.ok, status.data?.available, status.data?.model)
  if (!status.ok || !status.data?.available) {
    console.log('AI unavailable, skip')
  } else {
    const before = await page.evaluate(() => window.api.getBootstrap())
    const beforeCount = before.project.messages.length
    const sent = await page.evaluate(() => window.api.sendAiMessage('я поменял катушку пластика, что делать после этого?', []))
    console.log('sent', sent.ok, sent.error)
    const deadline = Date.now() + 300000
    let reply = ''
    while (Date.now() < deadline) {
      await page.waitForTimeout(2000)
      const boot = await page.evaluate(() => window.api.getBootstrap())
      const assistant = boot.project.messages.slice(beforeCount).filter((m) => m.role === 'assistant')
      if (assistant.length) {
        reply = assistant[assistant.length - 1].text
        if (reply.trim()) break
      }
    }
    console.log('--- reply ---')
    console.log(reply)
    console.log('--- checks ---')
    console.log('asks filament type', /(тип|pla|petg|abs|asa|tpu)/i.test(reply))
    console.log('asks brand', /(производител|марк|бренд|линейк)/i.test(reply))
    console.log('calibration', /(калибров|flow|pressure advance|поток)/i.test(reply))
    console.log('no work summary', !/Итог выполнения|Что реально сделано/i.test(reply))
  }
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}
