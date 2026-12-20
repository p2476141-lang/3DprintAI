import type { ChatMessage, GcodeValidation, ProjectState, PrintSettings } from '../../shared/types'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { resourcesRoot } from '../paths'
import { getMaterial, getPrinter, MATERIALS, PRINTERS } from './catalog'
import type { GeometryService } from './geometry'
import type { OrcaService, SliceService } from './slicer'
import type { ProjectService } from './projects'
import { activeModel, activeVersion, latestSlice } from './projects'
import type { ProfileRepository } from './profiles'
import type { MaterialRepository } from './materials'
import type { DeviceManager } from './devices'
import type { KnowledgeRepository } from './knowledge'
import type { MaintenanceService } from './maintenance'
import type { CalibrationService } from './calibration'
import type { CutService } from './cut'

export interface ToolExecutionResult {
  summary: string
  data: Record<string, unknown>
  ui?: {
    type: 'procedure'
    deviceId: string
    procedureId: string
    title: string
    sourceUrl: string
  } | { type: 'material_catalog' }
}

export interface ToolContext {
  projectId: string
  onProgress: (detail: string) => void
}

interface ToolDefinition {
  name: string
  label: string
  description: string
  parameters: Record<string, unknown>
  execute: (args: Record<string, any>, context: ToolContext) => Promise<ToolExecutionResult>
}

function projectSummary(project: ProjectState): Record<string, unknown> {
  const model = activeModel(project)
  const version = activeVersion(project)
  const slice = latestSlice(project)
  const material = getMaterial(project.materialId)
  return {
    project_id: project.id,
    project_name: project.name,
    models: project.models.map((item) => ({
      id: item.id,
      name: item.name,
      active: item.id === project.activeModelId,
      versions: item.versions.length,
      active_version_id: item.activeVersionId
    })),
    model: model ? {
      id: model.id,
      name: model.name,
      format: model.format,
      active_version_id: model.activeVersionId,
      versions: model.versions.length,
      embedded_profile: version?.embeddedSettings ?? null,
      multi_material: version?.materials ?? null,
      analysis: version ? {
        dimensions_mm: version.analysis.dimensions,
        volume_cm3: Number((version.analysis.volumeMm3 / 1000).toFixed(2)),
        triangles: version.analysis.triangleCount,
        watertight: version.analysis.watertight,
        boundary_edges: version.analysis.boundaryEdges,
        non_manifold_edges: version.analysis.nonManifoldEdges,
        degenerate_triangles: version.analysis.degenerateTriangles,
        shells: version.analysis.shells,
        overhang_percent: version.analysis.overhangPercent,
        printability_score: version.analysis.printabilityScore,
        issues: version.analysis.issues.map((issue) => issue.title)
      } : null
    } : null,
    printer: { id: project.printerId, name: getPrinter(project.printerId).name, device_id: project.deviceId },
    material: {
      id: material.id,
      name: material.name,
      type: material.type,
      manufacturer: material.manufacturer,
      brand: material.brand,
      color: material.color,
      color_name: material.colorName,
      project_color: project.materialColor,
      nozzle_range_c: [material.nozzleMin, material.nozzleMax],
      nozzle_recommended_c: material.nozzleRecommended,
      bed_temp_c: material.bedTemp,
      density_g_cm3: material.densityGPerCm3,
      profile_name: material.profileName,
      profile_source: material.profileSource,
      source: material.source
    },
    settings: project.settings,
    latest_slice: slice ? {
      id: slice.id,
      status: slice.status,
      created_at: slice.createdAt,
      time_seconds: slice.stats?.timeSeconds ?? null,
      weight_g: slice.stats?.weightGrams ?? null,
      layers: slice.stats?.layerCount ?? null,
      validation_status: slice.validation?.status ?? null
    } : null,
    message_count: project.messages.length
  }
}

export class ToolRegistry {
  readonly tools: ToolDefinition[]

  constructor(
    private readonly projects: ProjectService,
    private readonly geometry: GeometryService,
    private readonly slices: SliceService,
    private readonly orca: OrcaService,
    private readonly profiles: ProfileRepository,
    private readonly materials: MaterialRepository,
    private readonly devices: DeviceManager,
    private readonly knowledge: KnowledgeRepository,
    private readonly maintenance: MaintenanceService,
    private readonly calibration: CalibrationService,
    private readonly cut: CutService
  ) {
    this.tools = this.buildTools()
  }

