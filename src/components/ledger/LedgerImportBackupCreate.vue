<script setup lang="ts">
import { onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { NAlert, NButton, NCheckbox, NInput } from 'naive-ui'
import { useI18n } from '../../composables/useI18n'
import { cancelPreparedMigrationExport, chooseMigrationDestination, downloadPreparedMigrationExport,
  getMigrationExportEnabled, migrationExportErrorKey, prepareMigrationExport, preflightMigrationExport,
  type PreparedMigrationExport } from '../../lib/instance-migration'
const props = defineProps<{ disabled?: boolean }>()
const { t } = useI18n()
const emit = defineEmits<{ busy: [value: boolean] }>()
const owner = ref(''), password = ref(''), paused = ref(false), busy = ref(false), notice = ref('')
watch(busy, value => emit('busy', value), { flush: 'sync' })
const ready = ref(false)
const prepared = shallowRef<PreparedMigrationExport>()
let active: AbortController | undefined
function discard() {
  const job = prepared.value; prepared.value = undefined
  if (job) void cancelPreparedMigrationExport(job).catch(() => {})
}
async function preflight() {
  if (busy.value || props.disabled) return
  const controller = new AbortController(); active = controller; busy.value = true; notice.value = ''
  try {
    if (!await getMigrationExportEnabled(controller.signal)) { notice.value = '完整实例导出未启用。'; return }
    const result = await preflightMigrationExport(controller.signal)
    if (controller.signal.aborted) return
    ready.value = result.completeExportAvailable
    if (!ready.value) notice.value = '完整备份暂不可用，请在设置 → 实例迁移检查完整性及部署配置。不能使用部分导出。'
  } catch (err) { if (!controller.signal.aborted) notice.value = t(migrationExportErrorKey(err)) }
  finally { if (active === controller) { active = undefined; busy.value = false } }
}
async function createBackup() {
  if (props.disabled || !ready.value || busy.value || !owner.value || !paused.value || [...password.value].length < 12 || owner.value === password.value) return
  const credentials = { ownerPassword: owner.value, packagePassword: password.value, externalWritersPaused: true as const, exportMode: 'complete' as const }
  owner.value = ''; password.value = ''; paused.value = false
  const controller = new AbortController(); active = controller; busy.value = true; notice.value = ''
  try {
    const job = await prepareMigrationExport(credentials, controller.signal)
    if (controller.signal.aborted) void cancelPreparedMigrationExport(job).catch(() => {})
    else { prepared.value = job; notice.value = '完整备份已生成，请下载保存。' }
  } catch (err) { if (!controller.signal.aborted) { notice.value = t(migrationExportErrorKey(err)); ready.value = false } }
  finally { credentials.ownerPassword = ''; credentials.packagePassword = ''; if (active === controller) { active = undefined; busy.value = false } }
}
async function save() {
  if (props.disabled || !prepared.value || busy.value) return
  const job = prepared.value
  const controller = new AbortController(); active = controller; busy.value = true
  try {
    const target = await chooseMigrationDestination(job.filename)
    controller.signal.throwIfAborted()
    await downloadPreparedMigrationExport(job, target, controller.signal)
    if (!controller.signal.aborted) { notice.value = '下载完成。请确认文件已独立保存，然后在下方重新选择该文件验证。'; ready.value = false; discard() }
  } catch (err) { if (!controller.signal.aborted) notice.value = t(migrationExportErrorKey(err)) }
  finally { if (active === controller) { active = undefined; busy.value = false } }
}
function cancel() {
  active?.abort(); discard(); ready.value = false
  owner.value = ''; password.value = ''; paused.value = false; notice.value = '已取消备份生成或下载。'
}
onBeforeUnmount(() => { emit('busy', false); active?.abort(); owner.value = ''; password.value = ''; discard() })
</script>
<template>
  <div class="backup-create">
    <NButton v-if="!ready && !prepared" size="small" :loading="busy" :disabled="props.disabled" data-testid="ledger-import-backup-create" @click="preflight">Create Backup</NButton>
    <template v-if="ready && !prepared">
      <label>账户密码<NInput v-model:value="owner" type="password" :disabled="busy || props.disabled" :input-props="{ autocomplete: 'current-password', 'aria-label': '备份创建账户密码' }" /></label>
      <label>独立备份密码（至少 12 字符）<NInput v-model:value="password" type="password" :disabled="busy || props.disabled" :input-props="{ autocomplete: 'new-password', 'aria-label': '备份创建包密码' }" /></label>
      <NCheckbox v-model:checked="paused" :disabled="busy || props.disabled">已暂停其他外部写入程序</NCheckbox>
      <NButton size="small" :loading="busy" :disabled="props.disabled || !owner || [...password].length < 12 || owner === password || !paused" @click="createBackup">生成完整加密备份</NButton>
    </template>
    <NButton v-if="prepared" size="small" :loading="busy" :disabled="props.disabled" data-testid="ledger-import-backup-download" @click="save">下载 {{ prepared.filename }}</NButton>
    <NButton v-if="busy || ready || prepared" size="small" @click="cancel">取消备份操作</NButton>
    <NAlert v-if="notice" :show-icon="false" type="info">{{ notice }}</NAlert>
  </div>
</template>
<style scoped>
.backup-create { display: grid; gap: 8px; justify-items: start; }
label { display: grid; gap: 6px; width: min(100%, 360px); color: var(--text-muted); font-size: .85rem; }
</style>
