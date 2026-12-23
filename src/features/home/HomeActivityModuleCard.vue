<script setup lang="ts">
defineProps<{ title: string }>()
</script>

<template>
  <section class="recap-section">
    <h3>{{ title }}</h3>
    <div class="recap-module-scroll" tabindex="0" role="group" :aria-label="title">
      <div class="recap-module-list"><slot /></div>
    </div>
  </section>
</template>

<style scoped>
.recap-section { min-width: 0; border: 1px solid color-mix(in srgb, var(--border) 72%, transparent); border-radius: var(--nuvyn-radius-md); padding: 12px; }
.recap-section h3 { margin: 0 0 6px; font-size: .75rem; letter-spacing: .04em; font-weight: 600; color: var(--text-muted); }
.recap-module-scroll { min-width: 0; max-height: var(--recap-content-height, none); overflow-y: auto; overflow-x: hidden; overscroll-behavior-y: auto; scrollbar-width: none; scroll-padding-block: 2px; }
.recap-module-list { position: relative; }
.recap-module-scroll::-webkit-scrollbar { display: none; }
.recap-module-scroll:focus-visible { outline: 1px solid var(--border); outline-offset: 2px; }
</style>
