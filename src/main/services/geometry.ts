import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { ModelVersion, ProjectState } from '../../shared/types'
import { getPrinter } from './catalog'
import { analyzeMesh, autoOrient, boundsOfPositions, repairMesh, sha256Buffer, transformMesh } from './mesh'
import { activeModel, activeVersion, type ProjectService } from './projects'
import { applyAffineTo3MF } from './threeMF'

/**
 * Fit a row-vector 3x4 affine matrix mapping `from` triangle positions to `to`.
 * Returns null when the point sets do not describe a clean affine transform.
 */
function fitAffine(from: Float32Array, to: Float32Array): number[] | null {
  if (from.length !== to.length || from.length < 12) return null
  const count = from.length / 3
  const step = Math.max(1, Math.floor(count / 5000))
  const ata = Array.from({ length: 4 }, () => new Array<number>(4).fill(0))
  const atb = Array.from({ length: 4 }, () => new Array<number>(3).fill(0))
  for (let i = 0; i < count; i += step) {
    const row = [from[i * 3], from[i * 3 + 1], from[i * 3 + 2], 1]
    for (let a = 0; a < 4; a++) {
      for (let b = 0; b < 4; b++) ata[a][b] += row[a] * row[b]
      for (let c = 0; c < 3; c++) atb[a][c] += row[a] * to[i * 3 + c]
    }
  }
  const aug = ata.map((row, index) => [...row, ...atb[index]])
  for (let col = 0; col < 4; col++) {
    let pivot = col
    for (let r = col + 1; r < 4; r++) if (Math.abs(aug[r][col]) > Math.abs(aug[pivot][col])) pivot = r
    if (Math.abs(aug[pivot][col]) < 1e-12) return null
    if (pivot !== col) [aug[pivot], aug[col]] = [aug[col], aug[pivot]]
    const div = aug[col][col]
    for (let c = col; c < 7; c++) aug[col][c] /= div
    for (let r = 0; r < 4; r++) {
      if (r === col) continue
      const factor = aug[r][col]
      if (factor === 0) continue
      for (let c = col; c < 7; c++) aug[r][c] -= factor * aug[col][c]
    }
  }
  const matrix = new Array<number>(12).fill(0)
  for (let a = 0; a < 4; a++) for (let c = 0; c < 3; c++) matrix[a * 3 + c] = aug[a][4 + c]
  let maxError = 0
  const verifyStep = Math.max(1, Math.floor(count / 500))
  for (let i = 0; i < count; i += verifyStep) {
    const x = from[i * 3], y = from[i * 3 + 1], z = from[i * 3 + 2]
    const px = x * matrix[0] + y * matrix[3] + z * matrix[6] + matrix[9]
    const py = x * matrix[1] + y * matrix[4] + z * matrix[7] + matrix[10]
    const pz = x * matrix[2] + y * matrix[5] + z * matrix[8] + matrix[11]
    maxError = Math.max(maxError, Math.abs(px - to[i * 3]), Math.abs(py - to[i * 3 + 1]), Math.abs(pz - to[i * 3 + 2]))
  }
  return maxError < 0.05 ? matrix : null
}

export interface GeometryOperationResult {
  project: ProjectState
  modelId: string
  version: ModelVersion
  createdVersion: boolean
  summary: string
  details: Record<string, unknown>
}

export class GeometryService {
  constructor(private readonly projects: ProjectService) {}

