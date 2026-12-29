<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { NButton, NIcon } from 'naive-ui'
import { Book, FileText, Home2, Keyboard, LayoutGrid, Palette, Paperclip, Robot, Settings, Wallet, X } from '@vicons/tabler'
import { routeLocationKey, routerKey } from 'vue-router'
import { useAuth } from '../../composables/useAuth'
import { getVaultIdentityState } from '../../lib/vault-identity'
import { captureAuthSessionGeneration } from '../../lib/auth-session'
import { classifyDiaryPath } from '../../../shared/diaryProtocol'
import { scopeRootsFor } from '../../../shared/scopeProtocol'
import type { IntegrityIssue } from '../../../shared/knowledgeIntegrity'
import KnowledgeIntegrityDialog from './KnowledgeIntegrityDialog.vue'
import { useToast } from '../../composables/useToast'
import { useFocusTrap } from '../../composables/useFocusTrap'
import { useConfirm } from '../../composables/useConfirm'
import { useI18n } from '../../composables/useI18n'
import { getFallbackVaultFileChanges } from '../../composables/vault/context/fileChanges'
import { useOptionalVaultContext } from '../../composables/vault/context/useVaultContext'
import { workspaceDisplayNames } from '../../lib/workspace'
import {
  cleanDocumentFrontmatter,
  getFrontmatterCleanupPreview,
  getDocumentMetadataById,
  getMetadataMigrationStatus,
  restoreDocumentFrontmatter,
  type FrontmatterCleanupPreview,
  type MetadataMigrationSummary,
} from '../../lib/api'
import SettingsAiProfilesSection from './SettingsAiProfilesSection.vue'
import SettingsAiSpeechSection from './SettingsAiSpeechSection.vue'
import SettingsGeneralSection from './SettingsGeneralSection.vue'
import SettingsAppearanceSection from './SettingsAppearanceSection.vue'
import SettingsShortcutsSection from './SettingsShortcutsSection.vue'
import SettingsEditorSection from './SettingsEditorSection.vue'
import SettingsInstanceResetSection from './SettingsInstanceResetSection.vue'
import SettingsInstanceMigrationSection from './SettingsInstanceMigrationSection.vue'
import SettingsMetadataSection from './SettingsMetadataSection.vue'
import SettingsTagsSection from './SettingsTagsSection.vue'
import { AppShellContextKey } from '../../composables/appShellContext'
import LedgerBudgetManagement from '../ledger/LedgerBudgetManagement.vue'
import LedgerImportWorkspace from '../ledger/LedgerImportWorkspace.vue'
import SettingsLedgerAccountIconsSection from './SettingsLedgerAccountIconsSection.vue'
import SettingsLedgerCategoriesSection from './SettingsLedgerCategoriesSection.vue'
import SettingsLedgerTransactionRecycleBin from './SettingsLedgerTransactionRecycleBin.vue'
import SettingsDiaryMoodIconsSection from './SettingsDiaryMoodIconsSection.vue'
import SettingsAttachmentManagerSection from './SettingsAttachmentManagerSection.vue'
import SettingsDataIntegritySection from './SettingsDataIntegritySection.vue'
import SettingsBoardRecycleBin from './SettingsBoardRecycleBin.vue'
import type { AttachmentReference } from '../../../shared/attachmentProtocol'

const props = withDefaults(defineProps<{
  open: boolean
  initialSection?: 'ledger-exchange'
  /** Host-level guard supplied by the active embedded Settings page. */
  activeSectionCanLeave?: boolean
}>(), {
  activeSectionCanLeave: true,
})
const emit = defineEmits<{
  close: []
  locateIntegrityReference: [source: IntegrityIssue['source']]
  navigateReference: [reference: AttachmentReference, destination: 'owner' | 'source']
}>()

const toast = useToast()
const trap = useFocusTrap()
const { confirm } = useConfirm()
const { t } = useI18n()
const vaultContext = useOptionalVaultContext()
const shell = inject(AppShellContextKey, null)
const route = inject(routeLocationKey, null)
const router = inject(routerKey, null)
const auth = useAuth()
const { vaultId } = getVaultIdentityState()
const integrityOpen = ref(false)
const integrityInstance = ref(0)
const integrityTrigger = ref<InstanceType<typeof NButton> | null>(null)
let locateSequence = 0

function closeIntegrity() {
  locateSequence += 1
  integrityOpen.value = false
}

