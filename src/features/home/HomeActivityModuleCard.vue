<script setup lang="ts">
import { ref, watch } from 'vue'
import { useResizeObserver } from '@vueuse/core'

defineProps<{ title: string }>()
const viewport = ref<HTMLElement>()
const list = ref<HTMLElement>()
const hasClippedRows = ref(false)

function updateScrollEdge() {
  // Match the Home Expenses clipping rule: fade only unseen content, not a gutter.
  hasClippedRows.value = !!(viewport.value && list.value
    && list.value.getBoundingClientRect().bottom - viewport.value.getBoundingClientRect().bottom > 1)
}

watch([viewport, list], updateScrollEdge, { flush: 'post' })
useResizeObserver([viewport, list], updateScrollEdge)
</script>

<template>
  <section class="recap-section">
    <h3>{{ title }}</h3>
    <div ref="viewport" class="recap-module-scroll" :class="{ 'has-clipped-rows': hasClippedRows }"
      tabindex="0" role="group" :aria-label="title" @scroll.passive="updateScrollEdge">
      <div ref="list" class="recap-module-list"><slot /></div>
    </div>
  </section>
</template>

<style scoped>
.recap-section { min-width: 0; border: 1px solid color-mix(in srgb, var(--border) 72%, transparent); border-radius: var(--nuvyn-radius-md); padding: 12px; }
.recap-section h3 { margin: 0 0 6px; font-size: .75rem; letter-spacing: .04em; font-weight: 600; color: var(--text-muted); }
.recap-module-scroll { min-width: 0; max-height: var(--recap-module-max-height); overflow-y: auto; overflow-x: hidden; overscroll-behavior-y: auto; scrollbar-width: none; scroll-padding-block: 2px; }
.recap-module-scroll::-webkit-scrollbar { display: none; }
.recap-module-scroll.has-clipped-rows { mask-image: linear-gradient(to bottom, black calc(100% - 14px), transparent); }
.recap-module-scroll:focus-visible { outline: 1px solid var(--border); outline-offset: 2px; }
</style>