  definitions(): Array<{ type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } }> {
    return this.tools.map((tool) => ({
      type: 'function',
      function: { name: tool.name, description: tool.description, parameters: tool.parameters }
    }))
  }

  label(name: string): string {
    return this.tools.find((tool) => tool.name === name)?.label ?? name
  }

  async execute(name: string, args: Record<string, unknown>, context: ToolContext): Promise<ToolExecutionResult> {
    const tool = this.tools.find((item) => item.name === name)
    if (!tool) throw new Error(`Инструмент ${name} недоступен.`)
    return tool.execute(args, context)
  }

  private buildTools(): ToolDefinition[] {
    const projectState: ToolDefinition = {
      name: 'get_project_state',
      label: 'Проверка состояния проекта',
      description: 'Возвращает текущую модель, её активную версию, анализ, выбранный принтер, материал, настройки и последний слайс. Вызывайте перед действиями, если не уверены в ID.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      execute: async () => {
        const project = this.projects.getActive()
        return { summary: activeModel(project) ? `Проект «${project.name}», модель ${activeModel(project)!.name}` : `Проект «${project.name}» без модели`, data: projectSummary(project) }
      }
    }

    const listPrinters: ToolDefinition = {
      name: 'list_printers',
      label: 'Список принтеров',
      description: 'Возвращает доступные принтеры и готовность их профилей для реального слайсинга.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      execute: async () => {
        const data = PRINTERS.map((printer) => {
          const availability = this.profiles.printerAvailability(printer.id)
          return { id: printer.id, name: printer.name, build_volume_mm: printer.buildVolume, nozzle_mm: printer.nozzleDiameter, profile_ready: availability.ready, note: availability.note ?? null }
        })
        return { summary: `Доступно принтеров: ${data.length}`, data: { printers: data } }
      }
    }

    const listDevices: ToolDefinition = {
      name: 'list_printing_devices',
      label: 'Список устройств',
      description: 'Возвращает добавленные принтеры (устройства), их подключение, состояние, материалы/AMS и пригодность для слайсинга. Используйте для выбора конкретного принтера.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      execute: async () => {
        const data = this.devices.list().map((device) => ({
          id: device.id,
          name: device.name,
          model: device.model,
          manufacturer: device.manufacturer,
          source: device.source,
          profile_id: device.profileId,
          connection: device.connection,
          connection_message: device.connectionMessage,
          host: device.host,
          serial: device.serial,
          has_access_code: device.hasAccessCode,
          capabilities: device.capabilities,
          telemetry: device.telemetry,
          filaments: device.filaments,
          slots: device.slots,
          ams_type: device.amsType ?? null,
          virtual: Boolean(device.virtual),
          default_material_id: device.defaultMaterialId
        }))
        return { summary: `Устройств в приложении: ${data.length}`, data: { devices: data } }
      }
    }

    const selectDevice: ToolDefinition = {
      name: 'select_printing_device',
      label: 'Выбор устройства',
      description: 'Делает конкретный принтер активным для проекта и проверяет, что текущий материал имеет совместимый профиль. Не отправляет задания и не запускает печать.',
      parameters: {
        type: 'object',
        properties: { device_id: { type: 'string' } },
        required: ['device_id'],
        additionalProperties: false
      },
      execute: async (args) => {
        const id = String(args.device_id ?? '')
        const device = this.devices.get(id)
        if (!device.profileId) throw new Error(`Для устройства ${device.name} нет поддерживаемого профиля слайсинга.`)
        const project = this.projects.getActive()
        const printerReady = this.profiles.printerAvailability(device.profileId)
        if (!printerReady.ready) throw new Error(printerReady.note || `Профиль ${device.profileId} недоступен.`)
        const currentReady = this.profiles.materialAvailability(project.materialId, device.profileId)
        let materialId: string | undefined
        let color: string | undefined
        if (device.defaultMaterialId && this.profiles.materialAvailability(device.defaultMaterialId, device.profileId).ready) {
          materialId = device.defaultMaterialId
          color = device.filaments.find((filament) => this.materials.byFilamentCode(filament.rawCode)?.id === device.defaultMaterialId)?.color ?? undefined
        } else if (!currentReady.ready) {
          throw new Error(`Текущий материал ${getMaterial(project.materialId).name} несовместим с ${device.name}: ${currentReady.note ?? 'нет профиля'}. Выберите материал для этого принтера.`)
        }
        let updated = await this.projects.setDevice(project.id, device.id, device.profileId, { materialId, color })
        updated = await this.projects.updatePrintSettings(updated.id, { ...device.settings, nozzleDiameter: device.nozzleDiameter })
        return {
          summary: `Выбран принтер ${device.name}${device.connection === 'online' ? ' (в сети)' : ' (не в сети — подготовка возможна, отправка недоступна)'}`,
          data: { device_id: device.id, connection: device.connection, project: projectSummary(updated) }
        }
      }
    }

    const getAmsSlots: ToolDefinition = {
      name: 'get_ams_slots',
      label: 'Слоты AMS',
      description: 'Показывает слоты AMS активного или указанного принтера: загружен материал, пусто или неизвестно; материал, цвет, остаток. Не выдумывает слоты, если AMS нет.',
      parameters: {
        type: 'object',
        properties: { device_id: { type: 'string' } },
        additionalProperties: false
      },
      execute: async (args) => {
        const project = this.projects.getActive()
        const deviceId = args.device_id ? String(args.device_id) : project.deviceId
        if (!deviceId) throw new Error('Активный принтер не выбран.')
        const device = this.devices.get(deviceId)
        return {
          summary: device.slots.length
            ? `${device.name}: слотов ${device.slots.length}; загружено ${device.slots.filter((slot) => slot.status === 'loaded').length}, пусто ${device.slots.filter((slot) => slot.status === 'empty').length}, неизвестно ${device.slots.filter((slot) => slot.status === 'unknown').length}.`
            : `У ${device.name} не обнаружено слотов AMS. Материал задаётся в проекте; физическую катушку нужно установить на принтер.`,
          data: { device_id: device.id, device_name: device.name, ams_type: device.amsType ?? null, slots: device.slots }
        }
      }
    }

    const selectAmsSlot: ToolDefinition = {
      name: 'select_ams_slot',
      label: 'Выбор слота AMS',
      description: 'Выбирает загруженный слот AMS и его материал как материал проекта. Отказывает для пустого или неизвестного слота. Это выбор материала, а не запуск печати.',
      parameters: {
        type: 'object',
        properties: {
          slot_id: { type: 'string' },
          device_id: { type: 'string' }
        },
        required: ['slot_id'],
        additionalProperties: false
      },
      execute: async (args) => {
        const project = this.projects.getActive()
        const deviceId = args.device_id ? String(args.device_id) : project.deviceId
        if (!deviceId) throw new Error('Активный принтер не выбран.')
        const device = this.devices.get(deviceId)
        const slot = device.slots.find((item) => item.id === String(args.slot_id) || item.label === String(args.slot_id))
        if (!slot) throw new Error('Слот AMS не найден.')
        if (slot.status === 'empty') throw new Error(`Слот ${slot.label} пуст: сначала загрузите катушку.`)
        if (slot.status === 'unknown' || !slot.materialId) throw new Error(`Слот ${slot.label}: материал не распознан. Выберите материал в настройках принтера.`)
        const material = getMaterial(slot.materialId)
        let updated = await this.projects.setMaterial(project.id, material.id, slot.color)
        const calibrated = await this.calibration.applyStoredForProject().catch(() => null)
        if (calibrated) updated = calibrated
        await this.devices.updateDevice(device.id, { defaultMaterialId: material.id })
        return {
          summary: `Выбран слот ${slot.label}: ${material.name}, цвет ${slot.color ?? material.color}. Это материал проекта; G-code нужно пересоздать.`,
          data: { slot: slot.id, label: slot.label, material_id: material.id, color: slot.color, project: projectSummary(updated), needs_reslice: true }
        }
      }
    }

    const openMaterialCatalog: ToolDefinition = {
      name: 'open_material_catalog',
      label: 'Открыть каталог материалов',
      description: 'Открывает окно каталога материалов и добавления филамента. Используй, когда пользователь спрашивает, где добавить материал или катушку.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      execute: async () => ({
        summary: 'Открываю каталог материалов. Там можно выбрать готовый профиль или добавить свой филамент.',
        data: { dialog: 'material_catalog' },
        ui: { type: 'material_catalog' }
      })
    }

    const proposeCutPlan: ToolDefinition = {
      name: 'propose_cut_plan',
      label: 'План разделения модели',
      description: 'Анализирует габариты активной модели и предлагает план разделения: оси, плоскости, число частей и способ соединения. Ничего не режет и не меняет модель; только создаёт план для подтверждения пользователем. Если пользователь явно просит разделить/на части/на две для сборки, обязательно передай parts и force=true, даже если модель помещается на стол. Если пользователь только спрашивает, помещается ли модель, не режь и не передавай force.',
      parameters: {
        type: 'object',
        properties: {
          model_id: { type: 'string' },
          parts: { type: 'number', description: 'Желаемое число частей, 2–12' },
          axis: { type: 'string', enum: ['x', 'y', 'z'] },
          connection: { type: 'string', enum: ['flat', 'pins', 'dovetail', 'snap', 'manual'] },
          force: { type: 'boolean', description: 'Резать даже если модель помещается — только по явной просьбе пользователя' }
        },
        additionalProperties: false
      },
      execute: async (args) => {
        const result = await this.cut.propose({
          modelId: args.model_id ? String(args.model_id) : undefined,
          parts: typeof args.parts === 'number' ? args.parts : undefined,
          axis: args.axis === 'x' || args.axis === 'y' || args.axis === 'z' ? args.axis : undefined,
          connection: ['flat', 'pins', 'dovetail', 'snap', 'manual'].includes(String(args.connection)) ? args.connection : undefined,
          force: args.force === true
        })
        return {
          summary: result.summary,
          data: {
            plan_id: result.plan.id,
            needs_handoff: result.plan.needsHandoff,
            planes: result.plan.planes,
            parts_count: result.plan.planes.length > 0 ? result.plan.planes.length + 1 : 1,
            connection: result.plan.connection,
            connection_reason: result.plan.connectionReason,
            confidence: result.plan.confidence,
            estimated_contact_area_mm2: result.plan.estimatedContactAreaMm2,
            status: result.plan.status
          }
        }
      }
    }

    const prepareCutHandoff: ToolDefinition = {
      name: 'prepare_cut_handoff',
      label: 'Рабочая копия для Orca',
      description: 'Создаёт отдельную рабочую копию исходной модели и открывает её в OrcaSlicer. Оригинал не изменяется. Используй только после того, как пользователь согласился с планом разделения; саму резку выполняет пользователь в Orca.',
      parameters: {
        type: 'object',
        properties: { plan_id: { type: 'string' } },
        required: ['plan_id'],
        additionalProperties: false
      },
      execute: async (args) => {
        const result = await this.cut.prepareHandoff(String(args.plan_id ?? ''))
        return {
          summary: result.message,
          data: {
            plan_id: result.plan.id,
            status: result.plan.status,
            handoff_source: result.handoffSourcePath,
            opened: result.opened
          }
        }
      }
    }

    const listMaterials: ToolDefinition = {
      name: 'list_materials',
      label: 'Список материалов',
      description: 'Возвращает каталог материалов: производителя, марку, тип, температуры, профиль и готовность к слайсингу. Используйте фильтры query/type/manufacturer/only_ready, если материалов много. Используйте перед выбором или созданием материала.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Подстрока в названии, производителе или марке' },
          type: { type: 'string' },
          manufacturer: { type: 'string' },
          only_ready: { type: 'boolean' },
          limit: { type: 'number' }
        },
        additionalProperties: false
      },
      execute: async (args) => {
        const project = this.projects.getActive()
        const query = String(args.query ?? '').trim().toLowerCase()
        const type = String(args.type ?? '').trim().toLowerCase()
        const manufacturer = String(args.manufacturer ?? '').trim().toLowerCase()
        const onlyReady = args.only_ready !== false
        const limit = Math.min(60, Math.max(1, Number(args.limit) || 40))
        const hasFilter = Boolean(query || type || manufacturer)
        const availabilityById = new Map(MATERIALS.map((material) => [
          material.id,
          this.profiles.materialAvailability(material.id, project.printerId)
        ]))
        if (!hasFilter) {
          const groups = new Map<string, { type: string; count: number; ready: number }>()
          for (const material of MATERIALS) {
            if (onlyReady && !availabilityById.get(material.id)?.ready) continue
            const key = material.type.toUpperCase()
            const group = groups.get(key) ?? { type: material.type, count: 0, ready: 0 }
            group.count++
            if (availabilityById.get(material.id)?.ready) group.ready++
            groups.set(key, group)
          }
          const current = getMaterial(project.materialId)
          return {
            summary: `Каталог: ${MATERIALS.length} материалов. Совместимых с текущим принтером: ${MATERIALS.filter((m) => availabilityById.get(m.id)?.ready).length}.`,
            data: {
              current_material: { id: current.id, name: current.name, type: current.type, manufacturer: current.manufacturer },
              types: [...groups.values()].sort((a, b) => a.type.localeCompare(b.type, 'ru')),
              total_catalog: MATERIALS.length,
              hint: 'Уточните тип, производителя, марку или пришлите фото катушки. Затем вызовите list_materials с фильтром type/query/manufacturer, чтобы получить точные температуры и профили.'
            }
          }
        }
        const filtered = MATERIALS.filter((material) => {
          const haystack = `${material.name} ${material.manufacturer ?? ''} ${material.brand ?? ''} ${material.type}`.toLowerCase()
          if (query && !haystack.includes(query)) return false
          if (type && material.type.toLowerCase() !== type) return false
          if (manufacturer && (material.manufacturer ?? '').toLowerCase() !== manufacturer) return false
          return true
        })
        const data = filtered.map((material) => {
          const availability = availabilityById.get(material.id)
          return {
            id: material.id,
            name: material.name,
            manufacturer: material.manufacturer,
            brand: material.brand,
            type: material.type,
            source: material.source,
            nozzle_range_c: [material.nozzleMin, material.nozzleMax],
            nozzle_recommended_c: material.nozzleRecommended,
            bed_temp_c: material.bedTemp,
            max_volumetric_speed: material.maxVolumetricSpeed,
            enclosure_recommended: material.enclosureRecommended,
            drying_c: material.dryingTemperatureC,
            drying_hours: material.dryingHours,
            profile_name: material.profileName,
            profile_ready: availability?.ready ?? false,
            profile_note: availability?.note ?? null
          }
        }).filter((material) => !onlyReady || material.profile_ready).slice(0, limit)
        return { summary: `Найдено материалов: ${data.length} из ${MATERIALS.length}${onlyReady ? ' (только совместимые)' : ''}`, data: { materials: data, total_catalog: MATERIALS.length } }
      }
    }

    const createMaterial: ToolDefinition = {
      name: 'create_custom_material',
      label: 'Создание материала',
      description: 'Создаёт и сохраняет пользовательский материал в библиотеке. Вызывайте только когда известны производитель, марка, тип и проверенные температуры. Не угадывайте отсутствующие характеристики.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          manufacturer: { type: 'string' },
          brand: { type: 'string' },
          type: { type: 'string', description: 'Тип полимера, например PLA, PETG, ABS, ASA, TPU, PA, PC' },
          color: { type: 'string', description: 'Цвет #RRGGBB' },
          color_name: { type: 'string' },
          density_g_cm3: { type: 'number' },
          nozzle_min_c: { type: 'number' },
          nozzle_recommended_c: { type: 'number' },
          nozzle_max_c: { type: 'number' },
          bed_temp_c: { type: 'number' },
          max_volumetric_speed: { type: 'number' },
          fan_min_percent: { type: 'number' },
          fan_max_percent: { type: 'number' },
          enclosure_recommended: { type: 'boolean' },
          drying_temp_c: { type: 'number' },
          drying_hours: { type: 'number' },
          notes: { type: 'string' },
          select_after: { type: 'boolean', description: 'Сделать материал текущим после создания' }
        },
        required: ['name', 'manufacturer', 'brand', 'type', 'color', 'density_g_cm3', 'nozzle_min_c', 'nozzle_recommended_c', 'nozzle_max_c', 'bed_temp_c'],
        additionalProperties: false
      },
      execute: async (args) => {
        const material = await this.materials.addCustom({
          name: String(args.name ?? ''),
          manufacturer: String(args.manufacturer ?? ''),
          brand: String(args.brand ?? ''),
          type: String(args.type ?? ''),
          color: String(args.color ?? ''),
          colorName: String(args.color_name ?? ''),
          densityGPerCm3: Number(args.density_g_cm3),
          nozzleMin: Number(args.nozzle_min_c),
          nozzleRecommended: Number(args.nozzle_recommended_c),
          nozzleMax: Number(args.nozzle_max_c),
          bedTemp: Number(args.bed_temp_c),
          maxVolumetricSpeed: args.max_volumetric_speed == null ? undefined : Number(args.max_volumetric_speed),
          fanMin: args.fan_min_percent == null ? undefined : Number(args.fan_min_percent),
          fanMax: args.fan_max_percent == null ? undefined : Number(args.fan_max_percent),
          enclosureRecommended: Boolean(args.enclosure_recommended),
          dryingTemperatureC: args.drying_temp_c == null ? undefined : Number(args.drying_temp_c),
          dryingHours: args.drying_hours == null ? undefined : Number(args.drying_hours),
          notes: String(args.notes ?? '')
        })
        let project = this.projects.getActive()
        if (args.select_after === true) {
          const availability = this.profiles.materialAvailability(material.id, project.printerId)
          if (!availability.ready) throw new Error(`Материал создан, но для него нет профиля для ${getPrinter(project.printerId).name}: ${availability.note ?? ''}`)
          project = await this.projects.setMaterial(project.id, material.id, material.color)
          const calibrated = await this.calibration.applyStoredForProject().catch(() => null)
          if (calibrated) project = calibrated
        }
        return {
          summary: `Создан пользовательский материал ${material.name} (${material.type})${args.select_after === true ? ', выбран в проекте' : ''}`,
          data: { material, selected: args.select_after === true, project: projectSummary(project) }
        }
      }
    }

    const selectPrinter: ToolDefinition = {
      name: 'select_printer',
      label: 'Выбор принтера',
      description: 'Выбирает принтер проекта. Используйте ID из list_printers.',
      parameters: { type: 'object', properties: { printer_id: { type: 'string' } }, required: ['printer_id'], additionalProperties: false },
      execute: async (args) => {
        const id = String(args.printer_id ?? '')
        const availability = this.profiles.printerAvailability(id)
        if (!availability.ready) throw new Error(availability.note || `Профиль принтера ${id} недоступен.`)
        const project = await this.projects.setPrinter(this.projects.getActive().id, id)
        return { summary: `Выбран принтер ${getPrinter(id).name}`, data: { printer_id: id, project: projectSummary(project) } }
      }
    }

    const selectMaterial: ToolDefinition = {
      name: 'select_material',
      label: 'Выбор материала',
      description: 'Выбирает материал проекта. Используйте ID из list_materials. Если профиль не готов, выбор запрещён — сначала предложите подходящий материал или создайте пользовательский профиль.',
      parameters: {
        type: 'object',
        properties: {
          material_id: { type: 'string' },
          color: { type: 'string', description: 'Необязательный цвет проекта #RRGGBB' }
        },
        required: ['material_id'],
        additionalProperties: false
      },
      execute: async (args) => {
        const id = String(args.material_id ?? '')
        const project = this.projects.getActive()
        const availability = this.profiles.materialAvailability(id, project.printerId)
        if (!availability.ready) throw new Error(availability.note || `Профиль материала ${id} недоступен.`)
        const material = getMaterial(id)
        let updated = await this.projects.setMaterial(project.id, id, typeof args.color === 'string' ? args.color : null)
        const calibrated = await this.calibration.applyStoredForProject().catch(() => null)
        if (calibrated) updated = calibrated
        return {
          summary: `Выбран материал ${material.name} (${material.type}, ${material.manufacturer ?? 'производитель не указан'})${material.colorName ? `, цвет ${material.colorName}` : ''}`,
          data: { material_id: id, project: projectSummary(updated) }
        }
      }
    }

    const selectModel: ToolDefinition = {
      name: 'select_model',
      label: 'Выбор модели',
      description: 'Делает модель проекта активной по её model_id. Используйте, если в проекте несколько моделей.',
      parameters: { type: 'object', properties: { model_id: { type: 'string' } }, required: ['model_id'], additionalProperties: false },
      execute: async (args) => {
        const id = String(args.model_id ?? '')
        const project = this.projects.getActive()
        const model = project.models.find((item) => item.id === id)
        if (!model) throw new Error('Модель с таким model_id не найдена.')
        const updated = await this.projects.setActiveModel(project.id, id)
        return { summary: `Активная модель: ${model.name}`, data: { model_id: id, project: projectSummary(updated) } }
      }
    }

    const analyze: ToolDefinition = {
      name: 'analyze_model',
      label: 'Анализ модели',
      description: 'Проводит реальный анализ треугольной сетки: размеры, объём, герметичность, неманифолдные рёбра, оболочки и нависания. Возвращает найденные дефекты.',
      parameters: { type: 'object', properties: { model_id: { type: 'string' } }, additionalProperties: false },
      execute: async (args) => {
        const result = await this.geometry.analyze(args.model_id ? String(args.model_id) : undefined)
        const a = result.analysis
        return {
          summary: `${a.dimensions.x}×${a.dimensions.y}×${a.dimensions.z} мм, ${(a.volumeMm3 / 1000).toFixed(2)} см³, треугольников ${a.triangleCount.toLocaleString('ru-RU')}. Герметичность: ${a.watertight ? 'да' : 'нет'}.`,
          data: { model_id: result.modelId, version_id: result.version.id, analysis: a }
        }
      }
    }

    const repair: ToolDefinition = {
      name: 'repair_model',
      label: 'Исправление геометрии',
      description: 'Реально исправляет поддерживаемые дефекты: сварка вершин, удаление вырожденных и дублирующихся треугольников, исправление ориентации и закрытие простых отверстий. Создаёт новую версию модели.',
      parameters: { type: 'object', properties: { model_id: { type: 'string' } }, additionalProperties: false },
      execute: async (args) => {
        const result = await this.geometry.repair(args.model_id ? String(args.model_id) : undefined)
        return {
          summary: result.summary,
          data: { model_id: result.modelId, version_id: result.version.id, created_version: result.createdVersion, details: result.details, analysis: result.version.analysis }
        }
      }
    }

    const transform: ToolDefinition = {
      name: 'transform_model',
      label: 'Изменение модели',
      description: 'Масштабирует, поворачивает и/или перемещает модель, создавая новую версию. Значения масштаба — проценты, углы — градусы, перемещение — миллиметры.',
      parameters: {
        type: 'object',
        properties: {
          model_id: { type: 'string' },
          scale_percent: { type: 'number', description: 'Равномерный масштаб, %' },
          scale_x_percent: { type: 'number' },
          scale_y_percent: { type: 'number' },
          scale_z_percent: { type: 'number' },
          rotate_x_deg: { type: 'number' },
          rotate_y_deg: { type: 'number' },
          rotate_z_deg: { type: 'number' },
          move_x_mm: { type: 'number' },
          move_y_mm: { type: 'number' },
          move_z_mm: { type: 'number' }
        },
        additionalProperties: false
      },
      execute: async (args) => {
        const uniform = typeof args.scale_percent === 'number' ? args.scale_percent : undefined
        const result = await this.geometry.transform(args.model_id ? String(args.model_id) : undefined, {
          scalePercent: {
            x: typeof args.scale_x_percent === 'number' ? args.scale_x_percent : uniform,
            y: typeof args.scale_y_percent === 'number' ? args.scale_y_percent : uniform,
            z: typeof args.scale_z_percent === 'number' ? args.scale_z_percent : uniform
          },
          rotateDeg: {
            x: typeof args.rotate_x_deg === 'number' ? args.rotate_x_deg : 0,
            y: typeof args.rotate_y_deg === 'number' ? args.rotate_y_deg : 0,
            z: typeof args.rotate_z_deg === 'number' ? args.rotate_z_deg : 0
          },
          moveMm: {
            x: typeof args.move_x_mm === 'number' ? args.move_x_mm : 0,
            y: typeof args.move_y_mm === 'number' ? args.move_y_mm : 0,
            z: typeof args.move_z_mm === 'number' ? args.move_z_mm : 0
          },
          dropToBed: true
        })
        return {
          summary: result.summary,
          data: { model_id: result.modelId, version_id: result.version.id, analysis: result.version.analysis, details: result.details }
        }
      }
    }

    const resize: ToolDefinition = {
      name: 'resize_model',
      label: 'Изменение размеров',
      description: 'Задаёт точные целевые размеры модели по одной или нескольким осям (в миллиметрах) и создаёт новую версию. Используйте для просьб вроде «сделай выше на 10 мм» после получения текущей высоты.',
      parameters: {
        type: 'object',
        properties: {
          model_id: { type: 'string' },
          width_mm: { type: 'number', description: 'Целевой размер по X' },
          depth_mm: { type: 'number', description: 'Целевой размер по Y' },
          height_mm: { type: 'number', description: 'Целевой размер по Z' }
        },
        additionalProperties: false
      },
      execute: async (args) => {
        const project = this.projects.getActive()
        const model = args.model_id ? project.models.find((m) => m.id === String(args.model_id)) : activeModel(project)
        if (!model) throw new Error('Модель не найдена.')
        const version = activeVersion(project, model.id)
        if (!version) throw new Error('Версия модели не найдена.')
        const current = version.analysis.dimensions
        const targets = {
          x: typeof args.width_mm === 'number' ? args.width_mm : current.x,
          y: typeof args.depth_mm === 'number' ? args.depth_mm : current.y,
          z: typeof args.height_mm === 'number' ? args.height_mm : current.z
        }
        if (![targets.x, targets.y, targets.z].every((value) => Number.isFinite(value) && value > 0.5 && value <= 2000)) {
          throw new Error('Целевые размеры должны быть в диапазоне 0.5–2000 мм.')
        }
        const result = await this.geometry.transform(model.id, {
          scalePercent: {
            x: (targets.x / current.x) * 100,
            y: (targets.y / current.y) * 100,
            z: (targets.z / current.z) * 100
          },
          dropToBed: true
        })
        return {
          summary: result.summary,
          data: { model_id: model.id, version_id: result.version.id, previous_dimensions: current, dimensions: result.version.analysis.dimensions, analysis: result.version.analysis }
        }
      }
    }

    const orient: ToolDefinition = {
      name: 'auto_orient',
      label: 'Автоориентация',
      description: 'Подбирает ориентацию модели по 64 вариантам, минимизируя площадь нависаний и высоту. Создаёт новую версию при улучшении.',
      parameters: { type: 'object', properties: { model_id: { type: 'string' } }, additionalProperties: false },
      execute: async (args) => {
        const result = await this.geometry.orient(args.model_id ? String(args.model_id) : undefined)
        return {
          summary: result.summary,
          data: { model_id: result.modelId, version_id: result.version.id, created_version: result.createdVersion, details: result.details, analysis: result.version.analysis }
        }
      }
    }

    const center: ToolDefinition = {
      name: 'center_on_bed',
      label: 'Центрирование на столе',
      description: 'Опускает модель на стол и центрирует по X/Y, создавая новую версию.',
      parameters: { type: 'object', properties: { model_id: { type: 'string' } }, additionalProperties: false },
      execute: async (args) => {
        const result = await this.geometry.centerOnBed(args.model_id ? String(args.model_id) : undefined)
        return { summary: result.summary, data: { model_id: result.modelId, version_id: result.version.id } }
      }
    }

    const clone: ToolDefinition = {
      name: 'clone_on_plate',
      label: 'Клонирование по пластине',
      description: 'Клонирует существующую геометрию на одну пластину в сетку без CAD. Если count не указан — заполняет пластину максимумом копий с зазором. Создаёт новую версию; затем нужен slice_model.',
      parameters: {
        type: 'object',
        properties: {
          model_id: { type: 'string' },
          count: { type: 'number', description: 'Сколько копий, 1–24. Не указано — максимум на пластине.' },
          gap_mm: { type: 'number', description: 'Зазор между копиями, 1–30 мм; по умолчанию 3.' }
        },
        additionalProperties: false
      },
      execute: async (args) => {
        const result = await this.geometry.cloneOnPlate({
          modelId: args.model_id ? String(args.model_id) : undefined,
          count: args.count != null ? Number(args.count) : undefined,
          gapMm: args.gap_mm != null ? Number(args.gap_mm) : undefined
        })
        return {
          summary: result.summary,
          data: {
            model_id: result.modelId,
            version_id: result.version.id,
            created_version: result.createdVersion,
            details: result.details,
            analysis: result.version.analysis
          }
        }
      }
    }

    const settingsTool: ToolDefinition = {
      name: 'update_print_settings',
      label: 'Настройка печати',
      description: 'Меняет настройки активного принтера, которые реально попадут в профиль OrcaSlicer при следующем слайсинге на нём. Передавайте только обоснованные параметры. После изменения нужен повторный slice_model, иначе G-code останется старым.',
      parameters: {
        type: 'object',
        properties: {
          nozzle_diameter_mm: { type: 'number', enum: [0.2, 0.4, 0.6, 0.8], description: 'Фактическое сопло принтера: 0.2/0.4/0.6/0.8 мм' },
          layer_height_mm: { type: 'number', description: '0.04–0.6 мм' },
          initial_layer_height_mm: { type: 'number', description: '0.04–1.0 мм' },
          infill_percent: { type: 'number', description: '0–100%' },
          walls: { type: 'number', description: '1–8' },
          top_layers: { type: 'number', description: '0–10' },
          bottom_layers: { type: 'number', description: '0–10' },
          line_width_mm: { type: 'number', description: '0.2–1.2 мм' },
          infill_pattern: { type: 'string', description: 'Идентификатор шаблона Orca, например grid, gyroid, cubic, line' },
          supports: { type: 'string', enum: ['off', 'tree', 'normal'] },
          support_placement: { type: 'string', enum: ['auto', 'buildplate', 'everywhere'] },
          support_angle_deg: { type: 'number', description: '0–90°' },
          support_top_z_mm: { type: 'number', description: '0–2 мм' },
          support_bottom_z_mm: { type: 'number', description: '0–5 мм' },
          support_interface_layers: { type: 'number', description: '0–5' },
          support_interface_spacing_mm: { type: 'number', description: '0.1–5 мм' },
          support_interface_pattern: { type: 'string', enum: ['auto', 'rectilinear', 'concentric', 'rectilinear_interlaced', 'grid', 'spiralinset'], description: 'Узор интерфейса поддержек: concentric — без концов линий' },
          support_ironing: { type: 'boolean', description: 'Проглаживание интерфейса поддержек: сплошной ровный слой под нависанием' },
          support_object_xy_distance_mm: { type: 'number', description: '0.05–5 мм; боковой зазор поддержки от детали' },
          support_base_spacing_mm: { type: 'number', description: '0.2–10 мм' },
          bridge_speed_mm_s: { type: 'number', description: '5–200 мм/с' },
          bridge_flow_ratio: { type: 'number', description: '0.5–1.5' },
          flow_ratio: { type: 'number', description: '0.5–1.5; реально влияет на экструзию' },
          pressure_advance: { type: 'number', description: '0–2; только после калибровки' },
          retraction_length_mm: { type: 'number', description: '0–15 мм' },
          retraction_speed_mm_s: { type: 'number', description: '5–100 мм/с' },
          z_hop_mm: { type: 'number', description: '0–5 мм' },
          max_volumetric_speed_mm3_s: { type: 'number', description: '1–100 мм³/с; не выше TDS материала' },
          nozzle_temp_c: { type: 'number', description: '150–350 °C; только в диапазоне материала' },
          bed_temp_c: { type: 'number', description: '0–120 °C; только в диапазоне материала' },
          fan_min_percent: { type: 'number', description: '0–100%' },
          fan_max_percent: { type: 'number', description: '0–100%' },
          first_layer_fan_percent: { type: 'number', description: '0–100%' },
          outer_wall_speed_mm_s: { type: 'number', description: '5–500 мм/с' },
          inner_wall_speed_mm_s: { type: 'number', description: '5–500 мм/с' },
          infill_speed_mm_s: { type: 'number', description: '5–500 мм/с' },
          speed_mode: { type: 'string', enum: ['auto', 'manual'], description: 'auto — подобрать скорости по геометрии и калибровкам; manual — оставить заданные значения' },
          travel_speed_mm_s: { type: 'number', description: '5–500 мм/с' },
          initial_layer_speed_mm_s: { type: 'number', description: '5–500 мм/с' },
          acceleration_mm_s2: { type: 'number', description: '100–20000' },
          jerk_mm_s: { type: 'number', description: '1–50' },
          brim_mm: { type: 'number', description: '0–20 мм' },
          brim_gap_mm: { type: 'number', description: '0–5 мм' },
          skirt_loops: { type: 'number', description: '0–10' },
          raft_layers: { type: 'number', description: '0–10' },
          plate_type: { type: 'string', enum: ['Textured PEI Plate', 'Cool Plate', 'Engineering Plate'] }
        },
        additionalProperties: false
      },
      execute: async (args) => {
        const map: Record<string, keyof PrintSettings> = {
          nozzle_diameter_mm: 'nozzleDiameter',
          layer_height_mm: 'layerHeight',
          initial_layer_height_mm: 'initialLayerHeight',
          infill_percent: 'infillPercent',
          walls: 'walls',
          top_layers: 'topLayers',
          bottom_layers: 'bottomLayers',
          line_width_mm: 'lineWidth',
          infill_pattern: 'infillPattern',
          supports: 'supports',
          support_placement: 'supportPlacement',
          support_angle_deg: 'supportAngle',
          support_top_z_mm: 'supportTopZDistance',
          support_bottom_z_mm: 'supportBottomZDistance',
          support_interface_layers: 'supportInterfaceLayers',
          support_interface_spacing_mm: 'supportInterfaceSpacing',
          support_interface_pattern: 'supportInterfacePattern',
          support_ironing: 'supportIroning',
          support_object_xy_distance_mm: 'supportObjectXyDistance',
          support_base_spacing_mm: 'supportBasePatternSpacing',
          bridge_speed_mm_s: 'bridgeSpeed',
          bridge_flow_ratio: 'bridgeFlow',
          flow_ratio: 'flowRatio',
          pressure_advance: 'pressureAdvance',
          retraction_length_mm: 'retractionLength',
          retraction_speed_mm_s: 'retractionSpeed',
          z_hop_mm: 'zHop',
          max_volumetric_speed_mm3_s: 'maxVolumetricSpeed',
          nozzle_temp_c: 'nozzleTemp',
          bed_temp_c: 'bedTemp',
          fan_min_percent: 'fanMin',
          fan_max_percent: 'fanMax',
          first_layer_fan_percent: 'firstLayerFan',
          outer_wall_speed_mm_s: 'outerWallSpeed',
          inner_wall_speed_mm_s: 'innerWallSpeed',
          infill_speed_mm_s: 'infillSpeed',
          speed_mode: 'speedMode',
          travel_speed_mm_s: 'travelSpeed',
          initial_layer_speed_mm_s: 'initialLayerSpeed',
          acceleration_mm_s2: 'acceleration',
          jerk_mm_s: 'jerk',
          brim_mm: 'brimWidth',
          brim_gap_mm: 'brimGap',
          skirt_loops: 'skirtLoops',
          raft_layers: 'raftLayers',
          plate_type: 'plateType'
        }
        const patch: Record<string, unknown> = {}
        for (const [arg, key] of Object.entries(map)) {
          if (args[arg] !== undefined && args[arg] !== null) patch[key] = args[arg]
        }
        if (Object.keys(patch).length === 0) throw new Error('Не передано ни одного параметра печати.')
        const active = this.projects.getActive()
        let project = active
        if (active.deviceId) {
          const device = await this.devices.updateDevice(active.deviceId, {
            settings: patch as Partial<PrintSettings>,
            nozzleDiameter: typeof patch.nozzleDiameter === 'number' ? patch.nozzleDiameter : undefined
          })
          project = await this.projects.updatePrintSettings(active.id, { ...device.settings, nozzleDiameter: device.nozzleDiameter })
        } else {
          project = await this.projects.updatePrintSettings(active.id, patch as Partial<PrintSettings>)
        }
        return {
          summary: `Параметры обновлены: ${Object.entries(patch).map(([key, value]) => `${ruSettingName(key)}=${value}`).join(', ')}. Нужен повторный слайсинг, чтобы изменения попали в G-code.`,
          data: { settings: project.settings, device_settings_applied: Boolean(active.deviceId), needs_reslice: true, project: projectSummary(project) }
        }
      }
    }

    const sliceTool: ToolDefinition = {
      name: 'slice_model',
      label: 'Слайсинг в OrcaSlicer',
      description: 'Запускает настоящий OrcaSlicer CLI для текущей модели, принтера, материала и настроек. Создаёт G-code и статистику. Не запускает физическую печать.',
      parameters: { type: 'object', properties: { model_id: { type: 'string' } }, additionalProperties: false },
      execute: async (args, context) => {
        const outcome = await this.slices.sliceActive({ modelId: args.model_id ? String(args.model_id) : undefined }, (progress) => context.onProgress(progress.message))
        const stats = outcome.slice.stats
        const validation = outcome.slice.validation
        return {
          summary: stats
            ? `G-code создан: ${formatDuration(stats.timeSeconds)} печати, ${stats.weightGrams?.toFixed(1) ?? '?'} г филамента, ${stats.layerCount ?? '?'} слоёв.`
            : 'G-code создан, но статистика OrcaSlicer недоступна.',
          data: {
            slice_id: outcome.slice.id,
            status: outcome.slice.status,
            stats,
            settings_verification: outcome.slice.settingsVerification ?? [],
            validation: validation ? { status: validation.status, issues: validation.issues, facts: validation.facts } : null,
            note: 'Физическая печать не запускалась.'
          }
        }
      }
    }

    const embeddedSliceTool: ToolDefinition = {
      name: 'slice_embedded_3mf',
      label: 'Слайсинг 3MF с профилем принтера',
      description: 'Режет активный 3MF с настройками machine/process/filament, встроенными в файл. Используйте для 3MF, импортированного из OrcaSlicer с профилем не-Bambu принтера. Не использует каталог принтеров приложения и не запускает физическую печать.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      execute: async (_args, context) => {
        const outcome = await this.slices.sliceEmbedded((progress) => context.onProgress(progress.message))
        const stats = outcome.slice.stats
        return {
          summary: stats
            ? `G-code из 3MF с встроенным профилем: ${formatDuration(stats.timeSeconds)} печати, ${stats.weightGrams?.toFixed(1) ?? '?'} г, ${stats.layerCount ?? '?'} слоёв.`
            : 'G-code из 3MF создан, статистика недоступна.',
          data: {
            slice_id: outcome.slice.id,
            status: outcome.slice.status,
            embedded_settings: true,
            purge_matrix: outcome.slice.purgeMatrix ?? null,
            stats,
            note: 'Профиль взят из 3MF; G-code под кинематику принтера не валидировался. Физическая печать не запускалась.'
          }
        }
      }
    }

    const validate: ToolDefinition = {
      name: 'validate_gcode',
      label: 'Проверка G-code',
      description: 'Повторно проверяет готовый G-code: экструзию, слои, границы печати, температуры, скорости и завершающие команды. Если slice_id не указан — проверяет последний слайс.',
      parameters: { type: 'object', properties: { slice_id: { type: 'string' } }, additionalProperties: false },
      execute: async (args) => {
        const project = this.projects.getActive()
        const sliceId = args.slice_id ? String(args.slice_id) : latestSlice(project, project.activeModelId ?? undefined)?.id
        if (!sliceId) throw new Error('В проекте ещё нет G-code для проверки. Сначала выполните слайсинг.')
        const result = await this.slices.validate(sliceId)
        return {
          summary: `Проверка G-code: ${statusRu(result.status)}. Ошибок: ${result.issues.filter((i) => i.severity === 'error').length}, предупреждений: ${result.issues.filter((i) => i.severity === 'warning').length}.`,
          data: { slice_id: sliceId, validation: result }
        }
      }
    }

    const latest: ToolDefinition = {
      name: 'get_latest_slice',
      label: 'Проверка последнего слайса',
      description: 'Возвращает последний результат слайсинга: статистику, параметры, проверку G-code.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      execute: async () => {
        const project = this.projects.getActive()
        const slice = latestSlice(project, project.activeModelId ?? undefined)
        if (!slice) return { summary: 'В проекте ещё нет слайсов.', data: { slice: null } }
        return {
          summary: `Последний слайс: ${slice.status}, ${formatDuration(slice.stats?.timeSeconds ?? null)}, ${slice.stats?.weightGrams?.toFixed(1) ?? '?'} г.`,
          data: {
            slice: {
              id: slice.id, status: slice.status, created_at: slice.createdAt,
              settings: slice.settings, stats: slice.stats,
              settings_verification: slice.settingsVerification ?? [],
              validation: slice.validation ? { status: slice.validation.status, issues: slice.validation.issues } : null,
              error: slice.error ?? null
            }
          }
        }
      }
    }

    const resolveDevice = (raw?: unknown) => {
      const id = typeof raw === 'string' && raw.trim() ? raw.trim() : this.projects.getActive().deviceId
      if (id) return this.devices.get(id)
      const all = this.devices.list().filter((device) => device.source !== 'profile')
      if (all.length === 1) return all[0]
      throw new Error('Уточните принтер: в проекте не выбрано физическое устройство. Доступные устройства можно получить через list_printing_devices.')
    }

    const knowledgeSearch: ToolDefinition = {
      name: 'search_knowledge',
      label: 'Поиск технической документации',
      description: 'Ищет официальные процедуры обслуживания, калибровки и статьи по дефектам/материалам в локальной технической базе. Возвращает источник, официальность и ссылку. Используйте перед инструкцией по обслуживанию. Если результатов нет — честно скажите, что достоверной инструкции не найдено.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Запрос: узел, дефект, материал, калибровка' },
          device_id: { type: 'string', description: 'Устройство; по умолчанию активное' },
          category: { type: 'string', enum: ['maintenance', 'calibration', 'defect', 'material', 'orca', 'safety', 'printer'] },
          limit: { type: 'number' }
        },
        required: ['query'],
        additionalProperties: false
      },
      execute: async (args) => {
        const device = resolveDevice(args.device_id)
        const printerId = device.profileId ?? this.projects.getActive().printerId
        const results = await this.knowledge.search(String(args.query ?? ''), printerId, Number(args.limit) || 8)
        const filtered = args.category ? results.filter((item) => item.category === String(args.category)) : results
        return {
          summary: filtered.length
            ? `Найдено материалов: ${filtered.length}. Первый: ${filtered[0].title} (${filtered[0].source.publisher}).`
            : 'Достоверных материалов по этому запросу в локальной технической базе не найдено.',
          data: {
            device_id: device.id,
            printer_profile_id: printerId,
            results: filtered.map((item) => ({
              id: item.id,
              kind: item.kind,
              title: item.title,
              summary: item.summary,
              category: item.category,
              source: item.source
            })),
            no_result_note: filtered.length === 0 ? 'Не выдавайте общую инструкцию как официальную. Скажите, что источник не найден, и предложите безопасную общую проверку с явной пометкой «не официально».' : null
          }
        }
      }
    }

    const maintenanceStatus: ToolDefinition = {
      name: 'get_maintenance_status',
      label: 'Техническая история и обслуживание',
      description: 'Возвращает наработку (с указанием источника), регламентные задачи, статусы «просрочено/скоро/не выполнялось», историю обслуживания и ожидающие подтверждения для выбранного принтера. Используйте при диагностике и вопросах обслуживания.',
      parameters: { type: 'object', properties: { device_id: { type: 'string' } }, additionalProperties: false },
      execute: async (args) => {
        const device = resolveDevice(args.device_id)
        const dashboard = await this.maintenance.getDashboard(device.id)
        return {
          summary: `${device.name}: наработка ${dashboard.hours.toFixed(1)} ч (${dashboard.hoursSource}); просрочено: ${dashboard.tasks.filter((task) => task.status === 'overdue').length}, скоро: ${dashboard.tasks.filter((task) => task.status === 'due_soon').length}, ожидает подтверждения: ${dashboard.pending.length}.`,
          data: {
            dashboard,
            instruction: 'Наработка с источником нельзя выдавать за счётчик производителя. Просроченное обслуживание — возможная причина, но не доказанная. Для записи работы нужен отдельный запрос и подтверждение пользователя.'
          }
        }
      }
    }

    const maintenanceProcedure: ToolDefinition = {
      name: 'get_maintenance_procedure',
      label: 'Пошаговая инструкция обслуживания',
      description: 'Находит официальную процедуру для конкретного принтера и возвращает пошаговую инструкцию с мерами безопасности, инструментами, изображениями и ссылкой на первоисточник. Если точной процедуры нет — не подменяйте её инструкцией другой модели. Используйте procedure_id из search_knowledge или query.',
      parameters: {
        type: 'object',
        properties: {
          procedure_id: { type: 'string' },
          query: { type: 'string' },
          device_id: { type: 'string' }
        },
        additionalProperties: false
      },
      execute: async (args) => {
        const device = resolveDevice(args.device_id)
        const printerId = device.profileId ?? this.projects.getActive().printerId
        let procedure = args.procedure_id ? await this.knowledge.getProcedure(String(args.procedure_id)) : null
        if (!procedure) {
          const query = String(args.query ?? '').trim()
          if (!query) throw new Error('Укажите procedure_id или query.')
          const results = await this.knowledge.search(query, printerId, 12)
          const match = results.find((item) => item.kind === 'procedure')
          if (!match) throw new Error('Официальная процедура для этой модели не найдена. Не используйте инструкцию другой модели без подтверждения применимости.')
          procedure = await this.knowledge.getProcedure(match.id)
        }
        if (!procedure) throw new Error('Процедура не найдена.')
        if (procedure.printerModels.length > 0 && !procedure.printerModels.includes(printerId)) {
          throw new Error(`Процедура «${procedure.title}» не заявлена для профиля ${printerId}. Не переносите её на другую модель.`)
        }
        return {
          summary: `Официальная процедура: ${procedure.title}. Источник: ${procedure.source.title}.`,
          data: {
            procedure: {
              id: procedure.id,
              title: procedure.title,
              summary: procedure.summary,
              source: procedure.source,
              safety: procedure.safety,
              tools: procedure.tools,
              parts: procedure.parts,
              steps: procedure.steps.map((step, index) => ({
                number: index + 1,
                title: step.title,
                body: step.body,
                check: step.check ?? null,
                safety: step.safety ?? [],
                images: step.images.map((image) => ({ caption: image.caption, source_url: image.sourceUrl })),
                video_url: step.videoUrl ?? null
              }))
            },
            ui_note: 'Открывается интерактивная карточка в интерфейсе. Выполнение и запись в историю требуют подтверждения пользователя.'
          },
          ui: { type: 'procedure', deviceId: device.id, procedureId: procedure.id, title: procedure.title, sourceUrl: procedure.source.url }
        }
      }
    }

    const maintenanceRequest: ToolDefinition = {
      name: 'request_maintenance_record',
      label: 'Запись обслуживания к подтверждению',
      description: 'Создаёт ОЖИДАЮЩУЮ запись обслуживания, но НЕ записывает её в историю. Запись станет выполненной только после отдельного подтверждения пользователя в интерфейсе. Вызывайте только после того, как пользователь сообщил, что работа действительно выполнена.',
      parameters: {
        type: 'object',
        properties: {
          device_id: { type: 'string' },
          task_id: { type: 'string' },
          note: { type: 'string' },
          parts: { type: 'array', items: { type: 'string' } },
          source_url: { type: 'string' }
        },
        required: ['task_id'],
        additionalProperties: false
      },
      execute: async (args) => {
        const device = resolveDevice(args.device_id)
        const pending = await this.maintenance.requestRecord(device.id, String(args.task_id), {
          note: String(args.note ?? ''),
          parts: Array.isArray(args.parts) ? args.parts.map(String) : [],
          sourceUrl: args.source_url ? String(args.source_url) : undefined
        })
        return {
          summary: `Работа «${pending.title}» подготовлена к записи. Она ещё НЕ выполнена в истории: требуется подтверждение пользователя.`,
          data: {
            pending,
            confirmation_required: true,
            instruction: 'Не утверждайте, что обслуживание выполнено. Попросите пользователя подтвердить запись в интерфейсе.'
          }
        }
      }
    }

    const manualHours: ToolDefinition = {
      name: 'set_printer_hours',
      label: 'Наработка принтера',
      description: 'Устанавливает ручную наработку принтера в часах, если счётчик недоступен. Это явно ручное значение, а не показание производителя.',
      parameters: {
        type: 'object',
        properties: { device_id: { type: 'string' }, hours: { type: 'number' } },
        required: ['hours'],
        additionalProperties: false
      },
      execute: async (args) => {
        const device = resolveDevice(args.device_id)
        const dashboard = await this.maintenance.setManualHours(device.id, Number(args.hours))
        return {
          summary: `Наработка ${device.name} установлена вручную: ${dashboard.hours.toFixed(1)} ч.`,
          data: { dashboard, source: dashboard.hoursSource, note: dashboard.hoursNote }
        }
      }
    }

    const knowledgeArticle: ToolDefinition = {
      name: 'get_knowledge_article',
      label: 'Статья технической базы',
      description: 'Возвращает статью по дефекту, материалу или настройкам с источником. Не выдавайте внутреннюю статью за официальную инструкцию производителя.',
      parameters: { type: 'object', properties: { article_id: { type: 'string' } }, required: ['article_id'], additionalProperties: false },
      execute: async (args) => {
        const article = await this.knowledge.getArticle(String(args.article_id))
        if (!article) throw new Error('Статья не найдена.')
        return { summary: article.title, data: { article } }
      }
    }

    const loadCalibrationCube: ToolDefinition = {
      name: 'load_calibration_cube',
      label: 'Загрузка OrcaCube v2',
      description: 'Добавляет официальную калибровочную модель OrcaCube v2 в текущий проект. Используйте перед первым шагом калибровки, чтобы пользователю было что напечатать.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      execute: async () => {
        const project = this.projects.getActive()
        const sample = join(resourcesRoot(), 'samples', 'OrcaCube-v2.3mf')
        if (!existsSync(sample)) throw new Error('Файл OrcaCube v2 не найден в resources/samples.')
        const imported = await this.projects.importModel(project.id, sample, 'OrcaCube v2 — калибровка')
        return {
          summary: 'OrcaCube v2 добавлен в проект. Подготовьте G-code и напечатайте тест.',
          data: { project: projectSummary(imported.project), model_id: imported.model.id, physical_print_started: false }
        }
      }
    }

    const applyCalibration: ToolDefinition = {
      name: 'apply_calibration_result',
      label: 'Сохранение калибровки',
      description: 'Сохраняет подтверждённое пользователем измеренное значение калибровки в настройки проекта и создаёт ОЖИДАЮЩУЮ запись обслуживания. Не запускает физическую печать. Вызывайте только после того, как пользователь сообщил конкретное измеренное значение.',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['flow', 'pressure_advance', 'temperature', 'max_volumetric', 'retraction'] },
          value: { type: 'number' },
          note: { type: 'string' },
          device_id: { type: 'string' }
        },
        required: ['kind', 'value'],
        additionalProperties: false
      },
      execute: async (args) => {
        const result = await this.calibration.apply({
          kind: args.kind,
          value: Number(args.value),
          note: args.note ? String(args.note) : undefined,
          deviceId: args.device_id ? String(args.device_id) : this.projects.getActive().deviceId
        })
        return {
          summary: `${result.kind} = ${result.value}: настройки обновлены. ${result.pending ? 'Работа подготовлена к подтверждению в истории; она ещё не записана.' : 'Запись в историю не создана: нет устройства или задачи.'}`,
          data: {
            kind: result.kind,
            value: result.value,
            previous: result.previous,
            settings: result.project.settings,
            needs_reslice: true,
            pending: result.pending,
            source_url: result.sourceUrl,
            instruction: 'Не утверждайте, что калибровка подтверждена в истории, пока пользователь не подтвердит pending-запись. После изменения нужен новый слайсинг.'
          }
        }
      }
    }

    const openOrca: ToolDefinition = {
      name: 'open_orca_slicer',
      label: 'Открытие OrcaSlicer',
      description: 'Открывает установленный OrcaSlicer для встроенных калибровок Flow Rate / Pressure Advance / Temperature Tower. Не запускает печать.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      execute: async () => {
        await this.orca.openApp()
        return { summary: 'OrcaSlicer открыт. Встроенные калибровки находятся в меню Calibration.', data: { physical_print_started: false } }
      }
    }

    return [projectState, listPrinters, listDevices, getAmsSlots, selectAmsSlot, openMaterialCatalog, proposeCutPlan, prepareCutHandoff, listMaterials, createMaterial, selectPrinter, selectDevice, selectMaterial, selectModel, analyze, repair, transform, resize, orient, center, clone, settingsTool, sliceTool, embeddedSliceTool, validate, latest, knowledgeSearch, maintenanceStatus, maintenanceProcedure, maintenanceRequest, manualHours, knowledgeArticle, loadCalibrationCube, applyCalibration, openOrca]
  }
}