function restoreIntegrityFocus() {
  if (props.open && !integrityOpen.value) integrityTrigger.value?.$el.focus()
}

watch([
  () => props.open, () => route?.path, () => auth.state.value,
  () => auth.user.value?.id, () => auth.transitionKind.value, vaultId,
], () => {
  closeIntegrity()
  integrityInstance.value += 1
}, { flush: 'sync' })

async function locateIntegrityReference(source: IntegrityIssue['source']): Promise<void> {
  const request = ++locateSequence
  const session = captureAuthSessionGeneration()
  const current = () => request === locateSequence && props.open
    && integrityOpen.value && session === captureAuthSessionGeneration()
  try {
    const path = source.documentId
      ? (await getDocumentMetadataById(source.documentId))?.path
      : source.path
    if (!current()) return
    if (!path || classifyDiaryPath(path) !== 'outside'
      || scopeRootsFor('ledger').some(root => path === root || path.startsWith(root + '/'))) {
      toast.info(t('integrity.location_stale'))
      return
    }
    closeIntegrity()
    emit('locateIntegrityReference', { ...source, path })
  } catch {
    if (current()) toast.info(t('integrity.location_stale'))
  }
}

const aiSection = ref<{ canLeave: () => Promise<boolean>; editorOpen?: boolean } | null>(null)
const ledgerBudgetSection = ref<InstanceType<typeof LedgerBudgetManagement> | null>(null)
const ledgerImportSection = ref<InstanceType<typeof LedgerImportWorkspace> | null>(null)
const ledgerImportInstance = ref(0)

function canLeaveLedgerSection(): boolean {
  return !ledgerBudgetSection.value?.saving && (ledgerImportSection.value?.canLeave() ?? true)
}
// Settings is also mounted by the app shell, outside RouterView. A scoped
// global guard protects embedded operations from browser back/navigation.
const removeLedgerRouteGuard = router?.beforeEach(() => !props.open || canLeaveLedgerSection())
const modalRef = ref<HTMLElement | null>(null)
const migrationSummary = ref<MetadataMigrationSummary | null>(null)
const cleanupPreview = ref<FrontmatterCleanupPreview | null>(null)
const previewing = ref(false)
const mutatingMetadata = ref(false)
const cleanedPaths = ref<string[]>([])

const CATEGORIES = {
  general: { label: 'settings.category_general', icon: Home2, sections: [
    { id: 'general', label: 'settings.category_general' },
  ] },
  appearance: { label: 'appearance.title', icon: Palette, sections: [
    { id: 'appearance', label: 'appearance.title' },
  ] },
  shortcuts: { label: 'shortcuts.title', icon: Keyboard, sections: [
    { id: 'shortcuts', label: 'shortcuts.title' },
  ] },
  ai: { label: 'settings.ai', icon: Robot, sections: [
    { id: 'ai-profiles', label: 'settings.ai_profiles' },
    { id: 'ai-speech', label: 'settings.ai_speech' },
  ] },
  note: { workspaceName: 'note', icon: FileText, sections: [
    { id: 'editor', label: 'settings.editor' },
    { id: 'tags', label: 'settings.tags' },
  ] },
  diary: { workspaceName: 'diary', icon: Book, sections: [
    { id: 'diary-mood-icons', label: 'settings.diary_mood_icons' },
  ] },
  ledger: { workspaceName: 'ledger', icon: Wallet, sections: [
    { id: 'ledger-budget', label: 'ledger.budget.title' },
    { id: 'ledger-categories', label: 'settings.ledger_categories' },
    { id: 'ledger-account-icons', label: 'settings.ledger_account_icons' },
    { id: 'ledger-transaction-recycle-bin', label: 'settings.ledger_transaction_recycle_bin' },
    { id: 'ledger-exchange', label: 'settings.ledger_exchange' },
  ] },
  board: { label: 'board.title', icon: LayoutGrid, sections: [
    { id: 'board-recycle-bin', label: 'board.trash_title' },
  ] },
  attachments: { label: 'settings.category_attachments', icon: Paperclip, sections: [
    { id: 'attachments', label: 'settings.category_attachments' },
  ] },
  maintenance: { label: 'settings.category_maintenance', icon: Settings, sections: [
    { id: 'metadata', label: 'settings.metadata' },
    { id: 'data-integrity', label: 'data_integrity.title' },
    { id: 'instance-migration', label: 'migration.title' },
    { id: 'instance-reset', label: 'reset.title' },
  ] },
} as const

