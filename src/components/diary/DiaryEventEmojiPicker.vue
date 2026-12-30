<script setup lang="ts">
import { computed, ref } from 'vue'
import { NInput, NSelect, NVirtualList } from 'naive-ui'
import { eventEmojiSource } from '../../features/diary/eventEmoji'
import { FLUENT_EVENT_EMOJI_CATALOG, type FluentEventEmojiEntry } from '../../features/diary/generated/fluentEventEmojiCatalog'

const props = defineProps<{ selected: string }>()
const emit = defineEmits<{ select: [glyph: string] }>()
const group = ref('common')
const query = ref('')
const groups = [
  { label: '常用', value: 'common' },
  { label: '全部', value: 'all' },
  { label: '表情与情绪', value: 'Smileys & Emotion' },
  { label: '人物与身体', value: 'People & Body' },
  { label: '动物与自然', value: 'Animals & Nature' },
  { label: '食物与饮料', value: 'Food & Drink' },
  { label: '旅行与地点', value: 'Travel & Places' },
  { label: '活动', value: 'Activities' },
  { label: '物品', value: 'Objects' },
  { label: '符号', value: 'Symbols' },
  { label: '旗帜', value: 'Flags' },
]
const commonGlyphs = ['🎂', '🚗', '🏠', '💍', '🎓', '✈️', '🎯', '💼', '🏥', '🐕', '🐶', '🐱', '📱', '💻', '🚀', '🦷', '🤖', '🎁', '🎉', '💰', '💳', '🛒', '📅', '📝', '📚', '🏆', '☕', '🍰', '🍽️', '🌹', '❤️', '👪', '🍼', '💪', '🏃', '🛠️', '🎮', '🎵', '🎬', '📷', '🏖️', '🧳', '🚆', '🌟', '✅', '⏰', '🩺', '💊']
const byGlyph = new Map(FLUENT_EVENT_EMOJI_CATALOG.map(entry => [entry[0], entry]))
const common = commonGlyphs.map(glyph => byGlyph.get(glyph)).filter((entry): entry is FluentEventEmojiEntry => entry !== undefined)
const filtered = computed(() => {
  const terms = query.value.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean)
  const entries = group.value === 'common' ? common
    : group.value === 'all' ? FLUENT_EVENT_EMOJI_CATALOG
      : FLUENT_EVENT_EMOJI_CATALOG.filter(entry => entry[1] === group.value)
  if (!terms.length) return entries
  return entries.filter(([glyph, , , keywords]) => {
    const haystack = `${glyph} ${keywords}`.toLocaleLowerCase()
    return terms.every(term => haystack.includes(term))
  })
})
const rows = computed(() => Array.from({ length: Math.ceil(filtered.value.length / 6) }, (_, i) => ({
  key: i,
  icons: filtered.value.slice(i * 6, (i + 1) * 6),
})))
function updateSearch(value: string): void {
  query.value = value
  if (value.trim()) group.value = 'all'
}
</script>

<template>
  <div class="event-emoji-picker" role="group" aria-label="可选 Emoji">
    <NInput :value="query" size="small" placeholder="搜索 Emoji" aria-label="搜索 Emoji" clearable @update:value="updateSearch" />
    <NSelect v-model:value="group" :options="groups" size="small" aria-label="Emoji 分类" />
    <NVirtualList v-if="rows.length" :key="`${group}:${query}`" :items="rows" :item-size="40" class="event-emoji-grid" :style="{ height: `min(${Math.min(rows.length * 40, 240)}px, 32dvh)` }">
      <template #default="{ item }">
        <div class="event-emoji-row">
          <button v-for="icon in item.icons" :key="icon[0]" type="button" :aria-label="icon[2]"
            :title="icon[2]" :aria-pressed="props.selected === icon[0]" @click="emit('select', icon[0])">
            <img :src="eventEmojiSource(icon[0])" alt="" loading="lazy" decoding="async">
          </button>
        </div>
      </template>
    </NVirtualList>
    <div v-else class="event-emoji-empty">未找到 Emoji</div>
  </div>
</template>

<style scoped>
.event-emoji-picker {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  width: min(304px, calc(100vw - 28px));
  gap: 8px;
  padding: 8px;
  border: 1px solid var(--border, #8884);
  border-radius: 12px;
  background: var(--bg, #fff);
  box-shadow: 0 12px 28px rgb(24 31 52 / 14%);
}
.event-emoji-grid,
.event-emoji-empty { min-height: 0; overscroll-behavior: contain; }
.event-emoji-row { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); height: 40px; }
.event-emoji-row button {
  display: grid;
  place-items: center;
  min-width: 0;
  height: 40px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  cursor: pointer;
}
.event-emoji-row button:hover { background: color-mix(in srgb, var(--text) 5%, transparent); }
.event-emoji-row button[aria-pressed="true"] { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 8%, transparent); }
.event-emoji-row button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.event-emoji-row img { width: 26px; height: 26px; object-fit: contain; }
.event-emoji-empty { display: grid; min-height: 56px; place-items: center; color: var(--text-muted); font-size: 12px; }
</style>