  async positions(projectId: string, modelId?: string, versionId?: string): Promise<Float32Array> {
    const project = this.projects.getActive()
    const targetModel = modelId ?? project.activeModelId
    if (!targetModel) throw new Error('В проекте нет модели.')
    const { buffer } = await this.projects.readGeometry(projectId, targetModel, versionId)
    return new Float32Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / 4)
  }

  async analyze(modelId?: string, versionId?: string): Promise<{ project: ProjectState; modelId: string; version: ModelVersion; analysis: ModelVersion['analysis'] }> {
    const project = this.projects.getActive()
    const model = modelId ? project.models.find((m) => m.id === modelId) : activeModel(project)
    if (!model) throw new Error('Модель не найдена.')
    const version = versionId ? model.versions.find((v) => v.id === versionId) : activeVersion(project, model.id)
    if (!version) throw new Error('Версия модели не найдена.')
    const positions = await this.positions(project.id, model.id, version.id)
    const analysis = analyzeMesh(positions)
    await this.projects.updateVersionAnalysis(project.id, model.id, version.id, analysis)
    const updated = this.projects.getActive()
    const refreshed = updated.models.find((m) => m.id === model.id)?.versions.find((v) => v.id === version.id)
    return { project: updated, modelId: model.id, version: refreshed ?? version, analysis }
  }

  async cloneOnPlate(options: { modelId?: string; count?: number; gapMm?: number } = {}): Promise<GeometryOperationResult> {
    const project = this.projects.getActive()
    const model = options.modelId ? project.models.find((item) => item.id === options.modelId) ?? activeModel(project) : activeModel(project)
    if (!model) throw new Error('В проекте нет модели для клонирования.')
    const version = activeVersion(project, model.id)
    if (!version) throw new Error('Нет доступной версии модели.')
    const positions = await this.positions(project.id, model.id, version.id)
    const bounds = boundsOfPositions(positions)
    const width = bounds.max.x - bounds.min.x
    const depth = bounds.max.y - bounds.min.y
    const printer = getPrinter(project.printerId)
    const gap = Math.max(1, Math.min(30, options.gapMm ?? 3))
    const bedX = Math.max(1, printer.buildVolume.x - gap)
    const bedY = Math.max(1, printer.buildVolume.y - gap)
    const maxCols = Math.max(1, Math.floor((bedX + gap) / (width + gap)))
    const maxRows = Math.max(1, Math.floor((bedY + gap) / (depth + gap)))
    const maxCount = Math.min(24, maxCols * maxRows)
    if (maxCount < 1 || width + 0.2 > bedX || depth + 0.2 > bedY) {
      throw new Error(`Одна копия ${width.toFixed(1)}×${depth.toFixed(1)} мм не помещается на стол ${printer.name}.`)
    }
    const requested = options.count == null ? maxCount : Math.round(options.count)
    const count = Math.max(1, Math.min(maxCount, requested))
    const cols = Math.min(maxCols, Math.max(1, Math.ceil(Math.sqrt(count))))
    const rows = Math.ceil(count / cols)
    const totalWidth = cols * width + (cols - 1) * gap
    const totalDepth = rows * depth + (rows - 1) * gap
    const originX = (printer.buildVolume.x - totalWidth) / 2
    const originY = (printer.buildVolume.y - totalDepth) / 2
    const next = new Float32Array(positions.length * count)
    let offset = 0
    for (let index = 0; index < count; index += 1) {
      const col = index % cols
      const row = Math.floor(index / cols)
      const dx = originX + col * (width + gap) - bounds.min.x
      const dy = originY + row * (depth + gap) - bounds.min.y
      const dz = -bounds.min.z
      for (let vertex = 0; vertex < positions.length; vertex += 3) {
        next[offset++] = positions[vertex] + dx
        next[offset++] = positions[vertex + 1] + dy
        next[offset++] = positions[vertex + 2] + dz
      }
    }
    const nextVersion = await this.projects.addVersion(project.id, model.id, next, `Клонирование ${count}× на пластине`)
    return {
      project: this.projects.getActive(),
      modelId: model.id,
      version: nextVersion,
      createdVersion: true,
      summary: `Создана версия ${nextVersion.version}: ${count} копий в сетке ${cols}×${rows}, зазор ${gap} мм. Копии стоят на столе ${printer.name}.`,
      details: { count, maxCount, columns: cols, rows, gapMm: gap, sourceDimensions: { width, depth } }
    }
  }

  async repair(modelId?: string): Promise<GeometryOperationResult> {
    const project = this.projects.getActive()
    const model = modelId ? project.models.find((m) => m.id === modelId) : activeModel(project)
    if (!model) throw new Error('Модель не найдена.')
    const version = activeVersion(project, model.id)
    if (!version) throw new Error('Версия модели не найдена.')
    const positions = await this.positions(project.id, model.id, version.id)
    const beforeAnalysis = analyzeMesh(positions)
    const repaired = repairMesh(positions)
    const afterAnalysis = analyzeMesh(repaired.positions)
    const beforeHash = sha256Buffer(Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength))
    const afterHash = sha256Buffer(Buffer.from(repaired.positions.buffer, repaired.positions.byteOffset, repaired.positions.byteLength))
    const changed = beforeHash !== afterHash || repaired.report.filledEdges > 0 || repaired.report.removedDegenerate > 0 || repaired.report.removedDuplicateTriangles > 0
    if (!changed) {
      await this.projects.updateVersionAnalysis(project.id, model.id, version.id, afterAnalysis)
      const remaining: string[] = []
      if (afterAnalysis.boundaryEdges > 0) remaining.push(`граничных рёбер: ${afterAnalysis.boundaryEdges}`)
      if (afterAnalysis.nonManifoldEdges > 0) remaining.push(`неманифолдных рёбер: ${afterAnalysis.nonManifoldEdges}`)
      if (afterAnalysis.degenerateTriangles > 0) remaining.push(`вырожденных граней: ${afterAnalysis.degenerateTriangles}`)
      const clean = beforeAnalysis.watertight && beforeAnalysis.degenerateTriangles === 0
      return {
        project: this.projects.getActive(),
        modelId: model.id,
        version: { ...version, analysis: afterAnalysis },
        createdVersion: false,
        summary: clean
          ? 'Геометрия уже корректна: исправлять нечего. Проверка выполнена повторно.'
          : `Автоматический ремонт не внёс изменений. Остались дефекты: ${remaining.join('; ') || 'требуется ручная проверка'}.`,
        details: { ...repaired.report, changed: false, before: beforeAnalysis, after: afterAnalysis }
      }
    }
    const next = await this.projects.addVersion(project.id, model.id, repaired.positions, 'Исправление геометрии')
    const analysis = next.analysis
    const parts: string[] = []
    if (repaired.report.removedDegenerate) parts.push(`удалено вырожденных треугольников: ${repaired.report.removedDegenerate}`)
    if (repaired.report.removedDuplicateTriangles) parts.push(`удалено дублей: ${repaired.report.removedDuplicateTriangles}`)
    if (repaired.report.filledHoles) parts.push(`закрыто отверстий: ${repaired.report.filledHoles}`)
    if (repaired.report.flippedWinding) parts.push('исправлена ориентация граней')
    if (parts.length === 0) parts.push('сетка очищена и пересчитана')
    const remaining: string[] = []
    if (analysis.boundaryEdges > 0) remaining.push(`осталось граничных рёбер: ${analysis.boundaryEdges}`)
    if (analysis.nonManifoldEdges > 0) remaining.push(`осталось неманифолдных рёбер: ${analysis.nonManifoldEdges}`)
    return {
      project: this.projects.getActive(),
      modelId: model.id,
      version: next,
      createdVersion: true,
      summary: `Создана версия ${next.version}. ${parts.join('; ')}. Герметичность: ${analysis.watertight ? 'да' : 'нет'}${remaining.length ? `; ${remaining.join('; ')}` : ''}.`,
      details: { ...repaired.report, before: beforeAnalysis, after: analysis }
    }
  }

  async transform(modelId: string | undefined, options: {
    scalePercent?: { x?: number; y?: number; z?: number }
    rotateDeg?: { x?: number; y?: number; z?: number }
    moveMm?: { x?: number; y?: number; z?: number }
    dropToBed?: boolean
    centerXY?: boolean
  }): Promise<GeometryOperationResult> {
    const project = this.projects.getActive()
    const model = modelId ? project.models.find((m) => m.id === modelId) : activeModel(project)
    if (!model) throw new Error('Модель не найдена.')
    const version = activeVersion(project, model.id)
    if (!version) throw new Error('Версия модели не найдена.')
    const positions = await this.positions(project.id, model.id, version.id)
    const sx = (options.scalePercent?.x ?? 100) / 100
    const sy = (options.scalePercent?.y ?? 100) / 100
    const sz = (options.scalePercent?.z ?? 100) / 100
    for (const factor of [sx, sy, sz]) {
      if (!Number.isFinite(factor) || factor < 0.05 || factor > 20) throw new Error('Масштаб должен быть в диапазоне 5–2000%.')
    }
    const rx = options.rotateDeg?.x ?? 0
    const ry = options.rotateDeg?.y ?? 0
    const rz = options.rotateDeg?.z ?? 0
    if ([rx, ry, rz].some((value) => !Number.isFinite(value) || Math.abs(value) > 3600)) throw new Error('Угол поворота должен быть в пределах ±3600°.')
    const tx = options.moveMm?.x ?? 0
    const ty = options.moveMm?.y ?? 0
    const tz = options.moveMm?.z ?? 0
    if ([tx, ty, tz].some((value) => !Number.isFinite(value) || Math.abs(value) > 1000)) throw new Error('Смещение должно быть в пределах ±1000 мм.')
    const nextPositions = transformMesh(positions, {
      scale: { x: sx, y: sy, z: sz },
      rotateX: rx, rotateY: ry, rotateZ: rz,
      translate: { x: tx, y: ty, z: tz },
      dropToBed: options.dropToBed ?? true,
      centerXY: options.centerXY ?? false,
      centerXYTarget: plateCenter(project)
    })
    const before = boundsOfPositions(positions)
    const after = boundsOfPositions(nextPositions)
    const labelParts: string[] = []
    if (sx !== 1 || sy !== 1 || sz !== 1) labelParts.push(`масштаб ${Math.round(sx * 100)}%`)
    if (rx || ry || rz) labelParts.push(`поворот ${rx}°/${ry}°/${rz}°`)
    if (tx || ty || tz) labelParts.push(`смещение ${tx}/${ty}/${tz} мм`)
    const next = await this.projects.addVersion(project.id, model.id, nextPositions, labelParts.join(', ') || 'Преобразование', version)
    await this.attachTransformedSource(project.id, model.id, version, next, positions, nextPositions)
    const beforeDims = before.size, afterDims = after.size
    return {
      project: this.projects.getActive(),
      modelId: model.id,
      version: next,
      createdVersion: true,
      summary: `Создана версия ${next.version}: ${formatDimensions(afterDims)} мм, объём ${(next.analysis.volumeMm3 / 1000).toFixed(2)} см³.`,
      details: {
        before: { dimensions: beforeDims, min: before.min, max: before.max },
        after: { dimensions: afterDims, min: after.min, max: after.max }
      }
    }
  }

  async orient(modelId?: string): Promise<GeometryOperationResult> {
    const project = this.projects.getActive()
    const model = modelId ? project.models.find((m) => m.id === modelId) : activeModel(project)
    if (!model) throw new Error('Модель не найдена.')
    const version = activeVersion(project, model.id)
    if (!version) throw new Error('Версия модели не найдена.')
    const positions = await this.positions(project.id, model.id, version.id)
    const oriented = autoOrient(positions, 45, plateCenter(project))
    const current = boundsOfPositions(positions)
    const center = plateCenter(project)
    const newBounds = boundsOfPositions(oriented.positions)
    const same = oriented.rotation.x === 0 && oriented.rotation.y === 0 && oriented.rotation.z === 0 &&
      Math.abs(current.min.z) < 0.01 &&
      Math.abs((current.min.x + current.max.x) / 2 - center.x) < 0.01 &&
      Math.abs((current.min.y + current.max.y) / 2 - center.y) < 0.01
    if (same) {
      return {
        project: this.projects.getActive(),
        modelId: model.id,
        version,
        createdVersion: false,
        summary: `Ориентация уже оптимальна: нависания ${version.analysis.overhangPercent.toFixed(1)}%, высота ${version.analysis.dimensions.z.toFixed(1)} мм, пятно контакта ${oriented.after.bottomArea} мм².`,
        details: { rotation: oriented.rotation, before: oriented.before, after: oriented.after }
      }
    }
    const next = await this.projects.addVersion(project.id, model.id, oriented.positions, 'Автоориентация', version)
    await this.attachTransformedSource(project.id, model.id, version, next, positions, oriented.positions)
    const rotationChanged = oriented.rotation.x !== 0 || oriented.rotation.y !== 0 || oriented.rotation.z !== 0
    return {
      project: this.projects.getActive(),
      modelId: model.id,
      version: next,
      createdVersion: true,
      summary: rotationChanged
        ? `Ориентация изменена (${oriented.rotation.x}°/${oriented.rotation.y}°/${oriented.rotation.z}°). Нависания: ${oriented.before.overhangPercent.toFixed(1)}% → ${oriented.after.overhangPercent.toFixed(1)}%, высота ${newBounds.size.z.toFixed(1)} мм, пятно контакта ${oriented.before.bottomArea} → ${oriented.after.bottomArea} мм².`
        : 'Модель выровнена по столу без изменения ориентации.',
      details: { rotation: oriented.rotation, before: oriented.before, after: oriented.after }
    }
  }

  async centerOnBed(modelId?: string): Promise<GeometryOperationResult> {
    const project = this.projects.getActive()
    const model = modelId ? project.models.find((m) => m.id === modelId) : activeModel(project)
    if (!model) throw new Error('Модель не найдена.')
    const version = activeVersion(project, model.id)
    if (!version) throw new Error('Версия модели не найдена.')
    const positions = await this.positions(project.id, model.id, version.id)
    const current = boundsOfPositions(positions)
    const target = plateCenter(project)
    const alreadyPlaced = Math.abs(current.min.z) < 0.01 &&
      Math.abs((current.min.x + current.max.x) / 2 - target.x) < 0.01 &&
      Math.abs((current.min.y + current.max.y) / 2 - target.y) < 0.01
    if (alreadyPlaced) {
      return {
        project: this.projects.getActive(),
        modelId: model.id,
        version,
        createdVersion: false,
        summary: 'Модель уже опущена на стол и отцентрирована.',
        details: {}
      }
    }
    const nextPositions = transformMesh(positions, { dropToBed: true, centerXY: true, centerXYTarget: target })
    const next = await this.projects.addVersion(project.id, model.id, nextPositions, 'Центрирование на столе', version)
    await this.attachTransformedSource(project.id, model.id, version, next, positions, nextPositions)
    return {
      project: this.projects.getActive(),
      modelId: model.id,
      version: next,
      createdVersion: true,
      summary: 'Модель опущена на стол и отцентрирована по X/Y.',
      details: {}
    }
  }

  /**
   * Multicolour versions are sliced from the original 3MF (per-part extruders).
   * After a geometry change, bake the same affine transform into that 3MF's
   * build matrix and point the new version's sourcePath to it.
   */
  private async attachTransformedSource(
    projectId: string,
    modelId: string,
    from: ModelVersion,
    next: ModelVersion,
    fromPositions: Float32Array,
    toPositions: Float32Array
  ): Promise<void> {
    if (!from.materials || from.materials.maxExtruder <= 1) return
    if (!from.sourcePath || !/\.3mf$/i.test(from.sourcePath)) return
    const source = this.projects.resolveProjectFile(projectId, from.sourcePath)
    if (!existsSync(source)) return
    const affine = fitAffine(fromPositions, toPositions)
    if (!affine) return
    try {
      const transformed = applyAffineTo3MF(await readFile(source), affine)
      const rel = `models/${modelId}/v${next.version}/source.3mf`
      const target = join(this.projects.projectDir(projectId), rel)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, transformed)
      await this.projects.setVersionSourcePath(projectId, modelId, next.id, rel)
    } catch (error) {
      throw new Error(`Не удалось подготовить многокрасочный 3MF после преобразования: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

function formatDimensions(dims: { x: number; y: number; z: number }): string {
  return `${dims.x.toFixed(2)}×${dims.y.toFixed(2)}×${dims.z.toFixed(2)}`
}

function plateCenter(project: ProjectState): { x: number; y: number } {
  const printer = getPrinter(project.printerId)
  return { x: printer.buildVolume.x / 2, y: printer.buildVolume.y / 2 }
}
