<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { NAlert, NButton, NCheckbox, NInput, NModal, NTree, type TreeOption } from 'naive-ui'
import type { NoteBatchEntry } from '../../../shared/noteBatchProtocol'
import { scopeRootsFor } from '../../../shared/scopeProtocol'
import { previewNoteBatch, type NoteBatchPreview, type NoteBatchRequest, type TreeNode } from '../../lib/api'
import { useI18n } from '../../composables/useI18n'

const props = defineProps<{
  request: NoteBatchRequest | null
  tree: TreeNode[]
  dirtyPaths: readonly string[]
  submitting: boolean
  failure: string | null
}>()
const emit = defineEmits<{ close: []; apply: [plan: NoteBatchPreview, updateReferences: boolean]; resetError: [] }>()
const { t } = useI18n()
const query = ref('')
const selected = ref<string[]>([])
const plan = ref<NoteBatchPreview | null>(null)
const updateReferences = ref(true)
const pending = ref(false)
const error = ref('')
let generation = 0

function blocksFolder(entry: NoteBatchEntry, folder: string) {
  return entry.kind === 'folder' && (folder === entry.path || folder.startsWith(entry.path + '/'))
}
const folders = computed(() => {
  const entries = props.request?.entries ?? []
  const paths = new Set<string>()
  function build(nodes: TreeNode[]): TreeOption[] {
    return nodes.flatMap(node => {
      if (node.kind !== 'folder' || entries.some(entry => blocksFolder(entry, node.path))) return []
      paths.add(node.path)
      return [{ key: node.path, label: node.name, children: build(node.children) }]
    })
  }
  const content = props.tree.flatMap(node => node.kind === 'folder' && node.path === '' ? node.children : [node])
  const roots = scopeRootsFor('note')
  return { options: build(content.filter(node => roots.includes(node.path))), paths }
})
const blockedReferences = computed(() => plan.value?.blockedReferences ?? [])
const hasReferenceImpact = computed(() => !!plan.value?.referencePaths.length || !!blockedReferences.value.length)
const valid = computed(() => (props.request?.action !== 'move'
  || (selected.value.length === 1 && folders.value.paths.has(selected.value[0]!)))
  && !(plan.value && updateReferences.value && blockedReferences.value.length))
const dirty = computed(() => {
  const affected = new Set([...(plan.value?.markdownPaths ?? []), ...(plan.value?.referencePaths ?? [])])
  return props.dirtyPaths.filter(path => affected.has(path))
})
const title = computed(() => t(props.request?.action === 'delete'
  ? 'file_tree.batch_delete' : props.request?.action === 'archive' ? 'file_tree.batch_archive' : 'file_tree.move_to'))

watch(() => props.request, () => {
  reset()
  const destination = props.request?.destination
  selected.value = destination !== undefined && folders.value.paths.has(destination) ? [destination] : []
  query.value = ''
}, { immediate: true })
function reset() {
  generation++
  pending.value = false
  plan.value = null
  error.value = ''
  updateReferences.value = true
  emit('resetError')
}
function select(keys: Array<string | number>) {
  if (props.submitting) return
  reset()
  selected.value = keys.map(String)
}
async function proceed() {
  if (!props.request || !valid.value || pending.value || props.submitting) return
  if (plan.value && !props.failure) {
    emit('apply', plan.value, updateReferences.value)
    return
  }
  reset()
  const token = ++generation
  pending.value = true
  try {
    const request = props.request.action === 'move'
      ? { ...props.request, destination: selected.value[0]! }
      : props.request
    const result = await previewNoteBatch(request)
    if (generation === token) plan.value = result
  } catch (e) {
    if (generation === token) error.value = (e as Error).message
  } finally {
    if (generation === token) pending.value = false
  }
}
</script>

