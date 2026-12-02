import { strict as assert } from 'node:assert'
import { join } from 'node:path'
import { ProfileRepository } from '../src/main/services/profiles'

async function main(): Promise<void> {
  const repo = new ProfileRepository(join(process.cwd(), 'resources'))
  const result = await repo.buildCombinedSettings('bambu-a1', {} as any, { vendorGcode: false })
  const start = String(result.data.machine_start_gcode)
  const heatBed = start.indexOf('M190')
  const heatNozzle = start.indexOf('M109')
  const prime = start.indexOf('G1 X100')
  assert(heatBed >= 0, 'start gcode must wait for the bed')
  assert(heatNozzle >= 0, 'start gcode must wait for the nozzle')
  assert(prime > heatBed, 'prime line must run after bed heating')
  assert(prime > heatNozzle, 'prime line must run after nozzle heating')
  assert(start.indexOf('M83') < prime, 'prime line must use relative extrusion')
  console.log('start-gcode=ok')
}

void main()
