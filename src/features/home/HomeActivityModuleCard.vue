<script setup lang="ts">
import { ref, watch } from 'vue'
import { useResizeObserver } from '@vueuse/core'

defineProps<{ title: string }>()
const viewport = ref<HTMLElement>()
const list = ref<HTMLElement>()
const fittedHeight = ref<number>()

function fitCompleteRows() {
  const view = viewport.value
  const content = list.value
  if (!view || !content) return
  const maxHeight = parseFloat(getComputedStyle(view).maxHeight)
  // Preserve the uniform cap, but stop at a complete record when a row
  // straddles it. Layout offsets ignore scrollTop and modal transitions.
  let bottom = 0
  if (content.offsetHeight > maxHeight) {
    for (const row of content.querySelectorAll<HTMLElement>('button, [role="button"]')) {
      const edge = row.offsetTop + row.offsetHeight
      if (edge > maxHeight) break
      bottom = edge
    }
  }
  fittedHeight.value = bottom > 0 ? bottom : undefined
}

// Only fit rows when layout changes. A scrolling CSS mask previously
// switched compositing layers at the list boundary and measured the DOM on
// every scroll event; normal overflow can clip records without either.
watch([viewport, list], fitCompleteRows, { flush: 'post' })
useResizeObserver([viewport, list], fitCompleteRows)
</script>

<template>
  <section class="recap-section">
    <h3>{{ title }}</h3>
    <div ref="viewport" class="recap-module-scroll"
      :style="{ height: fittedHeight === undefined ? undefined : fittedHeight + 'px' }"
      tabindex="0" role="group" :aria-label="title">
      <div ref="list" class="recap-module-list"><slot /></div>
    </div>
  </section>
</template>

<style scoped>
.recap-section { min-width: 0; border: 1px solid color-mix(in srgb, var(--border) 72%, transparent); border-radius: var(--nuvyn-radius-md); padding: 12px; }
.recap-section h3 { margin: 0 0 6px; font-size: .75rem; letter-spacing: .04em; font-weight: 600; color: var(--text-muted); }
.recap-module-scroll { min-width: 0; max-height: var(--recap-module-max-height); overflow-y: auto; overflow-x: hidden; overscroll-behavior-y: auto; scrollbar-width: none; scroll-padding-block: 2px; }
.recap-module-list { position: relative; }
.recap-module-scroll::-webkit-scrollbar { display: none; }
.recap-module-scroll:focus-visible { outline: 1px solid var(--border); outline-offset: 2px; }
</style>
