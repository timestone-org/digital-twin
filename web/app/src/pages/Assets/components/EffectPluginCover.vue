<script setup lang="ts">
/** @fileoverview 特效插件 16:9 封面组件：优先展示插件封面图，缺失时显示内置或分类兜底图形。 */
import type { EffectPlugin } from '@dt/contracts'
import { DtIcon, DtTag } from '@dt/ui'
import { computed, onUnmounted, ref, watch } from 'vue'

import { fetchEffectPluginProtectedImage } from '@/api/effectPlugins'
import { useRacedFetch } from '@/composables/useRacedFetch'
import {
  CATEGORY_COVER_META,
  classifyThumbnailUrl,
  resolveBuiltinCoverKind,
} from '../scripts/effectCoverHelpers'
import { CATEGORY_LABELS, STATUS_META } from '../scripts/effectPluginHelpers'

const props = withDefaults(
  defineProps<{
    plugin: EffectPlugin
    clickable?: boolean
  }>(),
  { clickable: true },
)

const emit = defineEmits<{ open: [] }>()

const raced = useRacedFetch()
const protectedObjectUrl = ref('')
const imgError = ref(false)
let isUnmounted = false

/** 释放已创建的受保护封面图预览资源。 */
function revokeProtectedUrl(): void {
  if (protectedObjectUrl.value !== '') {
    URL.revokeObjectURL(protectedObjectUrl.value)
    protectedObjectUrl.value = ''
  }
}

watch(
  () => props.plugin.thumbnailUrl,
  (nextUrl) => {
    raced.cancel()
    revokeProtectedUrl()
    imgError.value = false
    if (classifyThumbnailUrl(nextUrl) !== 'protected') return
    const targetUrl = nextUrl.trim()
    void raced.run(
      (signal) => fetchEffectPluginProtectedImage(targetUrl, signal),
      {
        ok: (blobUrl) => {
          if (isUnmounted) {
            URL.revokeObjectURL(blobUrl)
            return
          }
          protectedObjectUrl.value = blobUrl
        },
        fail: () => {
          imgError.value = true
        },
        settled: () => {},
      },
    )
  },
  { immediate: true },
)

onUnmounted(() => {
  isUnmounted = true
  raced.cancel()
  revokeProtectedUrl()
})

const urlKind = computed(() => classifyThumbnailUrl(props.plugin.thumbnailUrl))

const activeImgSrc = computed(() => {
  if (imgError.value) return ''
  if (urlKind.value === 'public') return props.plugin.thumbnailUrl.trim()
  if (urlKind.value === 'protected') return protectedObjectUrl.value
  return ''
})

const builtinKind = computed(() => resolveBuiltinCoverKind(props.plugin.slug))
const categoryMeta = computed(
  () =>
    CATEGORY_COVER_META[props.plugin.category] ?? CATEGORY_COVER_META.custom,
)
const coverStyle = computed<Record<string, string>>(() => ({
  '--_cover-accent': categoryMeta.value.accentVar,
  '--_cover-accent-rgb': categoryMeta.value.accentRgbVar,
}))

/** 处理封面点击并按需派发打开事件。 */
function onCoverClick(): void {
  if (props.clickable) emit('open')
}
</script>

