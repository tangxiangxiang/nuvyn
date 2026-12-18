<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { NButton, NCard, NInput, NModal, NUpload, type UploadFileInfo } from 'naive-ui'
import { LEDGER_ACCOUNT_ICON_SVG_MAX_BYTES, LEDGER_DEFAULT_ACCOUNT_ICONS, type LedgerAccountIcon as AccountIcon } from '../../../shared/ledgerProtocol'
import { sanitizeStaticNoteSvg } from '../../../shared/noteSvg'
import { useLedgerAccountIconPreferences } from '../../composables/useLedgerAccountIconPreferences'
import { useSettingsIconManagement } from '../../composables/useSettingsIconManagement'
import { useLedgerStore } from '../../features/ledger/ledgerStore'
import { useConfirm } from '../../composables/useConfirm'
import { useToast } from '../../composables/useToast'
import LedgerAccountIcon from '../ledger/LedgerAccountIcon.vue'

const preferences = useLedgerAccountIconPreferences()
const ledgerStore = useLedgerStore()
const { confirm } = useConfirm()
const toast = useToast()
const options: ReadonlyArray<{ value: AccountIcon; label: string }> = [
  { value: 'wallet', label: '钱包' },
  { value: 'credit_card', label: '信用卡' },
  { value: 'cash', label: '现金' },
  { value: 'building_bank', label: '银行' },
  { value: 'briefcase', label: '其他' },
]
const enabled = (value: AccountIcon) => preferences.availableIcons.value.includes(value)
const protectedIcons = new Set<AccountIcon>(LEDGER_DEFAULT_ACCOUNT_ICONS)
const isProtected = (icon: AccountIcon) => protectedIcons.has(icon) || icon.startsWith('custom_builtin_')
const hasMultipleIcons = computed(() => preferences.availableIcons.value.length > 1)
const isCustom = (icon: AccountIcon) => icon.startsWith('custom_') && !isProtected(icon)
const iconReferences = computed(() => {
  const references = new Map<AccountIcon, string[]>()
  function add(icon: AccountIcon | null | undefined, label: string): void {
    if (!icon || !isCustom(icon)) return
    const existing = references.get(icon)
    if (existing) existing.push(label)
    else references.set(icon, [label])
  }
  for (const account of ledgerStore.accounts.value) add(account.icon, `${account.archivedAt !== null ? '已归档' : ''}账户「${account.name}」`)
  for (const category of ledgerStore.categories.value) add(category.icon, `${category.archivedAt !== null ? '已归档' : ''}交易分类「${category.name}」`)
  return references
})
const canDelete = (icon: AccountIcon) => isCustom(icon)
  && hasMultipleIcons.value
  && preferences.defaultIcon.value !== icon
  && !iconReferences.value.has(icon)
const builtinLabels = Object.fromEntries(options.map(({ value, label }) => [value, label]))
const allOptions = computed(() => preferences.availableIcons.value.map((value, index) => ({
  value,
  label: preferences.customIconNames.value[value] || builtinLabels[value] || `自定义图标 ${index + 1}`,
})))
const archivedOptions = computed(() => preferences.archivedIcons.value.map((value, index) => ({
  value,
  label: preferences.customIconNames.value[value] || builtinLabels[value] || `自定义图标 ${index + 1}`,
})))
const uploadError = ref('')
const showRecycleBin = ref(false)
const iconActionId = ref<AccountIcon | null>(null)
const { managing, startHold, cancelHold, consumeHoldClick, enterManaging, stopManaging } = useSettingsIconManagement<AccountIcon>()
const edit = ref<{ id: AccountIcon; label: string; version: number | null } | null>(null)
const editName = ref('')
const editSvg = ref<string | null>(null)
const editError = ref('')
const editSaving = ref(false)
const editReading = ref(false)
let uploadRequest = 0
const editCanRestore = computed(() => edit.value !== null && isProtected(edit.value.id)
  && !!preferences.getCustomIcon(edit.value.id) && editSvg.value !== null)