type CategoryId = keyof typeof CATEGORIES
const categoryIds = Object.keys(CATEGORIES) as CategoryId[]
type SectionId = (typeof CATEGORIES)[CategoryId]['sections'][number]['id']

const activeCategory = ref<CategoryId>('general')
const rememberedSections = ref<Partial<Record<CategoryId, SectionId>>>({})
const sections = computed(() => CATEGORIES[activeCategory.value].sections)
const active = computed(() => rememberedSections.value[activeCategory.value] ?? sections.value[0].id)
function categoryLabel(id: CategoryId): string {
  const category = CATEGORIES[id]
  return 'workspaceName' in category
    ? workspaceDisplayNames[category.workspaceName]
    : t(category.label)
}
const closeButton = ref<InstanceType<typeof NButton> | null>(null)
const detailRef = ref<HTMLElement | null>(null)
let leaving = false

// Submitting a budget disables the focused Save button; once the operation
// finishes, return lost focus to the existing subpage tab so Escape and Tab
// continue to work inside Settings.
watch(() => ledgerBudgetSection.value?.saving ?? false, (saving, wasSaving) => {
  if (saving || !wasSaving || !props.open || active.value !== 'ledger-budget') return
  const focused = document.activeElement
  const modal = modalRef.value
  if (modal && (focused === document.body || (modal.contains(focused) && focused?.matches(':disabled')))) {
    modal.querySelector<HTMLElement>('.settings-subnav [aria-current]')?.focus()
  }
}, { flush: 'post' })

async function load() {
  const migration = await getMetadataMigrationStatus().catch(() => null)
  if (!props.open) return
  migrationSummary.value = migration?.summary ?? null
  cleanedPaths.value = migration?.cleanedPaths ?? []
}

async function reloadMetadataStatus() {
  const migration = await getMetadataMigrationStatus()
  migrationSummary.value = migration.summary
  cleanedPaths.value = migration.cleanedPaths
  cleanupPreview.value = await getFrontmatterCleanupPreview()
}

function publishChanges(result: { changed: Array<{ path: string; newRaw: string; newMtime: number }> }) {
  const publishChange = vaultContext?.fileChanges.publish ?? getFallbackVaultFileChanges().publish
  for (const change of result.changed) publishChange({ ...change, kind: 'write' })
}

async function removeFrontmatter() {
  const paths = cleanupPreview.value?.candidates.map((item) => item.path) ?? []
  if (!paths.length) return
  const ok = await confirm(
    t('settings.remove_confirm', { count: paths.length }),
    t('settings.remove_detail'),
  )
  if (!ok) return
  mutatingMetadata.value = true
  try {
    const result = await cleanDocumentFrontmatter(paths)
    publishChanges(result)
    await reloadMetadataStatus()
    if (result.failed.length) toast.error(t('settings.operation_failed_count', { count: result.failed.length }))
    if (result.changed.length) toast.success(t('settings.cleaned_count', { count: result.changed.length }))
  } catch (e: any) {
    toast.error(t('settings.remove_failed', { error: e.message ?? t('common.unknown_error') }))
  } finally {
    mutatingMetadata.value = false
  }
}

async function restoreOriginalFrontmatter() {
  if (!cleanedPaths.value.length) return
  const paths = [...cleanedPaths.value]
  const ok = await confirm(
    t('settings.restore_confirm', { count: paths.length }),
    t('settings.restore_detail'),
  )
  if (!ok) return
  mutatingMetadata.value = true
  try {
    const result = await restoreDocumentFrontmatter(paths, 'original')
    publishChanges(result)
    await reloadMetadataStatus()
    if (result.failed.length) toast.error(t('settings.operation_failed_count', { count: result.failed.length }))
    if (result.changed.length) toast.success(t('settings.restored_count', { count: result.changed.length }))
  } catch (e: any) {
    toast.error(t('settings.restore_failed', { error: e.message ?? t('common.unknown_error') }))
  } finally {
    mutatingMetadata.value = false
  }
}

async function previewCleanup() {
  previewing.value = true
  try {
    cleanupPreview.value = await getFrontmatterCleanupPreview()
  } catch (e: any) {
    toast.error(t('settings.cleanup_failed', { error: e.message ?? t('common.unknown_error') }))
  } finally {
    previewing.value = false
  }
}

