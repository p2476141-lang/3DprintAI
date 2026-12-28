/**
 * Offline protocol tests for src/main/services/bambuProtocol.ts.
 *
 * Run: npx tsx scripts/bambu-protocol-test.ts
 *
 * These tests never need a printer and never put credentials into output.
 */

import assert from 'node:assert/strict'
import {
  BambuLanClient,
  BambuProtocolError,
  buildBambuProjectFilePayload,
  discoverBambuPrinters,
  isSafeBambuRemoteName,
  mergeBambuReports,
  parseBambuReport,
  parseSsdpPayload,
  rgbaToHex,
  sanitizeBambuRemoteName
} from '../src/main/services/bambuProtocol'

let passed = 0

async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn()
    passed += 1
    console.log(`PASS  ${name}`)
  } catch (error) {
    console.error(`FAIL  ${name}`)
    throw error
  }
}

function realisticNotify(): string {
  return [
    'NOTIFY * HTTP/1.1',
    'Host: 239.255.255.250:1990',
    'Server: UPnP/1.0',
    'Location: 192.168.31.77:3000',
    'NT: urn:bambulab-com:device:3dprinter:1',
    'NTS: ssdp:alive',
    'USN: uuid:01P00A123456789',
    'Cache-Control: max-age=1800',
    'DevModel.bambu.com: N2S',
    'DevName.bambu.com: Bambu Lab A1',
    'DevConnect.bambu.com: lan',
    'DevVersion.bambu.com: 01.04.00.00',
    '',
    ''
  ].join('\r\n')
}

function replaceHeader(payload: string, name: string, value: string): string {
  return payload
    .split(/\r?\n/)
    .map((line) => (line.startsWith(`${name}:`) ? `${name}: ${value}` : line))
    .join('\r\n')
}

const a1Report = {
  print: {
    gcode_state: 'IDLE',
    mc_percent: 0,
    nozzle_temper: 24.4,
    nozzle_target_temper: 0,
    bed_temper: 26.7,
    bed_target_temper: 0,
    mc_remaining_time: 0,
    layer_num: 0,
    total_layer_num: 0,
    subtask_name: '',
    gcode_file: '',
    wifi_signal: '-47dBm',
    print_error: 0,
    hms: [],
    vt_tray: {
      id: '0',
      tray_type: 'PLA',
      tray_info_idx: 'GFA00',
      tray_sub_brands: 'PLA Basic',
      tray_color: 'FF0000FF',
      remain: 0,
      nozzle_temp_min: 190,
      nozzle_temp_max: 240
    }
  }
}

const amsReport = {
  print: {
    gcode_state: 'RUNNING',
    mc_percent: 42,
    nozzle_temper: 219.8,
    nozzle_target_temper: 220,
    bed_temper: 64.9,
    bed_target_temper: 65,
    mc_remaining_time: 73,
    layer_num: 12,
    total_layer_num: 150,
    subtask_name: '3DBenchy',
    gcode_file: '/data/Metadata/plate_1.gcode',
    wifi_signal: '-52dBm',
    print_error: 0,
    hms: [{ attr: 0x03000100, code: 0x00010001 }],
    ams: {
      ams: [
        {
          id: '0',
          tray: [
            {
              id: '0',
              tray_type: 'PLA',
              tray_info_idx: 'GFA00',
              tray_sub_brands: 'PLA Basic',
              tray_color: 'FF0000FF',
              remain: 87,
              nozzle_temp_min: 190,
              nozzle_temp_max: 240
            },
            {
              id: '1',
              tray_type: 'PETG',
              tray_info_idx: 'GFG99',
              tray_color: '00FF00FF',
              remain: 0,
              nozzle_temp_min: 230,
              nozzle_temp_max: 255
            },
            {
              id: '2',
              tray_type: '',
              tray_info_idx: '',
              tray_color: '00000000',
              remain: 0
            }
          ]
        },
        {
          id: '1',
          tray: [
            {
              id: '0',
              tray_type: 'ABS',
              tray_info_idx: 'GFB99',
              tray_color: '0000FFFF',
              remain: 55
            }
          ]
        }
      ]
    },
    vt_tray: {
      id: '255',
      tray_type: 'TPU',
      tray_info_idx: 'GFU99',
      tray_color: 'FFFFFFFF',
      remain: 0
    }
  }
}

