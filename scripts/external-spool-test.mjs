import { _electron as electron } from 'playwright'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = join(tmpdir(), `3dprintai-external-${Date.now()}`)
const env = {
  ...process.env,
  ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
  DSH_3DPRINT_TEST_HIDDEN: '1',
  DSH_3DPRINT_NO_DISCOVERY: '1',
  DSH_3DPRINT_NO_SINGLE_INSTANCE: '1',
  DSH_3DPRINT_SEED_PROFILE_DEVICES: '1',
  DSH_3DPRINT_USER_DATA: profile
}
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({
  args: ['.', `--user-data-dir=${profile}`],
  cwd: process.cwd(),
  env
})
try {
  const page = await app.firstWindow()
  await page.waitForSelector('.ai-header', { timeout: 120000 })
  const updated = await page.evaluate(async () => {
    const result = await window.api.updateExternalSlots('bambu-a1', [{
      id: 'external-1', index: 4, label: 'External spool', materialId: 'bambu-pla-basic-blue',
      type: 'PLA', color: '#2F7EF7', colorName: 'синий', remainingPercent: null,
      status: 'loaded', source: 'external'
    }])
    return result.ok
  })
  if (!updated) throw new Error('updateExternalSlots failed')
  await page.getByText('Принтеры', { exact: true }).first().click()
  const bambuTile = page.locator('.printer-tile').filter({ hasText: 'Bambu Lab A1' }).first()
  await bambuTile.locator('[title="Настройки печати этого принтера"]').click()
  await page.waitForSelector('.printer-slot-row', { timeout: 15000 })
  const rows = await page.locator('.printer-slot-row').evaluateAll((items) => items.map((item) => ({
    text: item.textContent,
    colorDisabled: item.querySelector('input[type=color]')?.disabled ?? null,
    colorValue: item.querySelector('input[type=color]')?.value ?? null,
    selectDisabled: item.querySelector('select')?.disabled ?? null
  })))
  console.log(JSON.stringify(rows, null, 2))
  await page.screenshot({ path: 'screenshots/external-spool-color.png' })
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}