function openSettings() {
  activeCategory.value = props.initialSection === 'ledger-exchange' ? 'ledger' : 'general'
  rememberedSections.value = props.initialSection === 'ledger-exchange' ? { ledger: 'ledger-exchange' } : {}
  trap.activate()
  void nextTick(() => closeButton.value?.$el.focus())
  void load()
}

watch(() => props.open, (open) => {
  if (open) openSettings()
  else void trap.deactivate()
})

onMounted(() => {
  if (props.open) openSettings()
})

function onKeydown(e: KeyboardEvent) {
  if (e.defaultPrevented || integrityOpen.value || aiSection.value?.editorOpen) return
  if (e.key === 'Escape') {
    e.preventDefault()
    closeSettings()
    return
  }
  if (e.key === 'Tab') {
    trap.onTab(() => modalRef.value, e)
  }
}

async function leaveSection(action: () => void): Promise<void> {
  const modal = modalRef.value
  if (!modal || leaving || !canLeaveLedgerSection() || (active.value === 'tags' && !props.activeSectionCanLeave)) return
  leaving = true
  try {
    if (aiSection.value && !await aiSection.value.canLeave()) return
    if (props.open && modalRef.value === modal) action()
  } finally {
    leaving = false
  }
}

const attachmentPath = ref('')
async function navigate(category: CategoryId, section: SectionId, imagePath = ''): Promise<void> {
  if (category === activeCategory.value && section === active.value) return
  await leaveSection(() => {
    attachmentPath.value = imagePath
    rememberedSections.value[category] = section
    activeCategory.value = category
    void nextTick(() => {
      if (detailRef.value) detailRef.value.scrollTop = 0
      const modal = modalRef.value
      if (modal && !modal.contains(document.activeElement)) {
        const target = modal.querySelector<HTMLElement>('.settings-subnav [aria-current]') ?? closeButton.value?.$el
        target?.focus()
      }
    })
  })
}

function selectCategory(category: CategoryId) {
  return navigate(category, rememberedSections.value[category] ?? CATEGORIES[category].sections[0].id)
}

function onCategoryChange(event: Event) {
  const select = event.target as HTMLSelectElement
  const category = select.value as CategoryId
  // Keep the committed selection visible if the leave guard rejects the change.
  select.value = activeCategory.value
  void selectCategory(category)
}

function closeSettings() {
  return leaveSection(() => emit('close'))
}

function reopenLedgerImport() {
  if (!props.open || active.value !== 'ledger-exchange' || auth.state.value !== 'authenticated'
    || auth.transitionKind.value !== null || !canLeaveLedgerSection()) return
  // Remount only this disposed controller; its existing tab-local recovery
  // record is read again, never silently replayed or discarded.
  ledgerImportInstance.value += 1
  void nextTick(() => {
    if (!props.open || active.value !== 'ledger-exchange') return
    if (detailRef.value) detailRef.value.scrollTop = 0
    modalRef.value?.querySelector<HTMLElement>('.settings-subnav [aria-current]')?.focus()
  })
}