const editDeleteHint = computed(() => {
  const icon = edit.value?.id
  if (!icon || !isCustom(icon)) return ''
  const references = iconReferences.value.get(icon) ?? []
  const reasons = []
  if (preferences.defaultIcon.value === icon) reasons.push('它是新账户的默认图标')
  if (references.length) {
    const names = references.slice(0, 3).join('、')
    reasons.push(`仍被${names}${references.length > 3 ? `等 ${references.length} 项` : ''}使用`)
  }
  if (reasons.length) return `无法移入回收站：${reasons.join('，')}。请先改用其他图标。`
  return hasMultipleIcons.value ? '' : '至少保留一个账户图标。'
})

onMounted(() => {
  void ledgerStore.bootstrap()
})

async function readSvg(file: UploadFileInfo): Promise<string> {
  const raw = file.file
  if (!raw || !raw.name.toLowerCase().endsWith('.svg')) throw new Error('请选择有效的 SVG 文件。')
  if (raw.size > LEDGER_ACCOUNT_ICON_SVG_MAX_BYTES) throw new Error('SVG 文件不能超过 256 KB。')
  try {
    const svg = sanitizeStaticNoteSvg(new Uint8Array(await raw.arrayBuffer()))
    if (svg.byteLength > LEDGER_ACCOUNT_ICON_SVG_MAX_BYTES) throw new Error()
    return new TextDecoder().decode(svg)
  } catch {
    throw new Error('请选择有效的静态 SVG，不能包含外部资源。')
  }
}

async function addSvgFile({ file }: { file: UploadFileInfo }): Promise<void> {
  uploadError.value = ''
  try {
    const svg = await readSvg(file)
    await preferences.addCustomIcon(svg, file.name.replace(/\.svg$/i, ''))
  } catch (error) {
    uploadError.value = error instanceof Error ? error.message : '图标未保存，请重试。'
  }
}

function activateIcon(option: { value: AccountIcon; label: string }, event: MouseEvent): void {
  cancelHold()
  if (consumeHoldClick() && event.detail !== 0) return
  if (managing.value) {
    openEdit(option)
  } else if (preferences.defaultIcon.value !== option.value) {
    void preferences.persist({ defaultIcon: option.value }).catch(() => {
      uploadError.value = '默认图标未保存，请重试。'
    })
  }
}

function openEdit(option: { value: AccountIcon; label: string }): void {
  editName.value = option.label
  editSvg.value = preferences.getCustomIcon(option.value) ?? null
  editError.value = ''
  edit.value = { id: option.value, label: option.label, version: preferences.settingsVersion.value }
}

function closeEdit(): void {
  if (editSaving.value) return
  uploadRequest++
  editReading.value = false
  edit.value = null
  editSvg.value = null
}

async function changeEditSvg({ file }: { file: UploadFileInfo }): Promise<void> {
  const request = ++uploadRequest
  editReading.value = true
  editError.value = ''
  try {
    const svg = await readSvg(file)
    if (request === uploadRequest && edit.value) editSvg.value = svg
  } catch (error) {
    if (request === uploadRequest && edit.value) editError.value = (error as Error).message
  } finally {
    if (request === uploadRequest) editReading.value = false
  }
}

async function saveEdit(): Promise<void> {
  const target = edit.value
  if (!target || editSaving.value || editReading.value) return
  uploadRequest++
  const name = isProtected(target.id) ? undefined : editName.value.trim()
  if (name === '') return
  editSaving.value = true
  editError.value = ''
  try {
    await preferences.saveIcon(target.id, editSvg.value, name, target.version)
    editSaving.value = false
    closeEdit()
  } catch {
    editError.value = '图标未保存。请重新打开编辑窗口后重试。'
    await preferences.load().catch(() => undefined)
  } finally {
    editSaving.value = false
  }
}