<template>
  <NModal
    :show="request !== null" preset="card" :title="title"
    :style="{ width: 'min(520px, calc(100vw - 24px))', maxWidth: 'calc(100vw - 24px)' }"
    :mask-closable="!submitting" :close-on-esc="!submitting" :closable="!submitting"
    data-testid="note-batch-dialog"
    @update:show="value => { if (!value && !submitting) emit('close') }"
  >
    <div class="batch-body">
      <template v-if="request?.action === 'move'">
        <NInput v-model:value="query" :placeholder="t('file_tree.move_filter')" :aria-label="t('file_tree.move_filter')" clearable />
        <div class="batch-target">
          <NTree block-line default-expand-all :data="folders.options" :pattern="query" :selected-keys="selected" @update:selected-keys="select" />
        </div>
      </template>
      <p v-if="request && request.action !== 'move'">{{ t('file_tree.batch_count', { count: request.entries.length }) }}</p>
      <template v-if="plan">
        <ul class="batch-paths">
          <li v-for="entry in plan.entries" :key="entry.kind + ':' + entry.path">{{ entry.path }}<template v-if="entry.target"> → {{ entry.target }}</template></li>
        </ul>
        <p>{{ t('file_tree.batch_impact', { notes: plan.markdownPaths.length, files: plan.fileCount, folders: plan.folderCount, references: plan.referencePaths.length }) }}</p>
        <ul v-if="plan.referencePaths.length && request?.action === 'delete'" class="batch-paths">
          <li v-for="source in plan.referencePaths" :key="source">{{ source }}</li>
        </ul>
        <NAlert v-if="dirty.length" type="warning">{{ t('file_tree.batch_unsaved', { paths: dirty.join('、') }) }}</NAlert>
        <NAlert v-if="request?.action === 'delete'" type="warning">{{ t('file_tree.batch_delete_recovery') }}</NAlert>
        <template v-else>
          <NCheckbox v-if="hasReferenceImpact" v-model:checked="updateReferences" :disabled="submitting">{{ t('file_tree.move_update_refs') }}</NCheckbox>
          <NAlert v-if="!updateReferences && hasReferenceImpact" type="warning">{{ t('file_tree.move_reference_warning') }}</NAlert>
          <NAlert v-if="blockedReferences.length" type="warning">
            {{ t('file_tree.move_blocked_refs', { count: blockedReferences.length }) }}
            <ul class="batch-paths">
              <li v-for="item in blockedReferences.slice(0, 10)" :key="item.source">
                {{ item.source }}:{{ item.line }} · {{ t('file_tree.move_blocked_reason.' + item.reason) }}
              </li>
            </ul>
          </NAlert>
          <NAlert v-if="plan.skippedSources.length" type="warning">{{ t('file_tree.move_skipped', { count: plan.skippedSources.length }) }}</NAlert>
        </template>
      </template>
      <NAlert v-if="error || failure" type="error">{{ error || failure }}</NAlert>
    </div>
    <template #footer>
      <div class="batch-footer">
        <span v-if="request?.action === 'move'" class="batch-move-count">
          {{ t('file_tree.move_count', { count: request.entries.length }) }}
        </span>
        <div class="batch-buttons">
          <NButton :disabled="submitting" @click="emit('close')">{{ t('common.cancel') }}</NButton>
          <NButton :type="request?.action === 'delete' && plan ? 'error' : 'primary'" :disabled="!valid" :loading="pending || submitting" @click="proceed">
            {{ plan && !failure ? t('file_tree.batch_apply') : t('file_tree.move_check') }}
          </NButton>
        </div>
      </div>
    </template>
  </NModal>
</template>
<style scoped>
.batch-body { display: grid; gap: 10px; max-height: min(58dvh, 470px); overflow: auto; scrollbar-width: none; }
.batch-body p { margin: 0; }
.batch-target, .batch-paths { max-height: 22dvh; overflow: auto; scrollbar-width: none; }
.batch-paths { margin: 0; padding-inline-start: 18px; font-family: var(--mono); overflow-wrap: anywhere; }
.batch-footer { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
.batch-move-count { color: var(--text-muted); font-size: .8125rem; }
.batch-buttons { display: flex; gap: 8px; margin-inline-start: auto; }
</style>
