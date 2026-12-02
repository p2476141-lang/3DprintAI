import { strict as assert } from 'node:assert'
import { beginJobUpload } from '../src/renderer/src/lib/jobUploads'

const calls: string[] = []
let resolveFirst: ((value: any) => void) | null = null
;(globalThis as any).window = {
  api: {
    uploadJob: (jobId: string) => {
      calls.push(jobId)
      if (calls.length === 1) {
        return new Promise((resolve) => { resolveFirst = resolve })
      }
      return Promise.resolve({ ok: true, data: { id: jobId } })
    }
  }
}

async function main(): Promise<void> {
  const first = beginJobUpload('job-1')
  const second = beginJobUpload('job-1')
  assert.equal(first, second, 'second click must reuse the in-flight upload')
  assert.deepEqual(calls, ['job-1'], 'upload must start exactly once')
  resolveFirst?.({ ok: true, data: { id: 'job-1' } })
  await first
  await Promise.resolve()
  const retry = beginJobUpload('job-1')
  await retry
  assert.deepEqual(calls, ['job-1', 'job-1'], 'after completion a new upload may start')
  console.log('job-upload-store=ok')
}

void main()
