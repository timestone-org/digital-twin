<script setup lang="ts">
/**
 * @fileoverview 灵枢（TwinCore）助手核心图标：随全局主题原生换色，
 * 并按 idle / thinking / working / asking 四种状态切换光效与微表情。
 * 入口胶囊、面板徽标、欢迎页与工作流助手共用这一套矢量组件。
 */
import { useId } from 'vue'

import AiCoreFigure from '@/components/ai/AiCoreFigure.vue'
import type { AiMood } from '@/features/ai/aiMood'

withDefaults(
  defineProps<{
    /** 边长（px），图是方的。 */
    size?: number
    /** 当前状态，驱动光效与表情节奏。 */
    mood?: AiMood
  }>(),
  { size: 48, mood: 'idle' },
)

// ⚠ SVG 的渐变/滤镜 id 是文档级全局的：同屏多份实例若同名，
// 后一份会引用到前一份的 defs 上，所以每份实例带自己的前缀
const uid = useId()
</script>

<template>
  <svg
    class="ai-core"
    :class="[
      `ai-core--${mood ?? 'idle'}`,
      { 'ai-core--sm': (size ?? 48) <= 26 },
    ]"
    :width="size"
    :height="size"
    viewBox="0 0 256 256"
    fill="none"
    aria-hidden="true"
  >
    <defs>
      <linearGradient
        :id="`${uid}-shell`"
        x1="54"
        y1="44"
        x2="204"
        y2="212"
        gradientUnits="userSpaceOnUse"
      >
        <stop stop-color="var(--ai-shell-top)" />
        <stop offset=".46" stop-color="var(--ai-shell-mid)" />
        <stop offset="1" stop-color="var(--ai-shell-bot)" />
      </linearGradient>
      <linearGradient
        :id="`${uid}-rim`"
        x1="44"
        y1="48"
        x2="212"
        y2="210"
        gradientUnits="userSpaceOnUse"
      >
        <stop stop-color="var(--ai-rim-hi)" />
        <stop offset=".5" stop-color="var(--ai-rim-mid)" />
        <stop offset="1" stop-color="var(--ai-rim-lo)" />
      </linearGradient>
      <linearGradient
        :id="`${uid}-visor`"
        x1="68"
        y1="80"
        x2="188"
        y2="178"
        gradientUnits="userSpaceOnUse"
      >
        <stop stop-color="var(--ai-visor-top)" />
        <stop offset=".52" stop-color="var(--ai-visor-mid)" />
        <stop offset="1" stop-color="var(--ai-visor-bot)" />
      </linearGradient>
      <linearGradient
        :id="`${uid}-eye`"
        x1="0"
        y1="104"
        x2="0"
        y2="144"
        gradientUnits="userSpaceOnUse"
      >
        <stop stop-color="var(--ai-eye-hi)" />
        <stop offset="1" stop-color="var(--ai-eye-lo)" />
      </linearGradient>
      <linearGradient
        :id="`${uid}-orbit`"
        x1="20"
        y1="158"
        x2="236"
        y2="112"
        gradientUnits="userSpaceOnUse"
      >
        <stop stop-color="var(--ai-orbit-a)" stop-opacity=".18" />
        <stop offset=".35" stop-color="var(--ai-orbit-a)" stop-opacity=".95" />
        <stop offset=".75" stop-color="var(--ai-orbit-b)" stop-opacity=".95" />
        <stop offset="1" stop-color="var(--ai-orbit-b)" stop-opacity=".18" />
      </linearGradient>
      <linearGradient
        :id="`${uid}-scan`"
        x1="0"
        y1="0"
        x2="40"
        y2="0"
        gradientUnits="userSpaceOnUse"
      >
        <stop stop-color="var(--ai-gloss)" stop-opacity="0" />
        <stop offset=".5" stop-color="var(--ai-gloss)" stop-opacity=".68" />
        <stop offset="1" stop-color="var(--ai-gloss)" stop-opacity="0" />
      </linearGradient>
      <filter
        :id="`${uid}-shadow`"
        x="8"
        y="4"
        width="240"
        height="248"
        filterUnits="userSpaceOnUse"
        color-interpolation-filters="sRGB"
      >
        <feDropShadow
          dx="0"
          dy="10"
          stdDeviation="9"
          flood-color="var(--ai-shadow)"
          flood-opacity=".38"
        />
      </filter>
      <filter
        :id="`${uid}-eyeGlow`"
        x="64"
        y="90"
        width="128"
        height="72"
        filterUnits="userSpaceOnUse"
        color-interpolation-filters="sRGB"
      >
        <feGaussianBlur stdDeviation="4.5" result="blur" />
        <feMerge>
          <feMergeNode in="blur" />
          <feMergeNode in="SourceGraphic" />
        </feMerge>
      </filter>
      <clipPath :id="`${uid}-visorClip`">
        <rect x="64" y="80" width="128" height="96" rx="46" />
      </clipPath>
    </defs>

    <AiCoreFigure :uid="uid" />
  </svg>