onBeforeUnmount(() => {
  removeLedgerRouteGuard?.()
  closeIntegrity()
  void trap.deactivate()
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="settings-backdrop"
      role="presentation"
      @click.self="closeSettings"
      @keydown="onKeydown"
      tabindex="-1"
    >
      <section
        ref="modalRef"
        class="settings-modal"
        :class="{ 'is-attachment-manager': active === 'attachments' }"
        role="dialog"
        aria-modal="true"
        :aria-label="t('settings.title')"
        :inert="integrityOpen || aiSection?.editorOpen"
      >
        <header class="settings-header">
          <h2>{{ t('settings.title') }}</h2>
          <NButton
            attr-type="button"
            size="small"
            quaternary
            circle
            :bordered="false"
            ref="closeButton"
            class="settings-icon-btn"
            :title="t('settings.close')"
            :aria-label="t('settings.close')"
            @click="closeSettings"
          ><NIcon aria-hidden="true"><X /></NIcon></NButton>
        </header>

        <div class="settings-body">
          <nav class="settings-nav" :aria-label="t('settings.title')">
            <div class="settings-category-list">
              <NButton
                v-for="(category, id) in CATEGORIES"
                :key="id"
                attr-type="button"
                text
                class="settings-nav-item"
                :class="{ active: activeCategory === id }"
                :aria-current="activeCategory === id ? 'true' : undefined"
                @click="selectCategory(id)"
              >
                <NIcon class="settings-nav-icon" aria-hidden="true"><component :is="category.icon" /></NIcon>
                <span>{{ categoryLabel(id) }}</span>
              </NButton>
            </div>
            <select
              class="settings-category-select"
              :aria-label="t('settings.categories')"
              :value="activeCategory"
              @change="onCategoryChange"
            >
              <option v-for="id in categoryIds" :key="id" :value="id">{{ categoryLabel(id) }}</option>
            </select>
          </nav>

          <div class="settings-main">
            <nav
              v-if="sections.length > 1"
              class="settings-subnav"
              :aria-label="categoryLabel(activeCategory)"
            >
              <NButton
                v-for="section in sections"
                :key="section.id"
                attr-type="button"
                text
                :aria-current="active === section.id ? 'page' : undefined"
                @click="navigate(activeCategory, section.id)"
              >{{ t(section.label) }}</NButton>
            </nav>
            <div ref="detailRef" class="settings-detail"
              :class="{ 'is-maintenance': activeCategory === 'maintenance', 'is-board': activeCategory === 'board' }" role="region" aria-live="polite">
              <SettingsGeneralSection v-if="active === 'general'" />
              <SettingsAppearanceSection v-else-if="active === 'appearance'" />
              <SettingsShortcutsSection v-else-if="active === 'shortcuts'" />
              <SettingsAttachmentManagerSection
                v-else-if="active === 'attachments'"
                :initial-image-path="attachmentPath"
                @navigate-reference="(reference, destination) => emit('navigateReference', reference, destination)"
              />
              <SettingsDataIntegritySection v-else-if="active === 'data-integrity'"
                @open-attachment="navigate('attachments', 'attachments', $event)">
                <template #note-reference-action>
                  <NButton ref="integrityTrigger" size="small" @click="integrityOpen = true">{{ t('data_integrity.check') }}</NButton>
                </template>
              </SettingsDataIntegritySection>
              <SettingsBoardRecycleBin v-else-if="active === 'board-recycle-bin'" />
              <SettingsInstanceMigrationSection v-else-if="active === 'instance-migration'" />
              <SettingsInstanceResetSection v-else-if="active === 'instance-reset'" />
              <SettingsAiProfilesSection v-else-if="active === 'ai-profiles'" ref="aiSection" />
              <SettingsAiSpeechSection v-else-if="active === 'ai-speech'" ref="aiSection" />
              <SettingsEditorSection v-else-if="active === 'editor'" />
              <SettingsMetadataSection
                v-else-if="active === 'metadata'"
                :migrationSummary="migrationSummary"
                :cleanupPreview="cleanupPreview"
                :cleanedPaths="cleanedPaths"
                :previewing="previewing"
                :mutatingMetadata="mutatingMetadata"
                @preview="previewCleanup"
                @restore="restoreOriginalFrontmatter"
                @remove="removeFrontmatter"
              />
              <LedgerBudgetManagement v-else-if="active === 'ledger-budget'" ref="ledgerBudgetSection" settings-hosted
                @navigate="closeSettings" @saved="shell?.notifyLedgerBudgetSaved?.()" />
              <LedgerImportWorkspace v-else-if="active === 'ledger-exchange'" :key="ledgerImportInstance" ref="ledgerImportSection"
                @applied="shell?.notifyLedgerBudgetSaved?.()" @reopen="reopenLedgerImport" />
              <SettingsLedgerAccountIconsSection v-else-if="active === 'ledger-account-icons'" />
              <SettingsLedgerCategoriesSection v-else-if="active === 'ledger-categories'" />
              <SettingsLedgerTransactionRecycleBin v-else-if="active === 'ledger-transaction-recycle-bin'" />
              <SettingsDiaryMoodIconsSection v-else-if="active === 'diary-mood-icons'" />
              <SettingsTagsSection v-else>
                <slot name="tags" />
              </SettingsTagsSection>
            </div>
          </div>
        </div>
      </section>
    </div>
  </Teleport>
  <KnowledgeIntegrityDialog
    v-if="open"
    :key="integrityInstance"
    :open="integrityOpen"
    @close="closeIntegrity"
    @after-leave="restoreIntegrityFocus"
    @locate="locateIntegrityReference"
  />
</template>
