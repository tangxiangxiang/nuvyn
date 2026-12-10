import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import type { editor as Monaco } from 'monaco-editor'
import { activeEditorHeading, extractEditorOutline, type EditorOutline } from '../../lib/noteEditorOutline'
import { visibleNoteOutlineHeadings } from '../../lib/noteOutlineVisibility'

export function useEditorOutline(enabled: () => boolean, getEditor: () => Monaco.IStandaloneCodeEditor | null, getPath: () => string) {
  const snapshot = shallowRef<{
    path: string
    model: Monaco.ITextModel
    version: number
    visibleHeadings: EditorOutline['headings']
    sectionStarts: { id: string; line: number }[]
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
      const visibleHeadings = visibleNoteOutlineHeadings(headings)
      // An H1 starts a new top-level section without a visible directory
      // entry. H5/H6 stay within their preceding visible parent.
      const sectionStarts = visibleHeadings.map(({ id, line }) => ({ id, line }))
      for (const heading of headings) {
        if (heading.level === 1) sectionStarts.push({ id: '', line: heading.line })
      }
      sectionStarts.sort((a, b) => a.line - b.line)
      snapshot.value = {
        path: getPath(),
        model,
        version: model.getVersionId(),
        visibleHeadings,
        sectionStarts,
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
    const { visibleHeadings, path, sectionStarts } = snapshot.value
    return { path, headings: visibleHeadings, activeId: activeEditorHeading(sectionStarts, cursorLine.value), navigate }
  })

  watch(enabled, refresh, { flush: 'sync' })
  onBeforeUnmount(cancel)
  return { outline, refresh, schedule, cursorChanged }
}