</template>

<style scoped lang="scss">
/* 全套配色由全局语义令牌推导；视窗腔体用 --text-on-emphasis 兜底，
   保证在深浅 8 套主题下始终保持深邃光学质感与高对比瞳光。 */
.ai-core {
  --ai-shell-top: color-mix(
    in srgb,
    var(--accent-primary) 28%,
    var(--fx-const-lighten)
  );
  --ai-shell-mid: var(--accent-primary);
  --ai-shell-bot: color-mix(
    in srgb,
    var(--accent-secondary) 72%,
    var(--text-on-emphasis)
  );
  --ai-rim-hi: color-mix(
    in srgb,
    var(--accent-primary) 18%,
    var(--fx-const-lighten)
  );
  --ai-rim-mid: var(--accent-primary);
  --ai-rim-lo: var(--accent-secondary);
  --ai-visor-top: color-mix(
    in srgb,
    var(--accent-primary) 22%,
    var(--text-on-emphasis)
  );
  --ai-visor-mid: color-mix(
    in srgb,
    var(--fx-const-opaque) 58%,
    var(--text-on-emphasis)
  );
  --ai-visor-bot: color-mix(
    in srgb,
    var(--accent-secondary) 28%,
    var(--text-on-emphasis)
  );
  --ai-visor-rim: color-mix(
    in srgb,
    var(--accent-primary) 52%,
    var(--fx-const-lighten)
  );
  --ai-eye-hi: var(--fx-const-lighten);
  --ai-eye-lo: color-mix(
    in srgb,
    var(--accent-primary) 62%,
    var(--fx-const-lighten)
  );
  --ai-mouth: color-mix(
    in srgb,
    var(--accent-primary) 58%,
    var(--fx-const-lighten)
  );
  --ai-orbit-a: var(--accent-primary);
  --ai-orbit-b: var(--accent-secondary);
  --ai-beacon: var(--accent-primary);
  --ai-beacon-hi: color-mix(
    in srgb,
    var(--accent-primary) 24%,
    var(--fx-const-lighten)
  );
  --ai-gloss: var(--fx-const-lighten);
  --ai-shadow: var(--text-on-emphasis);

  display: block;
  flex-shrink: 0;
  overflow: visible;
}

.ai-core--working {
  --ai-beacon: var(--accent-secondary);
  --ai-beacon-hi: color-mix(
    in srgb,
    var(--accent-secondary) 22%,
    var(--fx-const-lighten)
  );
}

.ai-core--asking {
  --ai-beacon: var(--state-warning);
  --ai-beacon-hi: color-mix(
    in srgb,
    var(--state-warning) 30%,
    var(--fx-const-lighten)
  );
  --ai-eye-lo: color-mix(
    in srgb,
    var(--state-warning) 58%,
    var(--fx-const-lighten)
  );
  --ai-mouth: color-mix(
    in srgb,
    var(--state-warning) 68%,
    var(--fx-const-lighten)
  );
}

/* 动画的目标都在子件 AiCoreFigure 里，一律 :deep 打进去 */
.ai-core :deep(.bot),
.ai-core :deep(.eyes),
.ai-core :deep(.eye-left),
.ai-core :deep(.eye-right),
.ai-core :deep(.pupils),
.ai-core :deep(.shine),
.ai-core :deep(.signal-spark),
.ai-core :deep(.signal-ring),
.ai-core :deep(.orbit-node),
.ai-core :deep(.think-dot) {
  transform-box: fill-box;
  transform-origin: center;
}

.ai-core :deep(.bot) {
  animation: ai-float 4.4s ease-in-out infinite;
}

.ai-core :deep(.eyes) {
  animation: ai-blink 5.4s ease-in-out infinite;
}

.ai-core :deep(.pupils) {
  animation: ai-look 6s ease-in-out infinite;
}

.ai-core :deep(.shine) {
  animation: ai-scan 5.6s ease-in-out infinite;
}