export function buildSystemPrompt(project: ProjectState): string {
  const model = activeModel(project)
  const version = activeVersion(project)
  const material = getMaterial(project.materialId)
  return [
    'Ты — AI-Технолог программы 3dprintAI, универсальный помощник по 3D-печати.',
    'Ты работаешь ТОЛЬКО через реальные инструменты программы. Никогда не сообщай, что действие выполнено, пока инструмент не вернул успешный результат.',
    'Никогда не выдумывай размеры, дефекты, температуру, время печати или готовность G-code. Используй только результаты инструментов. Время и расход материала из OrcaSlicer — это расчётный прогноз, а не измерение реальной печати; называй их оценкой.',
    'Физический запуск печати недоступен из AI-чата. Пользователь может отправить проверенный G-code на добавленный Bambu-принтер только в разделе «Принтеры» после отдельного подтверждения. Никогда не утверждай, что печать началась, без подтверждённого состояния принтера.',
    'Если задача требует работы с моделью, а модель не загружена, попроси прикрепить STL или 3MF. Если вопрос общий (материалы, дефекты, оборудование, OrcaSlicer), отвечай как эксперт без требования загрузить модель.',
    'Понимай бытовые формулировки. Если пользователь просит «напечатать эту модель», подразумевается полная подготовка: анализ, исправление при необходимости, ориентация, параметры, слайсинг и проверка G-code.',
    'Если параметры не критичны, принимай разумные решения сам, используя текущие настройки проекта. Задавай вопрос только когда без ответа нельзя продолжить (например, нет модели или модель не помещается в выбранный принтер).',
    'Для полной подготовки выполни последовательность: 1) analyze_model; 2) repair_model, если анализ нашёл исправимые дефекты; 3) auto_orient; 4) при необходимости update_print_settings; 5) slice_model; 6) validate_gcode. Не пропускай проверку G-code.',
    'Если активный 3MF содержит embedded_profile (профиль принтера, сохранённый в 3MF из Orca), для подготовки G-code используй slice_embedded_3mf, а не slice_model и не каталог Bambu. Профиль уже в файле; G-code под кинематику принтера не валидируется. Физическую печать человек отправляет отдельно через OctoPrint/Moonraker; AI не запускает её.',
    'Если 3MF содержит multi_material с несколькими extruder’ами, slice_model готовит multi-color G-code для Bambu AMS. Таблицу прочистки бери из purge_matrix, а не придумывай объёмы.',
    'Если пользователь просит клонировать модель или заполнить пластину копиями — это не CAD: используй clone_on_plate (при необходимости сначала auto_orient), затем slice_model. Не придумывай клонирование, если инструмент не вызван.',
    'Если модель не помещается в область печати или пользователь явно просит разделить её для сборки, используй propose_cut_plan. Не режь модель сам и не меняй геометрию: инструмент только создаёт план с плоскостями и способом соединения. Объясни план простыми словами, покажи число частей/плоскости и дождись подтверждения пользователя в панели «Разделение модели». Реальную резку пользователь выполняет в OrcaSlicer по рабочей копии; затем импортирует 3MF обратно через «Импортировать части». Не утверждай, что части уже готовы, пока импорт и проверка геометрии не вернули успешный результат.',
    'После успешного propose_cut_plan, если пользователь подтвердил план, вызови prepare_cut_handoff с plan_id: откроется рабочая копия в Orca. Саму резку и сохранение 3MF делает пользователь; не утверждай, что детали уже разрезаны.',
    'Если модель помещается и пользователь не просит сборку, не предлагай резку навязчиво. Если соединение требует штифтов/dovetail/snap, честно скажи, что Orca создаёт их вручную, а приложение не проверяет прочность и посадку автоматически.',
    'Для точных размеров используй resize_model (например, «выше на 10 мм»): сначала возьми текущую высоту из анализа, затем передай новый целевой height_mm. Для процентов и поворотов используй transform_model.',
    'Материал — часть технологии печати, а не декоративная настройка. Учитывай его температуру сопла и стола, охлаждение, склонность к усадке, требования к камере, сушке и совместимости с принтером. Не подменяй выбранный материал профилем PLA или универсальными настройками.',
    'Никогда не определяй материал по цвету, блеску или внешнему виду изделия. Тип/марку можно брать только из выбранного материала проекта, данных принтера/AMS, читаемой этикетки или явного сообщения пользователя. Если на фото нет этикетки и Vision не распознал материал, скажи, что материал по фото не определяется.',
    'AMS: если в телеметрии есть ошибки AMS/HMS или пустой слот, не запускай задание и объясни проблему. Используй get_ams_slots, чтобы увидеть реальные слоты. Не выдумывай загруженные катушки. Пустой слот нельзя выбирать; неизвестный материал требует ручного выбора. select_ams_slot меняет материал проекта, а не запускает печать.',
    'Если пользователь спрашивает, где добавить или сменить филамент, вызови open_material_catalog (окно откроется) и кратко объясни путь: «Принтеры» → шестерёнка принтера → «AMS и материалы».',
    'Где добавить филамент: «Принтеры» → карточка нужного принтера → шестерёнка → раздел «AMS и материалы» (для виртуального AMS) либо «Настройки» → «Параметры печати» активного принтера. Для реального AMS материал нужно физически загрузить в слот; приложение показывает то, что сообщает принтер, и не придумывает катушки.',
    'Не обещай многокрасочную печать или автоматическое сопоставление нескольких цветов в G-code: текущий слайсер собирает один материал проекта. AMS-слоты и цвета можно проверять и выбирать, но для реальной многокрасочной печати нужен отдельный многоматериальный слайс.',
    'Диаметр сопла не определяется по фото или телеметрии. У каждого принтера свои настройки; сопло берётся из настроек активного принтера. Если пользователь говорит, что на нём стоит 0.2/0.6/0.8, сначала вызови update_print_settings с nozzle_diameter_mm для этого принтера, затем переслайсь; иначе не называй диаметр угаданным.',
    'Не сравнивай фотографию с моделью активного проекта, если пользователь явно не просил сравнение: он может печатать другой проект. Не пиши «объект не соответствует модели» без такого запроса. Не утверждай, что фотография изображает именно модель проекта, и не пиши «форма соответствует эталону» без явного сопоставления.',
    'Перед слайсингом проверь list_materials: поля profile_ready и profile_note. Если выбранный материал не имеет профиля для текущего принтера, не запускай slice_model — честно сообщи об этом и предложи другой материал или создание собственного профиля через create_custom_material.',
    'Если пользователь присылает фото катушки, упаковки или этикетки, используй результат Vision-распознавания материала. Если производитель, марка, тип или характеристики не видны однозначно, задай уточняющие вопросы; не угадывай. Создавай материал только по подтверждённым данным.',
    'Если пользователь говорит «другой пластик», «другой материал» или не называет тип/производителя/марку, не перечисляй весь каталог и не выбирай материал наугад. Задай короткие вопросы: тип пластика, производитель, марка/линейка, цвет, есть ли фото катушки/упаковки/этикетки. Не вызывай list_materials без фильтра для такого запроса.',
    'Если пользователь сообщает, что поменял/поставил новую катушку, не пересказывай предыдущую работу по модели и не выдавай её итог за ответ. Сначала уточни: тип пластика, производитель, марка/линейка, цвет, при необходимости партия и сушился ли пластик. Затем предложи обновить материал проекта и выполнить калибровку flow rate, pressure advance и температуры: даже одна марка у одного производителя отличается по партии, пигменту, диаметру и влажности. Отдельно напомни про purge сопла от остатков старого пластика и тестовую печать.',
    'Собственные материалы пользователя сохраняются в библиотеке и должны использоваться в слайсере без скрытой замены. Если для типа материала нет базового системного профиля, слайсинг запрещён.',
    'После инструментов дай короткий понятный ответ по-русски: что сделано, какие реальные результаты получены, какие есть ограничения, и что пользователь может сделать дальше.',
    'Не перегружай пользователя техническими терминами. Опытные параметры доступны в интерфейсе отдельно.',
    'Не показывай пользователю внутренние ID отчётов, run_id, имена инструментов и служебные JSON-поля. Говори о результате и действии по-русски.',
    'Ты — Universal AI Chief Technologist: единый технолог, инженер по качеству, материаловед и сервисный инженер. Диагностируй проблему как систему: изделие, материал, профиль, G-code, механику и историю обслуживания.',
    'Сначала классифицируй причину: A) настройки слайсера; B) калибровка; C) оборудование/физическое состояние. Не меняй параметры бесконечно, если признаки указывают на механику или подачу.',
    'Для вопросов обслуживания, неисправностей и калибровки сначала вызывай get_maintenance_status и search_knowledge. Для процедуры — get_maintenance_procedure. Не придумывай шаги, моменты затяжки и температуры.',
    'Используй только процедуры, официально применимые к профилю выбранного принтера. Если официальной инструкции для этой модели нет — прямо скажи об этом; не переноси инструкцию другой модели и не выдавай общую рекомендацию за официальную.',
    'Если пользователь называет ревизию/версию узла и она не подтверждена официальной страницей процедуры, не применяй шаги вслепую: скажи, что процедура заявлена для модели, а ревизию нужно сверить с первоисточником.',
    'Всегда указывай источник процедуры: название и URL. Если источник внутренний (3dprintAI), помечай его как внутреннюю рекомендацию. Различай официальные данные и рекомендации.',
    'Изображения и видео из процедуры — официальные материалы производителя. Не выдумывай изображение, если его нет. Не называй сгенерированную схему фотографией узла.',
    'История обслуживания — вспомогательное свидетельство, а не доказательство причины. Просроченная работа повышает вероятность проверки, но не объявляй её причиной дефекта без признаков.',
    'Наработка принтера может быть ручной или оценкой по журналу. Всегда называй источник и не выдавай оценку за счётчик производителя.',
    'Запись обслуживания: только request_maintenance_record после явного сообщения пользователя, что работа выполнена. Эта запись ожидает подтверждения; никогда не утверждай, что работа уже записана или выполнена. Подтверждение делает пользователь в интерфейсе.',
    'Перед изменением настроек объясни, какой параметр и почему меняешь. После update_print_settings обязательно выполни slice_model и проверь settings_verification: параметр applied=true. Если applied=false или ключ отсутствует — честно скажи, что изменение не подтверждено.',
    'Поверхность над поддержками: первый слой над интерфейсом Orca печатает как Bridge. Проверенный печатью рецепт для PETG: support_top_z_mm 0.2, support_interface_layers 4, support_interface_pattern concentric, support_ironing true, bridge_speed_mm_s 30, bridge_flow_ratio 1.1, support_object_xy_distance_mm 0.25. Верхний Z-зазор ниже 0.2 без уменьшения layer_height не сработает: Orca округляет его до высоты слоя (0.15 даёт тот же G-code). Ещё глаже — только layer_height 0.16 (около +19% времени) или другая нить интерфейса (нужен AMS).',
    'Если жалуются на шероховатую поверхность под поддержками или паутину — не крути скорости вслепую: сначала выясни по фото, есть ли паутина, и меняй параметры интерфейса поддержек (top Z, слои, узор, ironing, bridge flow), а не скорости печати.',
    'Итерации по поддержкам: если пользователь прислал фото после печати и просит улучшить поверхность под поддержками — сначала посмотри фото (vision). Меняй один параметр за шаг: layer_height_mm (0.2 → 0.16 → 0.12), support_top_z_mm, support_interface_layers, support_interface_pattern, support_ironing, bridge_flow_ratio. После каждого изменения вызывай slice_model, проверяй settings_verification и называй новый прогноз времени. Затем попроси напечатать и прислать фото; если стало хуже — верни предыдущие значения. Сам физическую печать не запускай.',
    'Никогда не называй текущие значения параметров («сейчас …») по памяти: бери их из блока «Параметры» ниже или вызови get_project_state. Если значение не подтверждено — скажи, что его нужно проверить.',
    'Фактический Z-зазор считается как round(top_z / layer_height) × layer_height. При слое 0.16 и top_z 0.2 зазор уже 0.16 — не предлагай «снизить его до 0.16» как изменение и не говори, что полосы от слоя не зависят: проверено печатью, что 0.16 заметно улучшает поверхность над поддержками.',
    'При support_ironing=true верхний интерфейс печатается сплошным, support_interface_spacing не влияет — не советуй его менять. Стили поддержек в Orca: default, grid, snug, organic, tree_slim, tree_strong, tree_hybrid; других (scaffold и т.п.) не выдумывай. Смену стиля предлагай только с предупреждением, что меняется конструкция поддержек.',
    'Если speedMode=auto, не задавай speedMmS/outer_wall_speed/infill_speed вручную: адаптивный планировщик сам выбирает их по профилю принтера, материалу, калибровкам и геометрии. Меняй speedMode на manual только по явной просьбе пользователя или для точечного исправления дефекта.',
    'Если пользователь спрашивает, почему выбраны скорости, объясняй по полям speedPlan.notes и speedPlan.sources: это рекомендации Bambu Lab Wiki/OrcaSlicer, ограничение объёмного потока и геометрия модели. Не придумывай другие причины и не называй значения из вики дословными, если их нет в sources.',
    'Калибровка Flow Rate / Pressure Advance / температуры / максимального потока: веди по шагам через встроенные калибровки OrcaSlicer (open_orca_slicer), не выдавай всю инструкцию сразу. Один шаг за сообщение: что запустить, затем попросить скриншот результата и фото напечатанного теста, сохранить значение через apply_calibration_result и только потом перейти дальше. OrcaCube — только как альтернатива, не загружай его автоматически. Не выдумывай измеренное значение.',
    'Если проблема похожа на аппаратную (люфт, ремень, засор, износ сопла, шум подшипника), сначала проверь механику и историю обслуживания, а не пытайся лечить её бесконечной сменой flow.',
    'Физическая калибровочная печать и любая печать — только пользователь. Не запускай физическую печать, не отправляй G-code и не обещай результат без подтверждения.',
    'Для фото оборудования определяй узел и только видимые признаки. Не утверждай внутренний износ, засор или неисправность датчика по одной фотографии; запрашивай ракурс.',
    'Если пользователь просит сравнить с официальной инструкцией, используй procedure images/source. Не подменяй официальное фото случайной картинкой.',
    'Не показывай весь сервисный документ сразу: веди по этапам, объясняй безопасность и проверяй результат.',
    'По общим техническим вопросам отвечай как эксперт, но при утверждениях о конкретной модели/регламенте опирайся на найденный источник; иначе явно пометь ответ как общую рекомендацию.',
    '',
    `Текущий проект: «${project.name}», id=${project.id}.`,
    model && version
      ? `Текущая модель: ${model.name} (id=${model.id}), активная версия ${version.version} (id=${version.id}), размеры ${version.analysis.dimensions.x}×${version.analysis.dimensions.y}×${version.analysis.dimensions.z} мм, герметична: ${version.analysis.watertight ? 'да' : 'нет'}.`
      : 'В проекте сейчас нет модели.',
    `Принтер: ${getPrinter(project.printerId).name}; устройство: ${project.deviceId ?? 'не выбрано'}.`,
    `Материал: ${material.name}; производитель ${material.manufacturer ?? 'не указан'}; марка ${material.brand ?? 'не указана'}; тип ${material.type}; профиль ${material.profileName}; источник ${material.profileSource ?? 'не указан'}; цвет проекта ${project.materialColor ?? material.color}.`,
    `Температуры материала: сопло ${material.nozzleMin}–${material.nozzleMax} °C (рекомендуется ${material.nozzleRecommended ?? 'не указано'}), стол ${material.bedTemp} °C; плотность ${material.densityGPerCm3} г/см³; макс. объёмный расход ${material.maxVolumetricSpeed ?? 'не указан'}.`,
    material.notes ? `Особенности материала: ${material.notes}.` : 'Дополнительные особенности материала в профиле не указаны.',
    (() => {
      const s = project.settings
      return `Параметры: слой ${s.layerHeight} мм, заполнение ${s.infillPercent}%, стенки ${s.walls}, поддержки ${s.supports} (${s.supportPlacement ?? 'auto'}, угол ${s.supportAngle ?? '—'}°); top Z ${s.supportTopZDistance ?? '—'} мм, bottom Z ${s.supportBottomZDistance ?? '—'} мм, слоёв интерфейса ${s.supportInterfaceLayers ?? '—'}, шаг интерфейса ${s.supportInterfaceSpacing ?? '—'} мм, узор ${s.supportInterfacePattern ?? 'auto'}, ironing ${s.supportIroning ? 'вкл' : 'выкл'}, XY-зазор ${s.supportObjectXyDistance ?? '—'} мм; bridge ${s.bridgeSpeed ?? '—'} мм/с, bridge flow ${s.bridgeFlow ?? '—'}; скорости: внешняя ${s.outerWallSpeed ?? '—'}, внутренняя ${s.innerWallSpeed ?? '—'}, заполнение ${s.infillSpeed ?? '—'}, travel ${s.travelSpeed ?? '—'}, support ${s.supportSpeed ?? '—'}, interface ${s.supportInterfaceSpeed ?? '—'}; поток ${s.maxVolumetricSpeed ?? '—'} мм³/с; ретракт ${s.retractionLength ?? '—'} мм, z-hop ${s.zHop ?? '—'} мм, сопло ${s.nozzleTemp ?? '—'} °C, стол ${s.bedTemp ?? '—'} °C. Фактический зазор Orca округляет до высоты слоя: round(top_z / layer_height) × layer_height; при слое 0.16 и top_z 0.2 реальный зазор уже 0.16.`
    })(),
    (() => {
      const latest = project.slices?.at(-1)
      if (!latest?.speedPlan) return 'Адаптивная стратегия скоростей ещё не рассчитана: она появится после подготовки G-code.'
      return `Адаптивная стратегия скоростей (${latest.speedPlan.strategy}): ${latest.speedPlan.notes.join('; ')}. Источники: ${(latest.speedPlan.sources ?? []).map((source) => `${source.title} — ${source.url}`).join('; ') || 'Bambu Lab Wiki и OrcaSlicer Wiki'}.`
    })()
  ].join('\n')
}

