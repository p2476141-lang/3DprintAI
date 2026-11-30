import { _electron as electron } from 'playwright'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = join(tmpdir(), `3dprintai-format-${Date.now()}`)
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

let app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], cwd: process.cwd(), env })
let projectId
try {
  const page = await app.firstWindow()
  await page.waitForSelector('.ai-header', { timeout: 120000 })
  projectId = (await page.evaluate(() => window.api.getBootstrap())).project.id
} finally {
  await app.close()
}

const projectPath = join(profile, 'projects', projectId, 'project.json')
const project = JSON.parse(await readFile(projectPath, 'utf8'))
project.messages = [
  { id: 'format-user', role: 'user', text: 'Что по обслуживанию?', createdAt: new Date(Date.now() - 2000).toISOString() },
  {
    id: 'format-assistant',
    role: 'assistant',
    text: [
      '### Что видно по отчёту',
      '',
      '- **Наработка 1.03 ч** — это **оценка по журналу печати, не счётчик принтера**.',
      '- **Очистка хотэнда** и **смазка Y-направляющей** — ещё **не зафиксированы как выполненные**.',
      '- ⚠️ Важно: при подозрении на недоподачу **очистка хотэнда** — логичный первый шаг проверки. Но это **возможная, а не доказанная** причина.',
      '',
      '| Шаг | Что сделать | Зачем |',
      '| --- | --- | --- |',
      '| 1 | Осмотреть хотэнд | исключить частичный засор |',
      '| 2 | Flow Rate Pass 1 | убрать недоподачу |',
      '| 3 | Pressure Advance | подтянуть углы/края |',
      '',
      '1. **Осмотреть** хотэнд и накладку.',
      '2. **Flow Rate Pass 1** — если недоподача.',
      '3. **Pressure Advance** — подтянуть углы.'
    ].join('\n'),
    createdAt: new Date(Date.now() - 1000).toISOString()
  }
]
await writeFile(projectPath, JSON.stringify(project, null, 2), 'utf8')

app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], cwd: process.cwd(), env })
try {
  const page = await app.firstWindow()
  await page.waitForSelector('.message-rich', { timeout: 120000 })
  await page.waitForTimeout(800)
  const tableCount = await page.locator('.rich-table').count()
  if (tableCount !== 1) throw new Error(`expected one table, got ${tableCount}`)
  console.log(`tables=${tableCount}`)
  console.log(`bullets=${await page.locator('.rich-bullet').count()}`)
  await page.screenshot({ path: 'screenshots/message-format.png', fullPage: false })
} finally {
  await app.close()
  await rm(profile, { recursive: true, force: true })
}