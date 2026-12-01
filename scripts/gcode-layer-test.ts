import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseGcode } from '../src/main/services/gcode'

const dir = mkdtempSync(join(tmpdir(), '3dprintai-gcode-'))
const file = join(dir, 'layer-test.gcode')
writeFileSync(file, [
  '; total layer number: 10',
  '; CHANGE_LAYER',
  '; Z_HEIGHT: 0.2',
  'G1 X10 Y10 Z0.2 E1',
  '; CHANGE_LAYER',
  '; Z_HEIGHT: 0.4',
  'G1 X20 Y20 Z0.4',
  '; CHANGE_LAYER',
  '; Z_HEIGHT: 0.6',
  'G1 X30 Y30 Z0.6 E1',
  'M104 S210',
  'M140 S60'
].join('\n'), 'utf8')

async function main(): Promise<void> {
  try {
    const parsed = await parseGcode(file)
    console.log({ declared: parsed.facts.layerCount, rendered: parsed.preview.layers.length })
    if (parsed.facts.layerCount !== 10) throw new Error('declared layer count was not used')
    console.log('gcode-layer-count=ok')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

void main()
