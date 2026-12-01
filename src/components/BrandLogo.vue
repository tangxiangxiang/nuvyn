<script setup lang="ts">
import { computed } from 'vue'
import { useTheme } from '../composables/useTheme'
import { brandLogoSrc, type BrandTheme, type ColorScheme } from '../ui/appearance'

const props = withDefaults(defineProps<{
  brand?: BrandTheme
  scheme?: ColorScheme
  alt?: string
  width?: number
  height?: number
}>(), { alt: '' })
const { brandTheme, theme } = useTheme()
const src = computed(() => brandLogoSrc(props.brand ?? brandTheme.value, props.scheme ?? theme.value))
</script>

<template>
  <img :src="src" :alt="alt" :width="width" :height="height" draggable="false" />
</template>