async function permanentlyDeleteIcon(option: { value: AccountIcon; label: string }): Promise<void> {
  if (iconActionId.value !== null) return
  const confirmed = await confirm(
    `永久删除图标「${option.label}」？`,
    '删除后无法恢复，只能重新上传 SVG 图标。',
    { confirmLabel: '永久删除', cancelLabel: '取消', destructive: true },
  )
  if (!confirmed) return
  iconActionId.value = option.value
  try {
    await preferences.deleteIcon(option.value)
    toast.success('图标已永久删除')
  } catch {
    uploadError.value = '图标没有删除，请稍后重试。'
  } finally {
    iconActionId.value = null
  }
}

async function restoreArchivedIcon(option: { value: AccountIcon }): Promise<void> {
  if (iconActionId.value !== null) return
  iconActionId.value = option.value
  try {
    await preferences.restoreIcon(option.value)
    toast.success('图标已恢复')
  } catch {
    uploadError.value = '图标没有恢复，请稍后重试。'
  } finally {
    iconActionId.value = null
  }
}

</script>

<template>
  <section class="settings-section" aria-labelledby="settings-ledger-account-icons-title">
    <header class="settings-section-header">
      <div>
        <h3 id="settings-ledger-account-icons-title">账户图标</h3>
        <p>管理新账户使用的默认图标；已有账户不会被自动修改。</p>
      </div>
      <div class="settings-section-actions">
        <NButton data-testid="settings-ledger-account-icons-recycle-bin" size="small" secondary @click="showRecycleBin = true">回收站 {{ archivedOptions.length }}</NButton>
        <NButton size="small" secondary @click="managing ? stopManaging() : enterManaging()">{{ managing ? '完成' : '编辑' }}</NButton>
        <NUpload accept=".svg,image/svg+xml" :show-file-list="false" :default-upload="false" @change="addSvgFile">
          <NButton type="primary" size="small">＋ 添加图标</NButton>
        </NUpload>
        <span v-if="uploadError" class="settings-ledger-icon-upload-error" role="alert">{{ uploadError }}</span>
      </div>
    </header>
    <div class="settings-section-body">
      <div class="settings-card settings-ledger-icon-card">
        <h4 class="settings-card-title">账户图标</h4>
        <div class="settings-ledger-icon-options ledger-scroll-area" role="radiogroup" aria-label="默认账户图标" @click.self="stopManaging">
          <button v-for="option in allOptions" v-show="enabled(option.value)" :key="option.value" type="button" class="settings-ledger-icon-option" :class="{ 'is-system': isProtected(option.value) }" :aria-label="option.label" :aria-checked="preferences.defaultIcon.value === option.value" role="radio" @pointerdown="startHold" @pointerup="cancelHold" @pointerleave="cancelHold" @pointercancel="cancelHold" @contextmenu.prevent="enterManaging" @click="activateIcon(option, $event)">
            <span class="settings-ledger-icon-glyph" aria-hidden="true">
              <LedgerAccountIcon :icon="option.value" :size="20" />
            </span>
            <span class="settings-ledger-icon-label" :title="option.label">{{ option.label }}</span>
            <span v-if="managing && canDelete(option.value)" class="settings-ledger-icon-delete" aria-hidden="true" @click.stop="void preferences.removeIcon(option.value).catch(() => uploadError = '图标未移入回收站，请重试。')">×</span>
          </button>
        </div>
      </div>
    </div>
  </section>

  <NModal :show="edit !== null" :z-index="10000" :mask-closable="!editSaving" :close-on-esc="!editSaving" @update:show="(show) => { if (!show) closeEdit() }">
    <NCard v-if="edit" class="settings-ledger-icon-edit-modal" role="dialog" aria-modal="true" aria-label="编辑图标" :title="edit.label">
      <div class="settings-ledger-icon-preview">
        <LedgerAccountIcon :icon="edit.id" :preview-svg="editSvg" :size="32" />
        <NUpload accept=".svg,image/svg+xml" :show-file-list="false" :default-upload="false" :disabled="editSaving" @change="changeEditSvg">
          <NButton size="small">更换图标</NButton>
        </NUpload>
        <NButton v-if="editCanRestore" size="small" quaternary :disabled="editSaving" @click="uploadRequest++; editReading = false; editSvg = null; editError = ''">恢复默认</NButton>
      </div>
      <NInput v-if="!isProtected(edit.id)" v-model:value="editName" aria-label="图标名称" :disabled="editSaving" />
      <p v-if="editDeleteHint" class="settings-ledger-icon-delete-hint">{{ editDeleteHint }}</p>
      <span v-if="editError" class="settings-ledger-icon-upload-error" role="alert">{{ editError }}</span>
      <template #footer>
        <div class="settings-ledger-icon-edit-actions">
          <NButton size="small" :disabled="editSaving" @click="closeEdit">取消</NButton>
          <NButton size="small" type="primary" :loading="editSaving" :disabled="editReading || !editName.trim()" @click="saveEdit">保存</NButton>
        </div>
      </template>
    </NCard>
  </NModal>

  <NModal v-model:show="showRecycleBin" :z-index="10000" :mask-closable="true" :auto-focus="false">
    <NCard class="settings-ledger-icon-recycle-modal" data-testid="settings-ledger-account-icons-recycle-modal" :bordered="false" size="small" role="dialog" aria-modal="true" aria-labelledby="settings-ledger-icon-recycle-title">
      <template #header>
        <span id="settings-ledger-icon-recycle-title">回收站 <span class="settings-ledger-icon-recycle-count">{{ archivedOptions.length }}</span></span>
      </template>
      <template #header-extra>
        <NButton class="settings-ledger-icon-recycle-close" quaternary circle size="small" aria-label="关闭回收站" @click="showRecycleBin = false">×</NButton>
      </template>
      <p class="settings-ledger-icon-recycle-hint">已删除图标可恢复或永久删除。</p>
      <div class="settings-ledger-icon-recycle-content ledger-scroll-area">
        <div v-if="archivedOptions.length" class="settings-ledger-icon-recycle-options" role="list">
          <div v-for="option in archivedOptions" :key="option.value" class="settings-ledger-icon-recycle-option" role="listitem">
            <span class="settings-ledger-icon-glyph" aria-hidden="true"><LedgerAccountIcon :icon="option.value" :size="20" /></span>
            <span class="settings-ledger-icon-label" :title="option.label">{{ option.label }}</span>
            <span class="settings-ledger-icon-recycle-actions">
              <NButton class="settings-ledger-icon-recycle-action" attr-type="button" size="small" :bordered="false" :disabled="iconActionId !== null" @click="restoreArchivedIcon(option)">恢复</NButton>
              <NButton v-if="!isProtected(option.value)" class="settings-ledger-icon-recycle-action settings-ledger-icon-recycle-danger" attr-type="button" type="error" secondary size="small" :disabled="iconActionId !== null" @click="permanentlyDeleteIcon(option)">永久删除</NButton>
            </span>
          </div>
        </div>
        <p v-else class="settings-ledger-icon-recycle-empty">回收站为空</p>
      </div>
    </NCard>
  </NModal>
