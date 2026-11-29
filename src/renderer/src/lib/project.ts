import type { ModelRecord, ModelVersion, ProjectState, SliceRecord } from '../../../shared/types'

export function activeModel(project: ProjectState): ModelRecord | null {
  return project.models.find((model) => model.id === project.activeModelId) ?? project.models[0] ?? null
}

export function activeVersion(project: ProjectState, modelId?: string): ModelVersion | null {
  const model = modelId ? project.models.find((m) => m.id === modelId) : activeModel(project)
  if (!model) return null
  return model.versions.find((version) => version.id === model.activeVersionId) ?? model.versions[model.versions.length - 1] ?? null
}

export function latestSlice(project: ProjectState, modelId?: string): SliceRecord | null {
  const slices = modelId ? project.slices.filter((slice) => slice.modelId === modelId) : project.slices
  return [...slices].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null
}
