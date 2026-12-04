<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue'
import { NButton, NModal, NSpace, NText } from 'naive-ui'
import { useI18n } from '../../composables/useI18n'
import { downloadDocumentBlob } from '../../lib/documentExport'
import type { exportAuthenticatedFolderBundle } from '../../lib/authenticatedMarkdownBundle'

const props = defineProps<{ folder: string | null; dirtyPaths: string[] }>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const archive = shallowRef<Awaited<ReturnType<typeof exportAuthenticatedFolderBundle>> | null>(null)
const error = shallowRef('')
const phase = shallowRef<'analyze' | 'export' | null>(null)
const cancel = shallowRef<InstanceType<typeof NButton> | null>(null)
let controller: AbortController | undefined
const dirty = computed(() => props.dirtyPaths.filter(path => path.startsWith((props.folder ?? '') + '/')).length)
const friendly = computed(() => {
  const key = 'document_export.bundle_error.' + error.value
  const message = t(key)
  return message === key ? t('document_export.failed') : message
})
function reset() {
  controller?.abort()
  controller = undefined
  archive.value = null
  phase.value = null
  error.value = ''
}
async function run(download: boolean) {
  const folder = props.folder
  if (!folder || phase.value) return
  if (download || error.value) cancel.value?.$el?.focus({ preventScroll: true })
  const work = new AbortController()
  controller = work
  const signal = AbortSignal.any([work.signal, AbortSignal.timeout(90_000)])
  phase.value = download ? 'export' : 'analyze'
  error.value = ''
  const current = () => controller === work && props.folder === folder
  try {
    if (download && archive.value) {
      await archive.value.verify(signal)
      if (!current() || signal.aborted) return
      downloadDocumentBlob(new Blob([archive.value.zip], { type: 'application/zip' }), archive.value.filename, current)
      emit('close')
    } else {
      const { exportAuthenticatedFolderBundle: analyze } = await import('../../lib/authenticatedMarkdownBundle')
      const result = await analyze(folder, signal)
      if (current() && !signal.aborted) archive.value = result
    }
  } catch (cause) {
    if (current() && !work.signal.aborted) {
      archive.value = null
      error.value = cause instanceof DOMException && cause.name === 'TimeoutError'
        ? 'execution-limit' : (cause as { code?: string } | null)?.code ?? 'unknown'
    }
  } finally {
    if (current()) {
      phase.value = null
      controller = undefined
    }
  }
}
watch(() => props.folder, folder => {
  reset()
  if (folder) void run(false)
}, { immediate: true })
onBeforeUnmount(reset)
function close() { reset(); emit('close') }
</script>

<template>
  <NModal
    :show="folder !== null" preset="card" :title="t('folder_bundle.export_title')"
    class="folder-export-dialog" style="width: min(440px, calc(100vw - 28px))"
    @update:show="value => { if (!value) close() }"
  >
    <NSpace vertical :size="12">
      <div><strong>{{ folder?.split('/').at(-1) }}</strong><br><NText depth="3">Folder Bundle (.zip)</NText></div>
      <p v-if="phase === 'analyze'" role="status">{{ t('folder_bundle.analyzing') }}</p>
      <template v-if="archive">
        <dl class="folder-export-counts">
          <dt>{{ t('folder_bundle.documents') }}</dt><dd>{{ archive.manifest.documents.length }}</dd>
          <dt>{{ t('folder_bundle.directories') }}</dt><dd>{{ archive.manifest.directories.length - 1 }}</dd>
          <dt>{{ t('folder_bundle.resources') }}</dt><dd>{{ archive.manifest.resources.length - archive.manifest.documents.length }}</dd>
        </dl>
        <NText v-if="archive.manifest.excludedFiles.length" depth="3">{{ t('folder_bundle.excluded', { count: archive.manifest.excludedFiles.length }) }}</NText>
        <NText v-if="archive.manifest.unbundledNavigation.length || archive.manifest.externalResources.length" depth="3">{{ t('note_import.bundle-limits') }}</NText>
      </template>
      <NText v-if="dirty" depth="3">{{ t('folder_bundle.saved_only', { count: dirty }) }}</NText>
      <NText v-if="error" type="error" role="alert">{{ friendly }}</NText>
    </NSpace>
    <template #footer>
      <NSpace justify="end">
        <NButton ref="cancel" @click="close">{{ t('common.cancel') }}</NButton>
        <NButton v-if="error" type="primary" @click="run(false)">{{ t('note_import.retry') }}</NButton>
        <NButton v-else type="primary" :loading="phase !== null" :disabled="!archive || phase !== null" @click="run(true)">{{ t('document_export.export') }}</NButton>
      </NSpace>
    </template>
  </NModal>
</template>

<style scoped>
.folder-export-counts { display: grid; grid-template-columns: 1fr auto; gap: 6px 14px; margin: 0; }
.folder-export-counts dd { margin: 0; font-variant-numeric: tabular-nums; }
</style>
