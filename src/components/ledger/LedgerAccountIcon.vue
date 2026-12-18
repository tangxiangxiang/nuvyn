<script setup lang="ts">
import { computed, ref } from 'vue'
import { NIcon } from 'naive-ui'
import { Apple, Barbell, Book, Bottle, Briefcase, BuildingBank, BuildingCommunity, BuildingStore, Car, Cash, CashBanknote, ChargingPile, ChartBar, ChartLine, ChartPie, CirclePlus, Coin, CreditCard, Cup, DeviceGamepad, DeviceMobile, Devices, Diamond, Dots, Droplet, FileInvoice, FirstAidKit, Gift, Home, Home2, Id, Leaf, Luggage, Package, Paw, Percentage, Pig, Receipt, ReceiptRefund, ReceiptTax, RoadSign, School, ShieldCheck, Shirt, ShoppingCart, SteeringWheel, Ticket, ToiletPaper, Tool, ToolsKitchen2, Train, Trophy, Users, Wallet } from '@vicons/tabler'
import type { LedgerAccountIcon as AccountIcon, LedgerBuiltinCategoryIcon } from '../../../shared/ledgerProtocol'
import { LEDGER_BUILTIN_ACCOUNT_ICONS } from '../../../shared/ledgerProtocol'
import { useLedgerAccountIconPreferences } from '../../composables/useLedgerAccountIconPreferences'

const props = withDefaults(defineProps<{ icon?: AccountIcon; size?: number; previewSvg?: string | null }>(), { icon: 'wallet', size: 17 })
const preferences = useLedgerAccountIconPreferences()
type AccountIconEntry = typeof LEDGER_BUILTIN_ACCOUNT_ICONS[number]
const builtinIcons = new Map<AccountIcon, AccountIconEntry>(LEDGER_BUILTIN_ACCOUNT_ICONS.map((entry) => [entry.id, entry]))
const builtinIcon = computed(() => builtinIcons.get(props.icon))
const builtinAccountGlyphs = { BuildingBank, BuildingCommunity, Car, CashBanknote, ChartBar, ChartLine, ChartPie, Coin, CreditCard, DeviceMobile, Diamond, FirstAidKit, Gift, Home2, Id, Pig, RoadSign, School, ShieldCheck, ShoppingCart, ToolsKitchen2, Train, Users, Wallet } satisfies Record<Extract<AccountIconEntry, { glyph: string }>['glyph'], typeof Wallet>
const failedSrc = ref('')
const customSrc = computed(() => {
  const svg = props.previewSvg === undefined ? preferences.getCustomIcon(props.icon) : props.previewSvg
  return svg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` : ''
})
const builtinCategoryIcons = {
  custom_builtin_category_expense_food: ToolsKitchen2,
  custom_builtin_category_expense_transport: Car,
  custom_builtin_category_expense_shopping: ShoppingCart,
  custom_builtin_category_expense_home: Home,
  custom_builtin_category_expense_daily: ToiletPaper,
  custom_builtin_category_expense_communication: DeviceMobile,
  custom_builtin_category_expense_subscription: Receipt,
  custom_builtin_category_expense_entertainment: DeviceGamepad,
  custom_builtin_category_expense_medical: FirstAidKit,
  custom_builtin_category_expense_education: Book,
  custom_builtin_category_expense_travel: Luggage,
  custom_builtin_category_expense_gift: Gift,
  custom_builtin_category_expense_insurance: ShieldCheck,
  custom_builtin_category_expense_other: Dots,
  custom_builtin_category_income_salary: CashBanknote,
  custom_builtin_category_income_bonus: Trophy,
  custom_builtin_category_income_investment: ChartLine,
  custom_builtin_category_income_part_time: Briefcase,
  custom_builtin_category_income_refund: ReceiptRefund,
  custom_builtin_category_income_red_packet: Gift,
  custom_builtin_category_income_other: CirclePlus,
  custom_builtin_category_income_interest: Percentage,
  custom_builtin_category_income_reimbursement: FileInvoice,
  custom_builtin_category_income_subsidy: Coin,
  custom_builtin_category_income_rental: Home2,
  custom_builtin_category_income_resale: Package,
  custom_builtin_category_income_compensation: ShieldCheck,
  custom_builtin_category_income_business: BuildingStore,
  custom_builtin_category_income_dividends: ChartPie,
  custom_builtin_category_income_family_support: Users,
  custom_builtin_category_income_housing_fund: BuildingBank,
  custom_builtin_category_income_housing_fund_contribution: Home,
  custom_builtin_category_income_pension: Pig,
  custom_builtin_category_income_cashback: Cash,
  custom_builtin_category_income_prize: Ticket,
  custom_builtin_category_expense_ingredients: Leaf,
  custom_builtin_category_expense_fruit: Apple,
  custom_builtin_category_expense_snacks_drinks: Cup,
  custom_builtin_category_expense_car: SteeringWheel,
  custom_builtin_category_expense_vehicle_energy: ChargingPile,
  custom_builtin_category_expense_electronics: Devices,
  custom_builtin_category_expense_clothing: Shirt,
  custom_builtin_category_expense_housing_fund: Home,
  custom_builtin_category_expense_social_insurance: ShieldCheck,
  custom_builtin_category_expense_personal_care: Bottle,
  custom_builtin_category_expense_utilities: Droplet,
  custom_builtin_category_expense_property: BuildingCommunity,
  custom_builtin_category_expense_fitness: Barbell,
  custom_builtin_category_expense_pets: Paw,
  custom_builtin_category_expense_family: Users,
  custom_builtin_category_expense_repairs: Tool,
  custom_builtin_category_expense_taxes: ReceiptTax,
  custom_builtin_category_expense_interest: Briefcase,
  custom_builtin_category_expense_fee: Briefcase,
} satisfies Record<LedgerBuiltinCategoryIcon, typeof Wallet>

function builtinCategoryIcon(icon: AccountIcon) {
  return Object.hasOwn(builtinCategoryIcons, icon) ? builtinCategoryIcons[icon as LedgerBuiltinCategoryIcon] : undefined
}
</script>

<template>
  <img v-if="customSrc && customSrc !== failedSrc" :key="customSrc" class="ledger-custom-account-icon" :src="customSrc" @error="failedSrc = ($event.currentTarget as HTMLImageElement).getAttribute('src') ?? ''" :width="size" :height="size" alt="" aria-hidden="true">
  <NIcon v-else-if="builtinIcon" :size="size" aria-hidden="true">
    <component :is="builtinAccountGlyphs[builtinIcon.glyph]" />
  </NIcon>
  <NIcon v-else :size="size" aria-hidden="true">
    <component :is="builtinCategoryIcon(props.icon)" v-if="builtinCategoryIcon(props.icon)" />
    <Wallet v-else-if="icon === 'wallet'" />
    <CreditCard v-else-if="icon === 'credit_card'" />
    <Cash v-else-if="icon === 'cash'" />
    <BuildingBank v-else-if="icon === 'building_bank'" />
    <Briefcase v-else />
  </NIcon>
</template>

<style scoped>
.ledger-custom-account-icon { display: block; object-fit: contain; }
</style>
