<script setup lang="ts">
/** @fileoverview 展示大屏缩略图，未获取或不可用时显示占位图。 */

import { inject, computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { DtIcon } from '@dt/ui'

import { getDashboardThumbnail } from '@/api/dashboardThumbnail'
import { CARD_IMAGE } from '../scripts/thumbnailCache'
import { placeholderBlocks } from '../scripts/thumbnailPlaceholder'

const props = withDefaults(
  defineProps<{
    dashboardId: string
    version?: string
    /** 是否存在已保存的缩略图。 */
    hasThumbnail?: boolean
  }>(),
  { hasThumbnail: true },
)

const PRELOAD_MARGIN = '160px' // 视口外提前加载边距

const cached = inject(CARD_IMAGE, null)
const rootEl = ref<HTMLElement | null>(null)
const imageUrl = ref<string | null>(null)
const isLoading = ref(true)
let observer: IntersectionObserver | null = null
let hasStarted = false
let isAlive = true

const blocks = computed(() => placeholderBlocks(props.dashboardId))

/** 加载大屏缩略图数据。 */
async function load(): Promise<void> {
  if (hasStarted) return
  hasStarted = true
  try {
    const data = cached
      ? await cached(props.dashboardId, props.version ?? '')
      : (await getDashboardThumbnail(props.dashboardId))?.data
    if (isAlive) imageUrl.value = data ?? null
  } catch {
    if (isAlive) imageUrl.value = null
  } finally {
    if (isAlive) isLoading.value = false
  }
}

/** 停止监听元素可见性。 */
function stopObserving(): void {
  observer?.disconnect()
  observer = null
}

onMounted(() => {
  if (!props.hasThumbnail) {
    isLoading.value = false
    return
  }
  if (typeof IntersectionObserver === 'undefined') {
    void load()
    return
  }
  observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      stopObserving()
      void load()
    },
    { rootMargin: PRELOAD_MARGIN },
  )
  if (rootEl.value !== null) observer.observe(rootEl.value)
})

onBeforeUnmount(() => {
  isAlive = false
  stopObserving()
})
</script>

<template>
  <div
    ref="rootEl"
    class="relative aspect-video w-full overflow-hidden rounded-sm border border-border-subtle bg-surface-sunken"
  >
    <div
      v-if="isLoading"
      class="dt-animate-fade-up absolute inset-0 bg-surface-raised"
      aria-hidden="true"
    />

    <img
      v-else-if="imageUrl !== null"
      :src="imageUrl"
      alt=""
      class="h-full w-full object-contain"
      draggable="false"
    />

    <div
      v-else
      class="dt-grid-bg absolute inset-0"
      data-test="thumb-placeholder"
    >
      <span
        v-for="block in blocks"
        :key="block.key"
        class="absolute rounded-sm border border-accent-primary/25 bg-accent-primary/10"
        :style="{
          left: `${block.leftPercent}%`,
          top: `${block.topPercent}%`,
          width: `${block.widthPercent}%`,
          height: `${block.heightPercent}%`,
        }"
      />
      <span
        class="absolute inset-0 flex items-center justify-center text-accent-primary/30"
      >
        <DtIcon name="layout-grid" :size="28" />
      </span>
    </div>
  </div>
</template>
