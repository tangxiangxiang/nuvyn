<script setup lang="ts">
import { computed } from 'vue'
import { useTheme } from '../composables/useTheme'
import { brandLogoSrc, brandPalettes, type BrandTheme, type ColorScheme } from '../ui/appearance'

const props = withDefaults(defineProps<{
  brand?: BrandTheme
  scheme?: ColorScheme
  alt?: string
  width?: number
  height?: number
}>(), { alt: '' })
const { brandTheme, theme } = useTheme()
const brand = computed(() => props.brand ?? brandTheme.value)
const scheme = computed(() => props.scheme ?? theme.value)
const src = computed(() => brandLogoSrc(brand.value))
const style = computed(() => {
  const color = brandPalettes[brand.value][scheme.value].logoColor
  if (!color) return undefined
  // Both Ink colors are nearly neutral. Color the supplied monochrome SVG
  // through its silhouette, keeping the source paths and proportions intact.
  return {
    backgroundColor: color,
    mask: `url("${src.value}") center / contain no-repeat`,
  }
})
</script>

<template>
  <img v-if="!style" :src="src" :alt="alt" :width="width" :height="height" draggable="false" />
  <span v-else :role="alt ? 'img' : undefined" :aria-label="alt || undefined" :style="style" draggable="false" />
</template>