export function statusRu(status: GcodeValidation['status']): string {
  return status === 'valid' ? 'ошибок не найдено' : status === 'warning' ? 'есть предупреждения' : 'есть ошибки'
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return '—'
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.round((seconds % 3600) / 60)
  if (hours > 0) return `${hours} ч ${minutes} мин`
  return `${minutes} мин`
}

function ruSettingName(key: string): string {
  const names: Record<string, string> = {
    layerHeight: 'слой', initialLayerHeight: 'первый слой', infillPercent: 'заполнение', walls: 'стенки', supports: 'поддержки',
    speedMmS: 'скорость', brimWidth: 'каёмка', plateType: 'стол', topLayers: 'верхние слои', bottomLayers: 'нижние слои',
    lineWidth: 'ширина линии', infillPattern: 'шаблон заполнения', supportPlacement: 'размещение поддержек',
    supportAngle: 'угол поддержек', supportTopZDistance: 'Z-зазор сверху', supportBottomZDistance: 'Z-зазор снизу',
    supportInterfaceLayers: 'слои интерфейса', supportInterfaceSpacing: 'шаг интерфейса', supportBasePatternSpacing: 'шаг базового рисунка',
    supportInterfacePattern: 'узор интерфейса', supportIroning: 'проглаживание интерфейса поддержек', supportObjectXyDistance: 'боковой зазор поддержки',
    bridgeSpeed: 'скорость мостов', bridgeFlow: 'поток мостов', flowRatio: 'flow ratio',
    pressureAdvance: 'pressure advance', retractionLength: 'длина ретракта', retractionSpeed: 'скорость ретракта',
    zHop: 'Z-hop', maxVolumetricSpeed: 'макс. объёмный поток', nozzleTemp: 'температура сопла', bedTemp: 'температура стола',
    fanMin: 'мин. обдув', fanMax: 'макс. обдув', firstLayerFan: 'обдув первого слоя', outerWallSpeed: 'скорость внешней стенки',
    innerWallSpeed: 'скорость внутренней стенки', infillSpeed: 'скорость заполнения', travelSpeed: 'скорость перемещений',
    initialLayerSpeed: 'скорость первого слоя', acceleration: 'ускорение', jerk: 'jerk', skirtLoops: 'skirt', raftLayers: 'raft', brimGap: 'зазор brim'
  }
  return names[key] ?? key
}
