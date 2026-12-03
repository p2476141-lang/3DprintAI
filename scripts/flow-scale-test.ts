import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { scaleFlowGcode } from '../src/main/services/calibrationFlow'

async function main(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'flow-scale-'))
  try {
    const input = join(dir, 'in.gcode')
    const output = join(dir, 'out.gcode')
    writeFileSync(input, [
      'M83',
      '; printing object flowrate_0 id:0 copy 0',
      'G1 X10 Y10 E1 ; perimeter',
      'G1 X11 Y10 E.5 ; perimeter',
      '; stop printing object flowrate_0 id:0 copy 0',
      '; printing object flowrate_10 id:1 copy 0',
      'G1 X20 Y10 E1 ; perimeter',
      'G1 X21 Y10 E.5 ; perimeter',
      '; stop printing object flowrate_10 id:1 copy 0',
      '; printing object flowrate_m10 id:2 copy 0',
      'G1 X30 Y10 E1 ; perimeter',
      '; stop printing object flowrate_m10 id:2 copy 0'
    ].join('\n'), 'utf8')

    const result = await scaleFlowGcode(input, output)
    const text = readFileSync(output, 'utf8')

    assert.equal(result.absoluteExtrusion, false)
    assert.equal(result.blocks.length, 3)
    const zero = result.blocks.find((block) => block.modifierPercent === 0)
    const plus = result.blocks.find((block) => block.modifierPercent === 10)
    const minus = result.blocks.find((block) => block.modifierPercent === -10)
    assert.ok(zero && plus && minus)
    assert.equal(zero.moves, 2)
    assert.equal(plus.moves, 2)
    assert.equal(minus.moves, 1)
    assert.ok(Math.abs(zero.extrusionAfter - 1.5) < 1e-9)
    assert.ok(Math.abs(plus.extrusionAfter - 1.65) < 1e-9)
    assert.ok(Math.abs(minus.extrusionAfter - 0.9) < 1e-9)
    assert.ok(text.includes('E1.10000'), '10% modifier must scale E by 1.1')
    assert.ok(text.includes('E0.90000'), '-10% modifier must scale E by 0.9')
    console.log('flow-scale=ok')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

void main()
