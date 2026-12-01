import { _electron as electron } from 'playwright'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = join(tmpdir(), `3dprintai-scroll-${Date.now()}`)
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
project.messages = Array.from({ length: 30 }, (_, index) => ({
  id: `scroll-${index}`,
  role: index % 2 === 0 ? 'user' : 'assistant',
  text: `Сообщение ${index + 1}. ${'Текст для проверки прокрутки чата. '.repeat(3)}`,
  createdAt: new Date(Date.now() - (30 - index) * 1000).toISOString()
}))
await writeFile(projectPath, JSON.stringify(project, null, 2), 'utf8')

app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], cwd: process.cwd(), env })
try {
  const page = await app.firstWindow()
  await page.waitForSelector('.chat-scroll', { timeout: 120000 })
  await page.waitForTimeout(300)
  await page.getByText('Принтеры', { exact: true }).first().click()
  await page.waitForSelector('.printer-tile', { timeout: 15000 })
  await page.getByText('AI-технолог', { exact: true }).first().click()
  await page.waitForSelector('.chat-scroll', { timeout: 15000 })
  const position = await page.locator('.chat-scroll').evaluate((element) => ({
    top: element.scrollTop,
    max: element.scrollHeight - element.clientHeight
  }))
  console.log(JSON.stringify(position))
  if (position.max <= 0) throw new Error('chat is not scrollable in test')
  if (position.top < position.max - 5) throw new Error(`chat did not open at bottom: ${position.top}/${position.max}`)
  await page.screenshot({ path: 'screenshots/chat-scroll.png' })
} finally {
  await app.close()
  await rm(profile, { recursive: true, force: true })
}