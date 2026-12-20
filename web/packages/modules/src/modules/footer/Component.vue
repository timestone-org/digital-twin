<script setup lang="ts">
/**
 * @fileoverview 页脚容器渲染组件，用于展示背景、顶部分隔线、高光效果与默认插槽内容。
 */
import type { ModuleMeta } from '@dt/contracts'
import { computed, type CSSProperties } from 'vue'

import { bannerBackground } from '../../shared/background'
import {
  readBoolean,
  readNumber,
  readText,
  readTrimmedText,
} from '../../shared/config'
import {
  CONTAINER_CONFIG_KEY,
  readContainerLayout,
} from '../../shared/container'

const DIVIDER_WIDTH_DEFAULT_PX = 1 // 顶部分隔线默认宽度（px）
const SWEEP_OPACITY_DEFAULT = 0.6 // 顶边高光默认强度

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

const accent = computed(
  () => readTrimmedText(props.config.accent) || 'var(--accent-primary)',
)
const background = computed(() => readText(props.config.background))
const bgLayer = computed(() =>
  bannerBackground(readText(props.config.backgroundImage)),
)
const showDotGrid = computed(() => readBoolean(props.config.showDotGrid))
const dividerWidth = computed(() =>
  readNumber(props.config.dividerWidth, DIVIDER_WIDTH_DEFAULT_PX),
)
const sweepOpacity = computed(() =>
  readNumber(props.config.sweepOpacity, SWEEP_OPACITY_DEFAULT),
)
const layout = computed(() =>
  readContainerLayout(props.config[CONTAINER_CONFIG_KEY]),
)

const shellStyle = computed<CSSProperties>(() => {
  const style: CSSProperties = {
    '--dt-footer-accent': accent.value,
    '--dt-footer-divider-w': `${dividerWidth.value}px`,
    '--dt-footer-sweep-opacity': toPercent(sweepOpacity.value),
  }
  if (bgLayer.value !== '') style['--dt-footer-bg'] = bgLayer.value
  if (background.value !== '') style.backgroundColor = background.value
  return style
})

const contentStyle = computed<CSSProperties>(() => ({
  padding: `${layout.value.pad}px`,
}))
</script>

<template>
  <div
    class="dt-footer"
    :class="{ 'dt-footer--sweepless': sweepOpacity <= 0 }"
    :style="shellStyle"
  >
    <i v-if="bgLayer !== ''" class="dt-footer__bg" aria-hidden="true" />
    <div
      class="dt-footer__content"
      :class="{ 'dt-footer__content--dotted': showDotGrid }"
      :style="contentStyle"
    >
      <slot />
    </div>
  </div>
</template>

<style scoped lang="scss">
.dt-footer {
  position: relative;
  display: flex;
  width: 100%;
  height: 100%;
  flex-direction: column;
  overflow: hidden;
  border-top: var(--dt-footer-divider-w, 1px) solid var(--dt-footer-accent);
}

.dt-footer::before {
  position: absolute;
  top: 0;
  right: 0;
  left: 0;
  z-index: 1;
  height: 1px;
  background: linear-gradient(
    90deg,
    transparent,
    color-mix(
      in srgb,
      var(--dt-footer-accent) var(--dt-footer-sweep-opacity, 60%),
      transparent
    ),
    transparent
  );
  content: '';
  pointer-events: none;
}

.dt-footer--sweepless::before {
  content: none;
}

.dt-footer__bg {
  position: absolute;
  z-index: 0;
  inset: 0;
  pointer-events: none;
  background: var(--dt-footer-bg, none);
}

.dt-footer__content {
  position: relative;
  z-index: 2;
  min-height: 0;
  flex: 1;
}

.dt-footer__content--dotted {
  background-image: radial-gradient(
    circle at 1px 1px,
    color-mix(in srgb, var(--dt-footer-accent) 12%, transparent) 1px,
    transparent 0
  );
  background-size: 16px 16px;
}
</style>