.ai-core :deep(.signal-spark) {
  animation: ai-pulse 2.8s ease-in-out infinite;
}

.ai-core :deep(.signal-ring) {
  animation: ai-ripple 3.2s ease-out infinite;
}

.ai-core :deep(.orbit-node) {
  animation: ai-pulse 3.2s ease-in-out infinite;
}

.ai-core :deep(.think-dots) {
  opacity: 0;
  transition: opacity 0.2s ease;
}

.ai-core :deep(.mouth) {
  transition: opacity 0.2s ease;
}

/* —— 思考态：节奏收紧，微笑切换为律动思考点 —— */
.ai-core--thinking :deep(.bot) {
  animation-duration: 2.4s;
}

.ai-core--thinking :deep(.eyes) {
  animation: none;
}

.ai-core--thinking :deep(.eye-left) {
  animation: ai-eye-think 1.6s ease-in-out infinite;
}

.ai-core--thinking :deep(.eye-right) {
  animation: ai-eye-think 1.6s ease-in-out 0.24s infinite;
}

.ai-core--thinking :deep(.pupils) {
  animation: none;
}

.ai-core--thinking :deep(.mouth) {
  opacity: 0;
}

.ai-core--thinking :deep(.think-dots) {
  opacity: 1;
}

.ai-core--thinking :deep(.think-dot--1) {
  animation: ai-dot-wave 1.2s ease-in-out infinite;
}

.ai-core--thinking :deep(.think-dot--2) {
  animation: ai-dot-wave 1.2s ease-in-out 0.18s infinite;
}

.ai-core--thinking :deep(.think-dot--3) {
  animation: ai-dot-wave 1.2s ease-in-out 0.36s infinite;
}

.ai-core--thinking :deep(.shine) {
  animation-duration: 2s;
}

.ai-core--thinking :deep(.signal-ring) {
  animation-duration: 1.6s;
}

/* —— 执行态：顶冠旋转、扫光提速、轨道星点滑动 —— */
.ai-core--working :deep(.bot) {
  animation-duration: 1.8s;
}

.ai-core--working :deep(.eyes) {
  animation: ai-eye-work 1.2s ease-in-out infinite;
}

.ai-core--working :deep(.pupils) {
  animation: none;
}

.ai-core--working :deep(.signal-spark) {
  animation: ai-spark-spin 3s linear infinite;
}

.ai-core--working :deep(.signal-ring) {
  animation-duration: 1.4s;
}

.ai-core--working :deep(.shine) {
  animation-duration: 1.4s;
}

.ai-core--working :deep(.orbit-node) {
  animation: ai-orbit-glide 1.5s ease-in-out infinite;
}

/* —— 等待确认态：友好歪头与暖色脉动 —— */
.ai-core--asking :deep(.bot) {
  animation: ai-tilt-ask 3s ease-in-out infinite;
}

.ai-core--asking :deep(.eyes) {
  animation: ai-blink 4s ease-in-out infinite;
}

.ai-core--asking :deep(.shine) {
  animation: none;
  opacity: 0;
}

.ai-core--asking :deep(.signal-ring) {
  animation-duration: 1.5s;
}

/* 悬停互动：待机态下立刻活跃起来 */
.ai-core--idle:hover :deep(.bot) {
  animation-duration: 2.2s;
}

.ai-core--idle:hover :deep(.pupils) {
  animation-duration: 2.8s;
}

/* 小尺寸（≤26px 徽标）光学简化：隐藏细纹与细圆点，轮廓更利落 */
.ai-core--sm :deep(.detail-fine),
.ai-core--sm :deep(.orbit-back),
.ai-core--sm :deep(.mouth),
.ai-core--sm :deep(.think-dots),
.ai-core--sm :deep(.signal-ring) {
  display: none;
}

.ai-core--sm :deep(.orbit-arc) {
  stroke-width: 9;
}

@media (prefers-reduced-motion: reduce) {
  .ai-core :deep(.bot),
  .ai-core :deep(.eyes),
  .ai-core :deep(.eye-left),
  .ai-core :deep(.eye-right),
  .ai-core :deep(.pupils),
  .ai-core :deep(.shine),
  .ai-core :deep(.signal-spark),
  .ai-core :deep(.signal-ring),
  .ai-core :deep(.orbit-node),
  .ai-core :deep(.think-dot) {
    animation: none !important;
    transition: none !important;
  }
}
</style>