</template>

<style scoped>
.settings-section { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.settings-section-body { flex: 1 1 auto; min-height: 0; }
.settings-ledger-icon-card { display: flex; flex-direction: column; height: 100%; box-sizing: border-box; }
.settings-ledger-icon-options { display: grid; flex: 1 1 auto; grid-template-columns: repeat(5, minmax(0, 1fr)); align-content: start; gap: 10px; height: 70%; min-height: 0; box-sizing: border-box; overflow-y: auto; padding: 8px 10px 8px 2px; }
.settings-ledger-icon-edit-modal { width: min(400px, calc(100vw - 32px)); }
.settings-ledger-icon-preview { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; margin-bottom: 8px; }
.settings-ledger-icon-preview :deep(.n-upload) { width: auto; }
.settings-ledger-icon-edit-actions { display: flex; justify-content: flex-end; gap: 8px; }
.settings-ledger-icon-option { position: relative; display: inline-flex; width: 100%; min-width: 0; min-height: 40px; box-sizing: border-box; align-items: center; justify-content: flex-start; gap: 7px; padding: 6px 12px; overflow: visible; border: 1px solid var(--border); border-radius: 8px; background: transparent; color: var(--text-muted); cursor: pointer; font: inherit; text-align: left; transform-origin: 50% 55%; }
.settings-ledger-icon-option.is-system { border-color: color-mix(in srgb, var(--accent) 24%, var(--border)); }
.settings-ledger-icon-glyph { display: grid; width: 22px; height: 22px; flex: 0 0 22px; place-items: center; }
.settings-ledger-icon-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.settings-ledger-icon-delete-hint { margin: 8px 0 0; color: var(--text-muted); font-size: .78rem; overflow-wrap: anywhere; }
.settings-ledger-icon-delete { position: absolute; top: 0; right: 0; display: inline-flex; align-items: center; justify-content: center; width: 15px; height: 15px; border: 2px solid var(--surface); border-radius: 50%; background: #ef4444; color: #fff; box-shadow: 0 1px 3px rgb(0 0 0 / 18%); font-size: 11px; font-weight: 700; line-height: 1; cursor: pointer; transform: translate(38%, -38%); }
.settings-ledger-icon-upload-error { color: #dc4c4c; font-size: .75rem; }
.settings-ledger-icon-recycle-modal { --settings-icon-surface: var(--bg-soft); width: min(520px, calc(100vw - 32px)); max-height: min(560px, calc(100vh - 64px)); overflow: hidden; border: 1px solid var(--border); border-radius: 14px; background: var(--settings-icon-surface); color: var(--text-h); box-shadow: 0 18px 48px rgb(0 0 0 / 22%); }
.settings-ledger-icon-recycle-modal :deep(.n-card__header) { padding: 14px 18px 4px; }
.settings-ledger-icon-recycle-modal :deep(.n-card__content) { display: flex; min-height: 0; flex-direction: column; padding: 0 18px 16px; }
.settings-ledger-icon-recycle-close { color: var(--text-muted); font-size: 20px; }
.settings-ledger-icon-recycle-count { display: inline-flex; min-width: 20px; height: 20px; align-items: center; justify-content: center; padding: 0 6px; border-radius: 10px; background: color-mix(in srgb, var(--accent) 10%, transparent); color: var(--accent); font-size: .72rem; font-weight: 650; }
.settings-ledger-icon-recycle-hint { margin: 2px 0 8px; color: var(--text-muted); font-size: .75rem; line-height: 1.35; }
.settings-ledger-icon-recycle-content { min-height: 0; overflow-y: auto; }
.settings-ledger-icon-recycle-options { display: grid; }
.settings-ledger-icon-recycle-option { display: flex; min-width: 0; min-height: 32px; align-items: center; gap: 8px; padding: 3px 0; border-top: 1px solid var(--border); box-sizing: border-box; }
.settings-ledger-icon-recycle-option:first-child { border-top: 0; }
.settings-ledger-icon-recycle-actions { display: flex; flex: 0 0 auto; align-items: center; gap: 6px; margin-left: auto; }
.settings-ledger-icon-recycle-action { min-width: 52px; min-height: 28px; padding: 0 8px; }
.settings-ledger-icon-recycle-danger { min-width: 76px; }
.settings-ledger-icon-recycle-empty { margin: 0; padding: 14px 0 2px; color: var(--text-muted); font-size: .78rem; }

@media (max-width: 900px) {
  .settings-ledger-icon-options { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}

@media (max-width: 560px) {
  .settings-ledger-icon-options { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

</style>
