import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import type { editor as Monaco } from 'monaco-editor'
import { activeEditorHeading, extractEditorOutline, type EditorOutline } from '../../lib/noteEditorOutline'

export function useEditorOutline(enabled: () => boolean, getEditor: () => Monaco.IStandaloneCodeEditor | null, getPath: () => string) {
  const snapshot = shallowRef<{
    path: string
    model: Monaco.ITextModel
    version: number
    headings: ReturnType<typeof extractEditorOutline>
    visibleHeadings: EditorOutline['headings']
    titleId: string | undefined
  }>()
  const cursorLine = ref(0)
  let timer: ReturnType<typeof setTimeout> | undefined

  function cancel() {
    clearTimeout(timer)
    timer = undefined
  }

  function cursorChanged() {
    if (enabled()) cursorLine.value = getEditor()?.getPosition()?.lineNumber ?? 0
  }

  function refresh() {
    cancel()
    const model = enabled() ? getEditor()?.getModel() : null
    if (model && !model.isDisposed()) {
      const headings = extractEditorOutline(model.getValue())
      const titleId = headings.find(heading => heading.level === 1)?.id
      snapshot.value = {
        path: getPath(),
        model,
        version: model.getVersionId(),
        headings,
        visibleHeadings: titleId === undefined ? headings : headings.filter(heading => heading.id !== titleId),
        titleId,
      }
    } else {
      snapshot.value = undefined
    }
    cursorChanged()
  }

  function schedule() {
    if (!enabled()) return
    cancel()
    const model = getEditor()?.getModel()
    const path = getPath()
    timer = setTimeout(() => {
      timer = undefined
      if (path === getPath() && model === getEditor()?.getModel()) refresh()
    }, 250)
  }

  function navigate(id: string): boolean {
    const editor = getEditor()
    const current = snapshot.value
    if (!enabled() || !editor || !current || current.path !== getPath() || editor.getModel() !== current.model) return false
    if (current.model.isDisposed() || current.model.getVersionId() !== current.version) return false
    const heading = current.visibleHeadings.find(candidate => candidate.id === id)
    if (!heading) return false
    editor.setPosition({ lineNumber: heading.line, column: 1 })
    editor.revealLineInCenter(heading.line)
    cursorChanged()
    return true
  }

  const outline = computed<EditorOutline | null>(() => {
    if (!enabled() || !snapshot.value) return null
    const { headings, visibleHeadings, path, titleId } = snapshot.value
    // Do not keep a preceding section highlighted while the cursor is
    // inside the omitted title's section.
    const activeId = activeEditorHeading(headings, cursorLine.value)
    return { path, headings: visibleHeadings, activeId: activeId === titleId ? '' : activeId, navigate }
  })

  watch(enabled, refresh, { flush: 'sync' })
  onBeforeUnmount(cancel)
  return { outline, refresh, schedule, cursorChanged }
}
