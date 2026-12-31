<script setup lang="ts">
/** @fileoverview 安全的整图 SVG 预览与缩放。 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { DtDisclosure, DtIcon, DtIconButton, DtTag } from '@dt/ui'
import { svgBlob } from '../scripts/exportDrawing'
import type { Drawing } from '../scripts/types'

const props = defineProps<{ drawing: Drawing }>()

const image = ref('')
const frame = ref<HTMLElement | null>(null)
const frameWidth = ref(0)
const manualScale = ref<number | null>(null)

const fittedScale = computed(() =>
  frameWidth.value > 0
    ? Math.min(1, frameWidth.value / props.drawing.width)
    : 1,
)

const scale = computed(() => manualScale.value ?? fittedScale.value)

const size = computed(() => ({
  width: `${props.drawing.width * scale.value}px`,
  height: `${props.drawing.height * scale.value}px`,
  maxWidth: 'none',
}))

watch(
  () => props.drawing,
  (drawing, _, cleanup) => {
    const url = URL.createObjectURL(svgBlob(drawing))
    image.value = url
    manualScale.value = null
    cleanup(() => URL.revokeObjectURL(url))
  },
  { immediate: true },
)

let observer: ResizeObserver | undefined
onMounted(() => {
  if (!frame.value) return
  observer = new ResizeObserver(([entry]) => {
    if (entry && entry.contentRect.width > 0)
      frameWidth.value = entry.contentRect.width
  })
  observer.observe(frame.value)
})
onBeforeUnmount(() => observer?.disconnect())

/**
 * 设置预览图纸的缩放比例。
 * @param value 目标缩放比例
 */
function zoom(value: number) {
  manualScale.value = Math.max(
    Math.min(0.05, fittedScale.value),
    Math.min(3, value),
  )
}
</script>

<template>
  <div class="flex min-h-0 min-w-0 flex-1 flex-col">
    <div
      class="flex shrink-0 flex-wrap items-center gap-2 border-b border-border-subtle bg-surface-panel px-3 py-1.5 text-xs text-text-secondary"
    >
      <div class="flex flex-wrap items-center gap-2">
        <DtTag size="sm">
          {{ drawing.nodeCount }} 个计量节点 · {{ drawing.levelCount }} 层 ·
          {{ drawing.rows.length }} 行
        </DtTag>
        <DtTag size="sm" mono>
          {{ drawing.width }} × {{ drawing.height }} px
        </DtTag>
      </div>
      <div class="ml-auto flex items-center gap-1 whitespace-nowrap">
        <DtIconButton
          size="sm"
          variant="ghost"
          intent="neutral"
          icon="maximize"
          label="适应图纸"
          @click="manualScale = null"
        />
        <span class="preview-sep" aria-hidden="true" />
        <DtIconButton
          size="sm"
          variant="ghost"
          intent="neutral"
          icon="zoom-out"
          label="缩小"
          @click="zoom(scale / 1.2)"
        />
        <span
          class="min-w-10 text-center font-mono tabular-nums text-text-secondary"
        >
          {{ Math.round(scale * 100) }}%
        </span>
        <DtIconButton
          size="sm"
          variant="ghost"
          intent="neutral"
          icon="zoom-in"
          label="放大"
          @click="zoom(scale * 1.2)"
        />
      </div>
    </div>

    <div ref="frame" class="min-h-0 flex-1 overflow-auto bg-surface-sunken p-4">
      <img
        class="preview-sheet mx-auto block"
        :src="image"
        alt="标准计量层级图"
        :style="size"
      />
    </div>

    <DtDisclosure
      v-if="drawing.warnings.length"
      :title="`图纸提示（${drawing.warnings.length}）`"
      :default-open="false"
      unmount-on-close
      class="drawing-warnings"
    >
      <template #title>
        <span class="inline-flex items-center gap-1.5">
          <DtIcon name="alert-triangle" :size="14" class="text-state-warning" />
          <span>图纸提示</span>
          <DtTag size="sm" intent="warning">{{
            drawing.warnings.length
          }}</DtTag>
        </span>
      </template>
      <ul class="m-0 list-disc space-y-1 pl-4 text-xs text-text-secondary">
        <li v-for="warning in drawing.warnings" :key="warning.message">
          {{ warning.message }}
        </li>
      </ul>
    </DtDisclosure>
  </div>
</template>

<style scoped lang="scss">
.preview-sep {
  width: 1px;
  height: 14px;
  margin: 0 3px;
  background: var(--border-subtle);
}

.preview-sheet {
  border: 1px solid var(--border-default);
  border-radius: var(--radius-sm);
  box-shadow: var(--fx-shadow-menu);
}

.drawing-warnings {
  max-height: min(10rem, 30%);
  overflow-y: auto;
  border-top: 1px solid var(--border-subtle);
  background: var(--surface-panel);

  :deep(summary) {
    position: sticky;
    top: 0;
    background: var(--surface-panel);
  }
}
</style>
