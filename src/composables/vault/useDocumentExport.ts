import { onScopeDispose, ref, type Ref } from 'vue'
import {
  canExportMarkdownDocument,
  downloadMarkdownDocument,
  downloadDocumentBlob,
  type DocumentExportFormat,
  type DocumentExportSnapshot,
} from '../../lib/documentExport'
import { isManagedDiaryPath } from '../../../shared/diaryProtocol'
import { captureAuthSessionGeneration, subscribeAuthSessionRequired } from '../../lib/auth-session'
import { abortableExport, checkExportSignal, HTML_EXPORT_LIMITS } from '../../lib/htmlExportResources'

export function useDocumentExport(options: {
  pdfBusy: Ref<boolean>
  snapshot: (path: string) => Promise<DocumentExportSnapshot>
  exportPdf: (path: string) => Promise<boolean>
  exportHtml: (snapshot: DocumentExportSnapshot, signal: AbortSignal) => Promise<string>
  onBusy: () => void
  snapshotBundle?: (path: string, signal: AbortSignal) => Promise<DocumentExportSnapshot>
  exportBundle?: (snapshot: DocumentExportSnapshot, signal: AbortSignal) => Promise<{ zip: Uint8Array<ArrayBuffer>; filename: string }>
  onBundleError?: (error: unknown) => void
  onError: () => void
}) {
  const target = ref<string | null>(null)
  const busy = ref(false)
  const busyFormat = ref<DocumentExportFormat | null>(null)
  let generation = 0
  let disposed = false
  let exportController: AbortController | null = null
  let exportAuthGeneration = captureAuthSessionGeneration()
  const stopAuth = subscribeAuthSessionRequired((event) => {
    if (event.generation === exportAuthGeneration) cancel()
  })

  function cancel(): void {
    exportController?.abort()
    exportController = null
    generation += 1
    target.value = null
    busy.value = false
    busyFormat.value = null
  }

  function request(path: string): void {
    if (disposed) return
    if (busy.value || options.pdfBusy.value) {
      options.onBusy()
      return
    }
    // Preserve the existing authorized Diary PDF command, without exposing a
    // format dialog (or capturing decrypted content for Markdown).
    if (isManagedDiaryPath(path.replace(/\.md$/iu, ''))) {
      void options.exportPdf(path)
      return
    }
    if (!canExportMarkdownDocument(path)) return
    exportAuthGeneration = captureAuthSessionGeneration()
    target.value = path
  }

  function close(): void {
    if (!busy.value) target.value = null
  }

  async function run(format: DocumentExportFormat): Promise<void> {
    const path = target.value
    if (disposed || !path || busy.value || options.pdfBusy.value) return
    if (!canExportMarkdownDocument(path)) return
    busy.value = true
    busyFormat.value = format
    const current = ++generation
    const authGeneration = captureAuthSessionGeneration()
    exportAuthGeneration = authGeneration
    const isCurrent = () => !disposed && current === generation && authGeneration === captureAuthSessionGeneration()
    try {
      if (format === 'pdf') {
        if (!await options.exportPdf(path)) return
      } else if (format === 'markdown') {
        const snapshot = await options.snapshot(path)
        if (!isCurrent()) return
        downloadMarkdownDocument(snapshot, isCurrent)
      } else if (format === 'bundle' && options.exportBundle) {
        const controller = new AbortController()
        exportController = controller
        const timer = setTimeout(() => controller.abort(new DOMException('Bundle export timed out', 'TimeoutError')), HTML_EXPORT_LIMITS.transactionMs)
        controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
        const snapshot = await abortableExport(
          options.snapshotBundle?.(path, controller.signal) ?? options.snapshot(path), controller.signal,
        )
        if (!isCurrent()) return
        const bundle = await abortableExport(options.exportBundle(snapshot, controller.signal), controller.signal)
        checkExportSignal(controller.signal)
        downloadDocumentBlob(new Blob([bundle.zip], { type: 'application/zip' }), bundle.filename,
          () => isCurrent() && !controller.signal.aborted)
      } else if (format === 'html') {
        const controller = new AbortController()
        exportController = controller
        const timer = setTimeout(() => controller.abort(), HTML_EXPORT_LIMITS.transactionMs)
        controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
        const snapshot = await abortableExport(options.snapshot(path), controller.signal)
        if (!isCurrent()) return
        const html = await options.exportHtml(snapshot, controller.signal)
        if (!isCurrent()) return
        checkExportSignal(controller.signal)
        const { downloadHtmlDocument } = await import('../../lib/htmlExport')
        if (!isCurrent()) return
        checkExportSignal(controller.signal)
        downloadHtmlDocument(snapshot, html, () => isCurrent() && !controller.signal.aborted)
      } else return
      if (isCurrent()) target.value = null
    } catch (error) {
      if (isCurrent()) {
        if (format === 'bundle' && options.onBundleError) options.onBundleError(error)
        else options.onError()
      }
    } finally {
      if (!disposed && current === generation) {
        if (authGeneration !== captureAuthSessionGeneration()) target.value = null
        exportController?.abort()
        exportController = null
        busy.value = false
        busyFormat.value = null
      }
    }
  }

  onScopeDispose(() => {
    stopAuth()
    disposed = true
    cancel()
  })
  return { target, busy, busyFormat, request, close, run, cancel }
}
