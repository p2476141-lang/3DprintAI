import { _electron as electron } from 'playwright'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = join(tmpdir(), `3dprintai-clear-${Date.now()}`)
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
  { id: 'test-message-1', role: 'user', text: 'Первый тестовый вопрос', createdAt: new Date(Date.now() - 2000).toISOString() },
  { id: 'test-message-2', role: 'assistant', text: 'Ответ AI на первый вопрос', createdAt: new Date(Date.now() - 1000).toISOString() }
]
await writeFile(projectPath, JSON.stringify(project, null, 2), 'utf8')

app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], cwd: process.cwd(), env })
try {
  const page = await app.firstWindow()
  await page.waitForSelector('.ai-header', { timeout: 120000 })
  const before = (await page.evaluate(() => window.api.getBootstrap())).project.messages.length
  if (before !== 2) throw new Error(`expected 2 messages, got ${before}`)
  page.on('dialog', (dialog) => void dialog.accept())
  const clearButton = page.locator('.clear-chat-button')
  if (await clearButton.isDisabled()) throw new Error('clear chat button is disabled')
  await clearButton.click()
  await page.waitForTimeout(1200)
  const after = (await page.evaluate(() => window.api.getBootstrap())).project.messages.length
  if (after !== 0) throw new Error(`expected 0 messages after clear, got ${after}`)
  console.log(`before=${before}`)
  console.log(`after=${after}`)
  await page.screenshot({ path: 'screenshots/clear-chat.png' })
} finally {
  await app.close()
  await rm(profile, { recursive: true, force: true })
}