<template>
  <component
    :is="clickable ? 'button' : 'div'"
    :type="clickable ? 'button' : undefined"
    class="dt-effect-cover"
    :class="{ 'is-clickable': clickable }"
    :style="coverStyle"
    :aria-label="clickable ? `打开 ${plugin.name} 预览与配置` : undefined"
    @click="onCoverClick"
  >
    <img
      v-if="activeImgSrc !== ''"
      :src="activeImgSrc"
      :alt="plugin.name"
      loading="lazy"
      class="dt-effect-cover__img"
      @error="imgError = true"
    />

    <div
      v-else-if="builtinKind !== null"
      class="dt-effect-cover__visual"
      :class="`is-builtin-${builtinKind}`"
      aria-hidden="true"
    >
      <svg
        v-if="builtinKind === 'airflow'"
        viewBox="0 0 320 180"
        class="dt-effect-cover__svg"
      >
        <path
          d="M20 56 C90 28, 160 84, 240 48 L296 48"
          fill="none"
          stroke="currentColor"
          stroke-width="2.5"
          stroke-linecap="round"
        />
        <path
          d="M28 94 C108 66, 178 122, 266 86 L300 86"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-dasharray="7 5"
          stroke-linecap="round"
        />
        <path
          d="M24 132 C100 106, 174 150, 250 120 L292 120"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-opacity="0.7"
          stroke-linecap="round"
        />
        <circle cx="96" cy="48" r="4" fill="currentColor" />
        <circle cx="188" cy="100" r="4.5" fill="currentColor" />
        <circle cx="252" cy="48" r="3.5" fill="currentColor" />
        <path
          d="M284 41 L298 48 L284 55"
          fill="none"
          stroke="currentColor"
          stroke-width="2.5"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>

      <svg
        v-else-if="builtinKind === 'thermal'"
        viewBox="0 0 320 180"
        class="dt-effect-cover__svg"
      >
        <circle
          cx="160"
          cy="94"
          r="64"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-opacity="0.35"
          stroke-dasharray="5 4"
        />
        <circle
          cx="160"
          cy="94"
          r="46"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-opacity="0.65"
        />
        <circle
          cx="160"
          cy="94"
          r="28"
          fill="none"
          stroke="currentColor"
          stroke-width="2.5"
        />
        <circle cx="160" cy="94" r="10" fill="currentColor" />
        <path
          d="M116 146 H204 M130 156 H190"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-opacity="0.7"
        />
      </svg>

      <svg
        v-else-if="builtinKind === 'mechanics'"
        viewBox="0 0 320 180"
        class="dt-effect-cover__svg"
      >
        <rect
          x="74"
          y="46"
          width="172"
          height="88"
          rx="6"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-opacity="0.45"
        />
        <path
          d="M74 90 H246 M132 46 V134 M188 46 V134"
          fill="none"
          stroke="currentColor"
          stroke-width="1.3"
          stroke-dasharray="4 4"
          stroke-opacity="0.55"
        />
        <path
          d="M160 22 V56 M149 45 L160 58 L171 45"
          fill="none"
          stroke="currentColor"
          stroke-width="2.5"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
        <path
          d="M100 154 V120 M91 131 L100 118 L109 131"
          fill="none"
          stroke="currentColor"
          stroke-width="2.2"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
        <path
          d="M220 154 V120 M211 131 L220 118 L229 131"
          fill="none"
          stroke="currentColor"
          stroke-width="2.2"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>

      <svg
        v-else-if="builtinKind === 'holo-floor'"
        viewBox="0 0 320 180"
        class="dt-effect-cover__svg"
      >
        <path
          d="M36 142 L96 70 H224 L284 142 Z"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-opacity="0.65"
        />
        <path
          d="M62 118 H258 M80 94 H240 M160 70 V142 M122 70 L94 142 M198 70 L226 142"
          fill="none"
          stroke="currentColor"
          stroke-width="1.3"
          stroke-opacity="0.45"
        />
        <ellipse
          cx="160"
          cy="104"
          rx="52"
          ry="18"
          fill="none"
          stroke="currentColor"
          stroke-width="2.2"
        />
        <path
          d="M160 104 L204 94"
          stroke="currentColor"
          stroke-width="2.4"
          stroke-linecap="round"
        />
      </svg>

      <svg v-else viewBox="0 0 320 180" class="dt-effect-cover__svg">
        <path
          d="M98 42 L160 22 L222 42 L222 126 L160 148 L98 126 Z"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-opacity="0.45"
        />
        <path
          d="M160 22 V148 M98 42 L160 64 L222 42"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-dasharray="4 4"
          stroke-opacity="0.6"
        />
        <path
          d="M122 64 L160 50 L198 64 V114 L160 128 L122 114 Z"
          fill="none"
          stroke="currentColor"
          stroke-width="2.4"
        />
      </svg>
    </div>

    <div v-else class="dt-effect-cover__fallback" aria-hidden="true">
      <div class="dt-effect-cover__glyph">
        <DtIcon :name="categoryMeta.icon" :size="26" />
      </div>
      <span class="dt-effect-cover__fallback-label">
        {{ CATEGORY_LABELS[plugin.category] }}
      </span>
    </div>

    <div class="dt-effect-cover__badges">
      <DtTag size="sm">{{ CATEGORY_LABELS[plugin.category] }}</DtTag>
      <DtTag :intent="STATUS_META[plugin.status].intent" size="sm">
        {{ STATUS_META[plugin.status].label }}
      </DtTag>
    </div>
  </component>
</template>

<style scoped lang="scss">
.dt-effect-cover {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  aspect-ratio: 16 / 9;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background:
    radial-gradient(
      circle at 50% 42%,
      rgba(var(--_cover-accent-rgb), 0.16),
      transparent 70%
    ),
    var(--surface-sunken);
  color: var(--_cover-accent);
  text-align: left;

  &.is-clickable {
    cursor: pointer;
    transition:
      border-color var(--motion-fast) ease,
      box-shadow var(--motion-fast) ease;

    &:hover,
    &:focus-visible {
      border-color: var(--border-focus);
      box-shadow: inset 0 0 0 1px rgba(var(--_cover-accent-rgb), 0.25);
      outline: none;
    }
  }

  &__img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  &__visual {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    height: 100%;
    background-image:
      linear-gradient(to right, var(--fx-grid-line) 1px, transparent 1px),
      linear-gradient(to bottom, var(--fx-grid-line) 1px, transparent 1px);
    background-size: 20px 20px;
  }

  &__svg {
    width: 100%;
    height: 100%;
  }

  &__fallback {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    width: 100%;
    height: 100%;
    background-image:
      linear-gradient(to right, var(--fx-grid-line) 1px, transparent 1px),
      linear-gradient(to bottom, var(--fx-grid-line) 1px, transparent 1px);
    background-size: 24px 24px;
  }

  &__glyph {
    display: grid;
    width: 48px;
    height: 48px;
    place-items: center;
    border: 1px solid rgba(var(--_cover-accent-rgb), 0.35);
    border-radius: var(--radius-md);
    background: var(--surface-panel);
    color: var(--_cover-accent);
  }

  &__fallback-label {
    font-size: var(--font-size-caption);
    font-weight: 600;
    color: var(--text-secondary);
  }

  &__badges {
    position: absolute;
    inset: 8px 8px auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    pointer-events: none;
  }
}
</style>
