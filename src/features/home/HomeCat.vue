<script setup lang="ts">
import artwork from './home-cat.png'
</script>

<template>
  <span class="home-cat" aria-hidden="true">
    <span class="cat-subject"><img :src="artwork" alt="" draggable="false" /></span>
    <span class="cat-yarn"><img :src="artwork" alt="" draggable="false" /></span>
  </span>
</template>

<style scoped>
.home-cat {
  --art-size: 74px;
  position: relative;
  display: block;
  flex: none;
  width: 67px;
  height: 48px;
  pointer-events: none;
}
.cat-subject, .cat-yarn {
  position: absolute;
  inset: 0 auto auto 0;
  width: 100%;
  height: 100%;
}
.home-cat img {
  position: absolute;
  display: block;
  width: var(--art-size);
  height: var(--art-size);
  max-width: none;
  left: calc(var(--art-size) * -.14);
  top: calc(var(--art-size) * -.28);
}
/* Display the same untouched PNG in two layers. Only its bottom-right
   yarn is separated, so the sitting pose and whiskers remain unchanged. */
.cat-subject img {
  clip-path: polygon(0 0, 100% 0, 100% 74%, 65.8% 74%, 65.8% 100%, 0 100%);
}
:global([data-theme='dark']) .cat-subject {
  filter: drop-shadow(.45px 0 0 #7e838c) drop-shadow(-.45px .45px 0 #7e838c);
}
.cat-yarn img { clip-path: inset(74% 0 0 65.8%); }
.cat-yarn {
  transform-origin: 56px 42px;
  animation: yarn-roll 8s ease-in-out infinite;
}
@keyframes yarn-roll {
  0%, 35%, 78%, 100% { transform: translateX(0) rotate(0); }
  50%, 56% { transform: translateX(5px) rotate(12deg); }
}

@media (max-width: 600px) {
  .home-cat { --art-size: 66px; width: 60px; height: 44px; }
  .cat-yarn { transform-origin: 50px 37px; }
}
@media (prefers-reduced-motion: reduce) {
  .cat-yarn { animation: none; }
}
</style>
