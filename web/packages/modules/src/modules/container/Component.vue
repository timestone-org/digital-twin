<script setup lang="ts">
/**
 * @fileoverview 通用容器组件，提供背景、可选标题条与内容区插槽。
 */
import type { ModuleMeta } from '@dt/contracts'
import { computed, type CSSProperties } from 'vue'

import { coverBackground } from '../../shared/background'
import {
  readBoolean,
  readNumber,
  readText,
  readTrimmedText,
} from '../../shared/config'
import {
  CONTAINER_CONFIG_KEY,
  SHOW_TITLE_CONFIG_KEY,
  TITLE_BAR_HEIGHT_PX,
  readContainerLayout,
} from '../../shared/container'

const RADIUS_DEFAULT_PX = 4 // 默认圆角半径（px）
const BORDER_WIDTH_DEFAULT_PX = 1 // 默认描边宽度（px）
const DOT_SIZE_DEFAULT_PX = 1 // 默认点阵圆点半径（px）
const DOT_GAP_DEFAULT_PX = 16 // 默认点阵间距（px）
const DOT_OPACITY_DEFAULT = 0.12 // 默认点阵不透明度比例

const props = defineProps<{
  config: Record<string, unknown>
  values: Record<string, unknown>
  meta?: ModuleMeta
}>()

/**
 * 将比例数值转换为百分比字符串。
 * @param ratio 0 到 1 之间的比例值
 */
function toPercent(ratio: number): string {
  return `${Math.round(ratio * 1000) / 10}%`
}

const title = computed(() => readText(props.config.title))
const isTitleShown = computed(() =>
  readBoolean(props.config[SHOW_TITLE_CONFIG_KEY]),
)
const accent = computed(
  () => readTrimmedText(props.config.accent) || 'var(--accent-primary)',
)
const background = computed(() => readText(props.config.background))
const backgroundLayer = computed(() =>
  coverBackground(readText(props.config.backgroundImage)),
)
const showDotGrid = computed(() => readBoolean(props.config.showDotGrid, true))
const dotSize = computed(() =>
  readNumber(props.config.dotSize, DOT_SIZE_DEFAULT_PX),
)
const dotGap = computed(() =>
  readNumber(props.config.dotGap, DOT_GAP_DEFAULT_PX),
)
const dotOpacity = computed(() =>
  readNumber(props.config.dotOpacity, DOT_OPACITY_DEFAULT),
)
const radius = computed(() =>
  readNumber(props.config.radius, RADIUS_DEFAULT_PX),
)
const showBorder = computed(() => readBoolean(props.config.showBorder))
const borderWidth = computed(() =>
  readNumber(props.config.borderWidth, BORDER_WIDTH_DEFAULT_PX),
)
const layout = computed(() =>
  readContainerLayout(props.config[CONTAINER_CONFIG_KEY]),
)

const shellStyle = computed<CSSProperties>(() => {
  const style: CSSProperties = {
    '--dt-container-accent': accent.value,
    '--dt-container-bar-height': `${TITLE_BAR_HEIGHT_PX}px`,
    '--dt-container-radius': `${radius.value}px`,
    '--dt-container-border-w': `${showBorder.value ? borderWidth.value : 0}px`,
    '--dt-container-dot-size': `${dotSize.value}px`,
    '--dt-container-dot-gap': `${dotGap.value}px`,
    '--dt-container-dot-opacity': toPercent(dotOpacity.value),
  }
  if (background.value !== '') style.backgroundColor = background.value
  const layer = backgroundLayer.value
  if (layer.image !== '') {
    style.backgroundImage = layer.image
    if (layer.size !== '') style.backgroundSize = layer.size
    if (layer.position !== '') style.backgroundPosition = layer.position
    if (layer.repeat !== '') style.backgroundRepeat = layer.repeat
  }
  return style
})

const contentStyle = computed<CSSProperties>(() => ({
  padding: `${layout.value.pad}px`,
}))
</script>

<template>
  <div class="dt-container" :style="shellStyle">
    <div v-if="isTitleShown" class="dt-container__bar">
      <span class="dt-container__accent" />
      <span class="dt-container__title">{{ title }}</span>
    </div>
    <div
      class="dt-container__content"
      :class="{ 'dt-container__content--dotted': showDotGrid }"
      :style="contentStyle"
    >
      <slot />
    </div>
  </div>
</template>

<style scoped lang="scss">
.dt-container {
  position: relative;
  display: flex;
  width: 100%;
  height: 100%;
  flex-direction: column;
  overflow: hidden;
  border: var(--dt-container-border-w, 0) solid var(--card-border);
  border-radius: var(--dt-container-radius, var(--radius-sm));
}

.dt-container__bar {
  display: flex;
  height: var(--dt-container-bar-height);
  flex: none;
  align-items: center;
  gap: 8px;
  padding: 0 12px;
}

.dt-container__accent {
  width: var(--card-title-bar-w, 3px);
  height: var(--card-title-bar-h, 13px);
  flex: none;
  border-radius: var(--radius-pill);
  background: var(--dt-container-accent);
  box-shadow: 0 0 var(--card-title-bar-glow, 6px) var(--dt-container-accent);
}

.dt-container__title {
  overflow: hidden;
  min-width: 0;
  flex: 1;
  color: var(--card-title-color, var(--text-title));
  font-size: var(--card-title-size, 13px);
  font-weight: var(--card-title-weight, 600);
  letter-spacing: var(--card-title-ls, 0.025em);
  white-space: nowrap;
  text-overflow: ellipsis;
}

.dt-container__content {
  position: relative;
  min-height: 0;
  flex: 1;
}

.dt-container__content--dotted {
  background-image: radial-gradient(
    circle at var(--dt-container-dot-size, 1px)
      var(--dt-container-dot-size, 1px),
    color-mix(
        in srgb,
        var(--dt-container-accent) var(--dt-container-dot-opacity, 12%),
        transparent
      )
      var(--dt-container-dot-size, 1px),
    transparent 0
  );
  background-size: var(--dt-container-dot-gap, 16px)
    var(--dt-container-dot-gap, 16px);
}
</style>
