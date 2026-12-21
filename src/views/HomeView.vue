<script setup lang="ts">
import { useI18n } from '../composables/useI18n'

const { t } = useI18n()
</script>

<template>
  <article class="home-page" aria-labelledby="home-title">
    <h1 id="home-title">{{ t('home.title') }}</h1>
  </article>
</template>

<style scoped>
.home-page {
  max-width: 800px;
  margin-inline: auto;
  padding: clamp(28px, 6vw, 64px) clamp(16px, 4vw, 32px);
}
.home-page h1 {
  margin: 0 0 28px;
  color: var(--text-h);
  font-size: clamp(1.65rem, 3.5vw, 2rem);
  line-height: 1.2;
}
</style>