async function main(): Promise<void> {
  console.log('Bambu Lab LAN protocol — offline tests')
  console.log('')

  await test('parseSsdpPayload parses a realistic Bambu NOTIFY', () => {
    const device = parseSsdpPayload(realisticNotify())
    assert.ok(device, 'device must be recognised')
    assert.equal(device.manufacturer, 'Bambu Lab')
    assert.equal(device.model, 'Bambu Lab A1')
    assert.equal(device.modelCode, 'N2S')
    assert.equal(device.serial, '01P00A123456789')
    assert.equal(device.host, '192.168.31.77')
    assert.equal(device.name, 'Bambu Lab A1')
    assert.equal(device.source, 'ssdp')
    assert.equal(device.profileId, 'bambu-a1')
  })

  await test('parseSsdpPayload parses an M-SEARCH 200 response and falls back to source IP', () => {
    const payload = realisticNotify()
      .replace('NOTIFY * HTTP/1.1', 'HTTP/1.1 200 OK')
      .replace('Location: 192.168.31.77:3000', 'Location: 192.168.31.77:3000/')
    const device = parseSsdpPayload(payload)
    assert.ok(device)
    assert.equal(device.host, '192.168.31.77')
    assert.equal(device.profileId, 'bambu-a1')

    const withoutLocation = payload.replace(/^Location:.*\r?\n/m, '')
    const fallback = parseSsdpPayload(withoutLocation, '192.168.31.88')
    assert.ok(fallback)
    assert.equal(fallback.host, '192.168.31.88')
  })

  await test('parseSsdpPayload maps known model codes and never invents profiles', () => {
    const cases: Array<{ code: string; name: string; model: string; profileId: string | null }> = [
      { code: 'N1', name: 'Bambu Lab A1 mini', model: 'Bambu Lab A1 mini', profileId: 'bambu-a1-mini' },
      { code: 'BL-P001', name: 'Bambu Lab X1 Carbon', model: 'Bambu Lab X1 Carbon', profileId: 'bambu-x1c' },
      { code: 'C11', name: 'Bambu Lab P1P', model: 'Bambu Lab P1P', profileId: null },
      { code: 'C12', name: 'Bambu Lab P1S', model: 'Bambu Lab P1S', profileId: null },
      { code: 'C13', name: 'Bambu Lab X1E', model: 'Bambu Lab X1E', profileId: null }
    ]
    for (const item of cases) {
      const payload = replaceHeader(
        replaceHeader(realisticNotify(), 'DevModel.bambu.com', item.code),
        'DevName.bambu.com',
        item.name
      )
      const device = parseSsdpPayload(payload)
      assert.ok(device, item.code)
      assert.equal(device.model, item.model, item.code)
      assert.equal(device.profileId, item.profileId, item.code)
    }
  })

  await test('parseSsdpPayload leaves an unknown model without a profile', () => {
    const payload = replaceHeader(
      replaceHeader(realisticNotify(), 'DevModel.bambu.com', 'Z9X'),
      'DevName.bambu.com',
      'Bambu Lab Mystery'
    )
    const device = parseSsdpPayload(payload)
    assert.ok(device)
    assert.equal(device.modelCode, 'Z9X')
    assert.equal(device.profileId, null)
    assert.equal(device.model, 'Z9X')
    assert.ok(device.notes.some((note) => note.includes('Z9X')))
  })

  await test('parseSsdpPayload rejects non-Bambu UPnP traffic and malformed input', () => {
    const foreign = [
      'HTTP/1.1 200 OK',
      'ST: urn:schemas-upnp-org:device:MediaRenderer:1',
      'USN: uuid:00000000-0000-0000-0000-000000000000',
      'Location: http://192.168.1.9:8080/description.xml',
      '',
      ''
    ].join('\r\n')
    assert.equal(parseSsdpPayload(foreign), null)
    assert.equal(parseSsdpPayload(''), null)
    assert.equal(parseSsdpPayload('not http at all'), null)
  })

  await test('parseBambuReport extracts an A1 vt_tray without inventing a percentage', () => {
    const { telemetry, filaments } = parseBambuReport(a1Report)
    assert.ok(!('receivedAt' in telemetry))
    assert.ok(!('freshness' in telemetry))
    assert.equal(telemetry.gcodeState, 'IDLE')
    assert.equal(telemetry.progress, 0)
    assert.equal(telemetry.nozzleTemp, 24.4)
    assert.equal(telemetry.nozzleTarget, 0)
    assert.equal(telemetry.bedTemp, 26.7)
    assert.equal(telemetry.bedTarget, 0)
    assert.equal(telemetry.remainingSeconds, 0)
    assert.equal(telemetry.layer, 0)
    assert.equal(telemetry.totalLayers, 0)
    assert.equal(telemetry.jobName, null)
    assert.equal(telemetry.jobFile, null)
    assert.equal(telemetry.wifiSignal, '-47dBm')
    assert.deepEqual(telemetry.errors, [])
    assert.deepEqual(telemetry.hmsCodes, [])

    assert.equal(filaments.length, 1)
    assert.deepEqual(filaments[0], {
      id: 'vt_tray',
      slot: 'External spool',
      type: 'PLA',
      name: 'PLA Basic',
      color: '#FF0000',
      colorName: null,
      nozzleMin: 190,
      nozzleMax: 240,
      remainingPercent: null,
      source: 'printer',
      rawCode: 'GFA00'
    })
  })

  await test('parseBambuReport extracts AMS trays, minutes and HMS codes', () => {
    const { telemetry, filaments } = parseBambuReport(amsReport)
    assert.equal(telemetry.gcodeState, 'RUNNING')
    assert.equal(telemetry.progress, 42)
    assert.equal(telemetry.remainingSeconds, 4380)
    assert.equal(telemetry.layer, 12)
    assert.equal(telemetry.totalLayers, 150)
    assert.equal(telemetry.jobName, '3DBenchy')
    assert.equal(telemetry.jobFile, '/data/Metadata/plate_1.gcode')
    assert.equal(telemetry.wifiSignal, '-52dBm')
    assert.deepEqual(telemetry.hmsCodes, ['0300_0100_0001_0001'])

    assert.equal(filaments.length, 4, 'empty AMS tray must be skipped')
    assert.deepEqual(filaments.map((entry) => entry.id), [
      'vt_tray',
      'ams-0-tray-0',
      'ams-0-tray-1',
      'ams-1-tray-0'
    ])
    assert.deepEqual(filaments.map((entry) => entry.color), ['#FFFFFF', '#FF0000', '#00FF00', '#0000FF'])
    assert.deepEqual(filaments.map((entry) => entry.remainingPercent), [null, 87, 0, 55])
    assert.deepEqual(filaments.map((entry) => entry.source), ['printer', 'ams', 'ams', 'ams'])
    assert.equal(filaments[1].rawCode, 'GFA00')
    assert.equal(filaments[1].name, 'PLA Basic')
    assert.equal(filaments[1].nozzleMin, 190)
    assert.equal(filaments[1].nozzleMax, 240)
  })

  await test('parseBambuReport reports real errors but ignores zero error codes', () => {
    const { telemetry } = parseBambuReport({
      errors: [{ code: 'E001', message: 'Heatbed issue' }, 'E002'],
      print: {
        print_error: 12,
        fail_reason: 'Filament runout',
        hms: [{ attr: 0, code: 65535 }]
      }
    })
    assert.deepEqual(telemetry.errors, ['E001: Heatbed issue', 'E002', 'print_error:12', 'Filament runout'])
    assert.deepEqual(telemetry.hmsCodes, ['0000_0000_0000_FFFF'])

    const quiet = parseBambuReport({ print: { gcode_state: 'IDLE', print_error: 0, hms: [] } })
    assert.deepEqual(quiet.telemetry.errors, [])
    assert.deepEqual(quiet.telemetry.hmsCodes, [])
  })

  await test('parseBambuReport keeps absent fields and invalid colours null', () => {
    const empty = parseBambuReport(undefined)
    assert.equal(empty.telemetry.gcodeState, null)
    assert.equal(empty.telemetry.progress, null)
    assert.equal(empty.telemetry.nozzleTemp, null)
    assert.equal(empty.telemetry.remainingSeconds, null)
    assert.equal(empty.telemetry.layer, null)
    assert.equal(empty.telemetry.totalLayers, null)
    assert.equal(empty.telemetry.jobName, null)
    assert.equal(empty.telemetry.jobFile, null)
    assert.equal(empty.telemetry.wifiSignal, null)
    assert.deepEqual(empty.telemetry.errors, [])
    assert.deepEqual(empty.telemetry.hmsCodes, [])
    assert.deepEqual(empty.filaments, [])

    const invalidColour = parseBambuReport({
      print: { vt_tray: { tray_type: 'PLA', tray_color: 'ZZZZZZZZ', remain: 0 } }
    })
    assert.equal(invalidColour.filaments.length, 1)
    assert.equal(invalidColour.filaments[0].color, null)
    assert.equal(invalidColour.filaments[0].remainingPercent, null)
  })

  await test('mergeBambuReports keeps older fields while accepting partial reports', () => {
    const merged = mergeBambuReports(
      { print: { gcode_state: 'RUNNING', mc_percent: 10, vt_tray: { tray_type: 'PLA' } } },
      { print: { mc_percent: 11, ams: { ams: [] } } }
    )
    assert.equal((merged.print as Record<string, unknown>).gcode_state, 'RUNNING')
    assert.equal((merged.print as Record<string, unknown>).mc_percent, 11)
    assert.ok((merged.print as Record<string, unknown>).vt_tray)
  })

  await test('RGBA conversion produces #RRGGBB only for real colours', () => {
    assert.equal(rgbaToHex('FF0000FF'), '#FF0000')
    assert.equal(rgbaToHex('00ff0080'), '#00FF00')
    assert.equal(rgbaToHex('0000FF'), '#0000FF')
    assert.equal(rgbaToHex(''), null)
    assert.equal(rgbaToHex('XYZXYZ12'), null)
    assert.equal(rgbaToHex(null), null)
  })

  await test('remote file names are strict, path-safe and bounded', () => {
    assert.equal(isSafeBambuRemoteName('3DBenchy.gcode'), true)
    assert.equal(isSafeBambuRemoteName('plate_1-v2.3mf'), true)
    assert.equal(isSafeBambuRemoteName('../evil.gcode'), false)
    assert.equal(isSafeBambuRemoteName('folder/evil.gcode'), false)
    assert.equal(isSafeBambuRemoteName('bad name.gcode'), false)
    assert.equal(isSafeBambuRemoteName('..'), false)
    assert.equal(sanitizeBambuRemoteName('../evil.gcode'), 'evil.gcode')
    assert.equal(sanitizeBambuRemoteName('bad name.gcode'), 'bad_name.gcode')
    assert.equal(sanitizeBambuRemoteName('Моя модель.gcode'), 'file.gcode')
    assert.equal(sanitizeBambuRemoteName('  valid.name.gcode  '), 'valid.name.gcode')
    assert.equal(isSafeBambuRemoteName(sanitizeBambuRemoteName('Моя модель (1).gcode')), true)
  })

  await test('project_file payload matches Bambu LAN command shape', () => {
    const payload = buildBambuProjectFilePayload(
      '3DBenchy.gcode',
      { useAms: true, amsMapping: [0, 1], bedType: 'Textured PEI Plate' },
      '7'
    )
    assert.deepEqual(payload, {
      print: {
        sequence_id: 7,
        command: 'project_file',
        param: 'Metadata/plate_1.gcode',
        url: 'ftp:///3DBenchy.gcode',
        subtask_name: '3DBenchy.gcode',
        profile_id: '0',
        project_id: '0',
        subtask_id: '0',
        task_id: '0',
        timelapse: false,
        bed_leveling: false,
        auto_bed_leveling: 0,
        flow_cali: false,
        extrude_cali_flag: 0,
        vibration_cali: false,
        layer_inspect: false,
        use_ams: true,
        ams_mapping: '[0,1]',
        ams_mapping2: '[{"ams_id":0,"slot_id":0},{"ams_id":0,"slot_id":1}]',
        bed_type: 'textured_plate'
      }
    })

    const defaults = buildBambuProjectFilePayload('plate.3mf')
    assert.deepEqual(defaults, {
      print: {
        sequence_id: 0,
        command: 'project_file',
        param: 'Metadata/plate_1.gcode',
        url: 'ftp:///plate.3mf',
        subtask_name: 'plate.3mf',
        profile_id: '0',
        project_id: '0',
        subtask_id: '0',
        task_id: '0',
        timelapse: false,
        bed_leveling: false,
        auto_bed_leveling: 0,
        flow_cali: false,
        extrude_cali_flag: 0,
        vibration_cali: false,
        layer_inspect: false,
        use_ams: false,
        ams_mapping: '[0]',
        ams_mapping2: '[{"ams_id":0,"slot_id":0}]',
        bed_type: 'textured_plate'
      }
    })

    assert.throws(() => buildBambuProjectFilePayload('../evil.gcode'), BambuProtocolError)
    assert.throws(() => buildBambuProjectFilePayload('ok.gcode', { amsMapping: [1.5] }), BambuProtocolError)
  })

  await test('BambuLanClient rejects commands while disconnected without throwing during cleanup', async () => {
    const client = new BambuLanClient({
      host: '127.0.0.1',
      serial: '01P00A000000001',
      accessCode: 'test-access-code'
    })
    await assert.rejects(client.requestStatus(), (error: unknown) => {
      return error instanceof BambuProtocolError && error.code === 'bambu_not_connected'
    })
    await assert.rejects(client.startPrint('3DBenchy.gcode'), (error: unknown) => {
      return error instanceof BambuProtocolError && error.code === 'bambu_not_connected'
    })
    await assert.rejects(client.pause(), (error: unknown) => {
      return error instanceof BambuProtocolError && error.code === 'bambu_not_connected'
    })
    await client.disconnect()
  })

  await test('BambuLanClient validates configuration before opening a socket', async () => {
    const states: Array<{ state: string; message: string | null }> = []
    const client = new BambuLanClient({
      host: '',
      serial: '',
      accessCode: '',
      onConnection: (state, message) => states.push({ state, message })
    })
    await assert.rejects(client.connect(250), (error: unknown) => {
      return error instanceof BambuProtocolError && error.code === 'bambu_host_missing'
    })
    assert.equal(states.length, 1)
    assert.equal(states[0].state, 'error')
    await client.disconnect()
  })

  await test('discovery without a printer returns an honest result and never rejects', async () => {
    const [first, second] = await Promise.all([
      discoverBambuPrinters(350),
      discoverBambuPrinters(350)
    ])
    assert.equal(second.status, 'discovery_in_progress')
    assert.ok(Array.isArray(second.devices))
    assert.ok(Array.isArray(second.limitations))
    assert.ok(Array.isArray(second.interfaces))

    assert.equal(typeof first.status, 'string')
    assert.ok(Array.isArray(first.devices))
    assert.ok(Array.isArray(first.limitations))
    assert.ok(Array.isArray(first.interfaces))
    if (first.devices.length === 0) {
      assert.notEqual(first.status, 'discovery_available')
      assert.ok(first.limitations.length > 0, 'a timeout/unavailable result must explain itself')
    } else {
      assert.equal(first.status, 'discovery_available')
      for (const device of first.devices) {
        assert.equal(device.manufacturer, 'Bambu Lab')
        assert.equal(device.source, 'ssdp')
      }
    }
    console.log(`      discovery status: ${first.status}, devices: ${first.devices.length}, interfaces: ${first.interfaces.length}`)
    if (first.limitations.length > 0) console.log(`      limitation: ${first.limitations[0]}`)
  })

  console.log('')
  console.log(`${passed} tests passed.`)
  console.log('No printer or access code was used.')
}

main().catch((error) => {
  console.error('')
  console.error('TEST FAILURE')
  console.error(error)
  process.exitCode = 1
})
