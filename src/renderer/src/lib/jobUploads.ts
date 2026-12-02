import { useSyncExternalStore } from 'react'

type UploadResult = Awaited<ReturnType<typeof window.api.uploadJob>>
const activeUploads = new Map<string, Promise<UploadResult>>()
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * Uploads are owned by the main process. Keeping the promise in a module-level
 * map means a tab switch (which unmounts the view) cannot lose the "Загружаю…"
 * state or start a second upload for the same job.
 */
export function beginJobUpload(jobId: string): Promise<UploadResult> {
  const existing = activeUploads.get(jobId)
  if (existing) return existing
  const promise = window.api.uploadJob(jobId)
  activeUploads.set(jobId, promise)
  emit()
  const cleanup = (): void => {
    activeUploads.delete(jobId)
    emit()
  }
  void promise.then(cleanup, cleanup)
  return promise
}

export function useJobUploading(jobId: string | null | undefined): boolean {
  return useSyncExternalStore(
    subscribe,
    () => Boolean(jobId && activeUploads.has(jobId)),
    () => false
  )
}
