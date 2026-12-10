const MAX_ACTIVE = 3
const MAX_EDGE = 320

type Job = {
  large: boolean
  run: () => Promise<Blob>
  resolve: (blob: Blob) => void
  reject: (reason: unknown) => void
  removeAbort: () => void
}

const queue: Job[] = []
let active = 0
let largeActive = false

function drain(): void {
  while (active < MAX_ACTIVE) {
    const index = queue.findIndex(job => !job.large || !largeActive)
    if (index < 0) return
    const [job] = queue.splice(index, 1)
    if (!job) return
    job.removeAbort()
    active++
    if (job.large) largeActive = true
    void Promise.resolve().then(job.run).then(job.resolve, job.reject).finally(() => {
      active--
      if (job.large) largeActive = false
      drain()
    })
  }
}

export function loadAttachmentThumbnail(
  byteSize: number | null, signal: AbortSignal, fetchBlob: () => Promise<Blob>,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return }
    function cancel() {
      const index = queue.indexOf(job)
      if (index >= 0) queue.splice(index, 1)
      job.removeAbort()
      reject(signal.reason)
    }
    const job: Job = {
      large: byteSize === null || byteSize > 1024 * 1024,
      resolve, reject,
      removeAbort: () => signal.removeEventListener('abort', cancel),
      run: async () => {
        signal.throwIfAborted()
        const blob = await fetchBlob()
        signal.throwIfAborted()
        return makeThumbnail(blob, signal)
      },
    }
    signal.addEventListener('abort', cancel, { once: true })
    queue.push(job)
    drain()
  })
}

async function makeThumbnail(blob: Blob, signal: AbortSignal): Promise<Blob> {
  // Keep sanitized SVG as vector. Browsers without bitmap decode keep the
  // same authenticated preview fallback, still gated by viewport and queue.
  if (blob.type === 'image/svg+xml' || typeof createImageBitmap !== 'function') return blob
  let bitmap: ImageBitmap | undefined
  try {
    bitmap = await createImageBitmap(blob)
    signal.throwIfAborted()
    const scale = MAX_EDGE / Math.max(bitmap.width, bitmap.height)
    if (scale >= 1) return blob
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d')
    if (!context) return blob
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob>(resolve => canvas.toBlob(result => resolve(result ?? blob), 'image/webp', 0.85))
  } finally {
    bitmap?.close()
  }
}
