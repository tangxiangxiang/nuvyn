<template>
  <span class="home-cat" aria-hidden="true">
    <svg viewBox="0 0 96 44" focusable="false">
      <!-- Each moving part stays within the same viewBox for the entire loop. -->
      <g class="cat-tail">
        <path class="tail-edge" d="M23 38C10 39 6 32 9 24c2-6 1-11-4-12" />
        <path class="tail-ink" d="M23 38C10 39 6 32 9 24c2-6 1-11-4-12" />
      </g>
      <path class="cat-ink" d="M39 22C29 23 20 30 19 37c-1 4 3 5 9 5h26c5 0 6-4 1-5l-2-11Z" />
      <path class="cat-seam" d="M31 34c2 2 3 5 1 8m15-10-1 7c3 0 4 1 3 3" />
      <g class="cat-paw">
        <path class="cat-ink" d="M49 29c5-2 8 3 9 5 3-1 6-1 8 1 1 3-3 5-7 5l-5-1-7-5Z" />
      </g>
      <g class="cat-head">
        <path class="cat-ink" d="M31 17C30 11 33 4 36 2c3 0 7 5 9 7 3-1 6-1 8 0 3-4 7-6 10-6 3 3 3 9 2 13 4 4 5 8 2 12-4 5-17 7-27 3-8-2-12-7-9-14Z" />
        <path fill="#d5d7db" d="m35 13 2-7 5 5m14 0 6-5v8" />
        <g class="cat-eyes">
          <ellipse cx="44" cy="20.5" rx="4.8" ry="5.4" fill="#fff" />
          <ellipse cx="58" cy="20.5" rx="4.4" ry="5.2" fill="#fff" />
          <g class="cat-look" fill="#171819">
            <ellipse cx="45" cy="21" rx="2.6" ry="3.7" />
            <ellipse cx="59" cy="21" rx="2.4" ry="3.6" />
          </g>
        </g>
        <path class="cat-happy" d="M40 21q4-5 8 0m6 0q4-5 8 0m-13 5q3 4 6 0" />
        <path class="cat-whiskers" d="m33 22-5-1m5 4-5 1m38-4 5-1m-5 4 5 1" />
      </g>
      <g class="yarn-travel">
        <path class="yarn-thread" d="M79 39c-3 3-5 0-8 1l-3 1" />
        <g class="yarn-roll">
          <circle cx="81" cy="35.5" r="6.3" fill="#b93138" stroke="#a5262d" />
          <path class="yarn-lines" d="M76 33c2-2 5-3 8-2m-8 5c3-3 6-4 10-3m-9 6c2-3 5-4 10-4m-7 6c2-2 4-3 6-3" />
        </g>
      </g>
    </svg>
  </span>
</template>

<style scoped>
.home-cat {
  --cat-ink: #161719;
  --cat-outline: color-mix(in srgb, var(--text-muted) 54%, var(--cat-ink));
  --cat-cycle: 8s;
  display: block;
  flex: none;
  width: 110px;
  stroke-linejoin: round;
  stroke-linecap: round;
}
.home-cat svg { display: block; width: 100%; height: auto; }
.cat-ink { fill: var(--cat-ink); stroke: var(--cat-outline); stroke-width: .85; }
.cat-seam { fill: none; stroke: var(--cat-outline); stroke-width: .8; }
.tail-edge, .tail-ink { fill: none; }
.tail-edge { stroke: var(--cat-outline); stroke-width: 6.6; }
.tail-ink { stroke: var(--cat-ink); stroke-width: 5; }
.cat-whiskers { fill: none; stroke: var(--cat-outline); stroke-width: 1; }
.cat-happy { fill: none; stroke: #fff; stroke-width: 1.25; opacity: 0; }
.yarn-thread { fill: none; stroke: #c83840; stroke-width: 1.25; }
.yarn-lines { fill: none; stroke: #ed7071; stroke-width: .75; }
.cat-tail { transform-origin: 23px 38px; animation: tail var(--cat-cycle) ease-in-out infinite; }
.cat-head { transform-origin: 48px 29px; animation: head var(--cat-cycle) ease-in-out infinite; }
.cat-look { animation: look var(--cat-cycle) ease-in-out infinite; }
.cat-eyes { animation: eyes var(--cat-cycle) ease-in-out infinite; }
.cat-happy { animation: happy var(--cat-cycle) ease-in-out infinite; }
.cat-paw { animation: paw var(--cat-cycle) ease-in-out infinite; }
.yarn-travel { animation: travel var(--cat-cycle) ease-in-out infinite; }
.yarn-roll { transform-origin: 81px 35.5px; animation: roll var(--cat-cycle) ease-in-out infinite; }

@keyframes tail {
  0%, 16%, 76%, 100% { transform: rotate(0); }
  31% { transform: rotate(-8deg); }
  48% { transform: rotate(5deg); }
  60% { transform: rotate(-5deg); }
}
@keyframes head {
  0%, 17%, 81%, 100% { transform: rotate(0); }
  28%, 49% { transform: rotate(5deg); }
  65% { transform: rotate(-4deg); }
}
@keyframes look {
  0%, 19%, 82%, 100% { transform: translate(0); }
  30%, 53% { transform: translate(1px, .8px); }
}
@keyframes paw {
  0%, 36%, 67%, 100% { transform: translate(0); }
  43% { transform: translate(3px, -2px); }
  50%, 53% { transform: translate(9px, 0); }
}
@keyframes travel {
  0%, 49%, 91%, 100% { transform: translateX(0); }
  59%, 66% { transform: translateX(7px); }
}
@keyframes roll {
  0%, 49%, 91%, 100% { transform: rotate(0); }
  59%, 66% { transform: rotate(68deg); }
}
@keyframes eyes {
  0%, 56%, 76%, 100% { opacity: 1; }
  61%, 70% { opacity: 0; }
}
@keyframes happy {
  0%, 56%, 76%, 100% { opacity: 0; }
  61%, 70% { opacity: 1; }
}

@media (max-width: 600px) {
  .home-cat { width: 94px; }
}
@media (prefers-reduced-motion: reduce) {
  .home-cat * { animation: none; }
}
</style>
