import type {
  CalibrationApplyResult,
  CalibrationKind,
  CalibrationResultInput,
  PrintSettings
} from '../../shared/types'
import { getMaterial } from './catalog'
import type { MaintenanceService } from './maintenance'
import type { ProjectService } from './projects'
import type { DeviceManager } from './devices'

const CALIBRATION_META: Record<CalibrationKind, {
  setting: keyof PrintSettings
  label: string
  taskId: string
  procedureId: string
  sourceUrl: string
  min: number
  max: number
}> = {
  flow: {
    setting: 'flowRatio',
    label: 'Flow Ratio',
    taskId: 'cal-flow',
    procedureId: 'orca-flow-calibration',
    sourceUrl: 'https://github.com/OrcaSlicer/OrcaSlicer/wiki/Calibration',
    min: 0.5,
    max: 1.5
  },
  pressure_advance: {
    setting: 'pressureAdvance',
    label: 'Pressure Advance',
    taskId: 'cal-pa',
    procedureId: 'orca-pressure-advance',
    sourceUrl: 'https://github.com/OrcaSlicer/OrcaSlicer/wiki/Pressure-Advance',
    min: 0,
    max: 2
  },
  temperature: {
    setting: 'nozzleTemp',
    label: 'Температура сопла',
    taskId: 'cal-temp',
    procedureId: 'orca-temperature-tower',
    sourceUrl: 'https://github.com/OrcaSlicer/OrcaSlicer/wiki/Calibration',
    min: 150,
    max: 350
  },
  max_volumetric: {
    setting: 'maxVolumetricSpeed',
    label: 'Максимальный объёмный поток',
    taskId: 'cal-max-flow',
    procedureId: 'orca-max-volumetric',
    sourceUrl: 'https://github.com/OrcaSlicer/OrcaSlicer/wiki/Calibration',
    min: 1,
    max: 100
  },
  retraction: {
    setting: 'retractionLength',
    label: 'Длина ретракта',
    taskId: 'cal-retraction',
    procedureId: 'orca-retraction',
    sourceUrl: 'https://github.com/OrcaSlicer/OrcaSlicer/wiki/Calibration',
    min: 0,
    max: 15
  }
}

export class CalibrationService {
  constructor(
    private readonly projects: ProjectService,
    private readonly maintenance: MaintenanceService,
    private readonly devices?: DeviceManager
  ) {}

  async apply(input: CalibrationResultInput): Promise<CalibrationApplyResult> {
    const meta = CALIBRATION_META[input.kind]
    if (!meta) throw new Error('Неизвестный тип калибровки.')
    const project = this.projects.getActive()
    const value = Number(input.value)
    if (!Number.isFinite(value) || value < meta.min || value > meta.max) {
      throw new Error(`${meta.label}: допустимый диапазон ${meta.min}–${meta.max}.`)
    }
    const material = getMaterial(project.materialId)
    if (input.kind === 'temperature' && (value < material.nozzleMin || value > material.nozzleMax)) {
      throw new Error(`Температура ${value} °C вне диапазона ${material.nozzleMin}–${material.nozzleMax} °C для ${material.name}.`)
    }
    if (input.kind === 'max_volumetric' && material.maxVolumetricSpeed != null && value > material.maxVolumetricSpeed) {
      throw new Error(`Объёмный поток ${value} мм³/с выше предела материала ${material.maxVolumetricSpeed} мм³/с.`)
    }
    const deviceId = input.deviceId || project.deviceId
    const device = deviceId ? this.devices?.get(deviceId) : null
    const previous = device ? device.settings[meta.setting] : project.settings[meta.setting]
    let updated = project
    if (device) {
      await this.devices!.updateDevice(device.id, { settings: { [meta.setting]: value } })
      if (device.id === project.deviceId) {
        const nextDevice = this.devices!.get(device.id)
        updated = await this.projects.updatePrintSettings(project.id, { ...nextDevice.settings, nozzleDiameter: nextDevice.nozzleDiameter })
      }
    } else {
      updated = await this.projects.updatePrintSettings(project.id, { [meta.setting]: value })
    }
    let pending = null
    if (deviceId) {
      try {
        pending = await this.maintenance.requestRecord(deviceId, meta.taskId, {
          note: `${meta.label} = ${value}${input.note ? `; ${input.note}` : ''}`,
          sourceUrl: meta.sourceUrl,
          procedureId: input.procedureId ?? meta.procedureId
        })
      } catch {
        // Calibration settings still apply even if no maintenance task is registered for this device.
      }
    }
    return {
      kind: input.kind,
      value,
      previous: typeof previous === 'number' ? previous : null,
      project: updated,
      pending,
      sourceUrl: meta.sourceUrl,
      needsReslice: true
    }
  }
}