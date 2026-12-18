import { ref } from 'vue'
import { LEDGER_BUILTIN_ACCOUNT_ICON_NAMES, LEDGER_DEFAULT_ACCOUNT_ICONS, isRemovableLedgerAccountIcon, mergeLedgerAccountIconCatalog } from '../../shared/ledgerProtocol'
import type { LedgerAccountIcon, LedgerAccountIconConfig } from '../../shared/ledgerProtocol'
import { getLedgerSettings, patchLedgerSettings } from '../features/ledger/api'

const defaultIcon = ref<LedgerAccountIcon>('wallet')
const availableIcons = ref<LedgerAccountIcon[]>([...LEDGER_DEFAULT_ACCOUNT_ICONS])
const archivedIcons = ref<LedgerAccountIcon[]>([])
const customIcons = ref<Record<string, string>>({})
const customIconNames = ref<Record<string, string>>({})
const settingsVersion = ref<number | null>(null)
let loadPromise: Promise<void> | null = null

function hydrate(config?: LedgerAccountIconConfig, version?: number): void {
  if (!config) return
  defaultIcon.value = config.defaultIcon
  availableIcons.value = mergeLedgerAccountIconCatalog(config.availableIcons, config.archivedIcons ?? [], config.customIconNames)
  archivedIcons.value = [...new Set(config.archivedIcons ?? [])]
  customIcons.value = { ...config.customIcons }
  customIconNames.value = { ...config.customIconNames }
  if (version !== undefined) settingsVersion.value = version
}

async function loadSettings(): Promise<void> {
  const settings = await getLedgerSettings()
  if (settings === null) return
  hydrate(settings.accountIcons, settings.version)
}

function load(): Promise<void> {
  if (loadPromise !== null) return loadPromise
  loadPromise = loadSettings().finally(() => {
    loadPromise = null
  })
  return loadPromise
}

async function persist(changes?: Partial<LedgerAccountIconConfig>, expectedVersion = settingsVersion.value): Promise<void> {
  if (expectedVersion === null || expectedVersion !== settingsVersion.value) {
    throw new Error('Account icon settings changed')
  }
  const settings = await patchLedgerSettings({
    expectedVersion,
    accountIcons: { defaultIcon: defaultIcon.value, availableIcons: availableIcons.value, archivedIcons: archivedIcons.value, customIcons: customIcons.value, customIconNames: customIconNames.value, ...changes },
  })
  hydrate(settings.accountIcons, settings.version)
}

async function saveIcon(icon: LedgerAccountIcon, svg: string | null, name: string | undefined, version: number | null): Promise<void> {
  if (!availableIcons.value.includes(icon)) throw new Error('Account icon is not available')
  const icons = { ...customIcons.value }
  if (svg === null) delete icons[icon]
  else icons[icon] = svg
  await persist({
    customIcons: icons,
    ...(name === undefined ? {} : { customIconNames: { ...customIconNames.value, [icon]: name } }),
  }, version)
}

async function removeIcon(icon: LedgerAccountIcon): Promise<void> {
  if (!isRemovableLedgerAccountIcon(icon)) return
  if (defaultIcon.value === icon || availableIcons.value.length <= 1) return
  await persist({
    availableIcons: availableIcons.value.filter((item) => item !== icon),
    archivedIcons: [...new Set([...archivedIcons.value, icon])],
  })
}

async function restoreIcon(icon: LedgerAccountIcon): Promise<void> {
  if (!archivedIcons.value.includes(icon)) return
  await persist({
    archivedIcons: archivedIcons.value.filter((item) => item !== icon),
    availableIcons: [...availableIcons.value, icon],
  })
}

async function deleteIcon(icon: LedgerAccountIcon): Promise<void> {
  if (!archivedIcons.value.includes(icon) || !isRemovableLedgerAccountIcon(icon)) return
  const { [icon]: _removed, ...remainingNames } = customIconNames.value
  const { [icon]: _removedSvg, ...remainingIcons } = customIcons.value
  await persist({
    archivedIcons: archivedIcons.value.filter((item) => item !== icon),
    customIconNames: remainingNames,
    customIcons: remainingIcons,
  })
}

async function addCustomIcon(svg: string, name: string): Promise<void> {
  const id = `custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}` as const
  await persist({
    availableIcons: [...availableIcons.value, id],
    customIcons: { ...customIcons.value, [id]: svg },
    customIconNames: { ...customIconNames.value, [id]: name.trim() || '自定义图标' },
  })
}

function getCustomIcon(icon: LedgerAccountIcon): string | undefined {
  return customIcons.value[icon]
}

function getIconName(icon: LedgerAccountIcon): string | undefined {
  return customIconNames.value[icon] || LEDGER_BUILTIN_ACCOUNT_ICON_NAMES[icon]
}

export function useLedgerAccountIconPreferences() {
  void load().catch(() => undefined)
  return { defaultIcon, availableIcons, archivedIcons, customIcons, customIconNames, removeIcon, restoreIcon, deleteIcon, addCustomIcon, saveIcon, settingsVersion, getCustomIcon, getIconName, hydrate, load, persist }
}
