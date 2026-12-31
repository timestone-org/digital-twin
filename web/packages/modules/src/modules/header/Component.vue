<script setup lang="ts">
/**
 * @fileoverview 头部装饰容器组件，提供背景、风格修饰与子节点插槽。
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
import {
  PODIUM_BACKGROUND,
  isModernHeaderVariant,
  normalizeDeco,
  normalizeVariant,
} from './options'

const props = defineProps<{
  config: Record<string, unknown>
  values: Record<string, unknown>
  meta?: ModuleMeta
}>()

const PLAIN_VARIANT = 'plain' // 素净风格标识，不启用装饰效果

const INSET_MAX = 49 // 底线两侧内缩的最大百分比

const layout = computed(() =>
  readContainerLayout(props.config[CONTAINER_CONFIG_KEY]),
)

const variant = computed(() => normalizeVariant(readText(props.config.variant)))
const deco = computed(() => normalizeDeco(readText(props.config.deco, 'bars')))
const modern = computed(() => isModernHeaderVariant(variant.value))
const isDecorated = computed(
  () => variant.value !== PLAIN_VARIANT && !modern.value,
)

/** 生效的强调色，缺省时使用主题主强调色。 */
const accent = computed(
  () => readTrimmedText(props.config.accent) || 'var(--accent-primary)',
)
const designStyle = computed<CSSProperties>(() => ({
  '--dt-header-secondary':
    readTrimmedText(props.config.secondaryAccent) || 'var(--accent-secondary)',
  opacity:
    Math.min(100, Math.max(0, readNumber(props.config.surfaceStrength, 70))) /
    100,
}))
const background = computed(() => readText(props.config.background))
const isScanlineShown = computed(
  () => readBoolean(props.config.scanlines, true) && isDecorated.value,
)

/** 背景底图样式。 */
const bgLayer = computed(() => {
  const image = readTrimmedText(props.config.bgImage)
  return modern.value && image === PODIUM_BACKGROUND
    ? ''
    : bannerBackground(image)
})
/** 是否显示背景装饰层。 */
const isBgLayerShown = computed(
  () => bgLayer.value !== '' || variant.value === 'podium',
)
/** 是否启用翼台轮廓样式。 */
const isPodiumOutline = computed(
  () => variant.value === 'podium' && bgLayer.value === '',
)

const isScanShown = computed(
  () => readBoolean(props.config.scan) && isDecorated.value,
)
const isScanAbove = computed(() => readBoolean(props.config.scanAbove, true))

/** 夹取后的底线内缩百分比。 */
const glowLineInset = computed(() => {
  const value = readNumber(props.config.glowLineInset, 0)
  return value > 0 ? Math.min(value, INSET_MAX) : 0
})

/** 根据配置生成容器样式变量。 */
const shellVars = computed<CSSProperties>(() => {
  const vars: Record<string, string> = { '--dt-header-accent': accent.value }
  const gap = readNumber(props.config.decoGap, 0)
  if (gap > 0) vars['--dt-deco-gap'] = `${gap}px`
  if (bgLayer.value !== '') vars['--dt-header-bg'] = bgLayer.value
  const filter = readText(props.config.bgFilter)
  if (filter !== '') vars['--dt-header-bg-filter'] = filter
  if (isScanShown.value) {
    const width = readNumber(props.config.scanWidth, 30)
    const seconds = readNumber(props.config.scanDuration, 4)
    if (width > 0) vars['--dt-scan-w'] = `${width}%`
    if (seconds > 0) vars['--dt-scan-dur'] = `${seconds}s`
    vars['--dt-scan-color'] = readText(
      props.config.scanColor,
      'var(--card-border)',
    )
  }
  if (glowLineInset.value > 0) {
    vars['--dt-glowline-inset'] = `${glowLineInset.value}%`
  }
  if (!readBoolean(props.config.glowLineGlow, true)) {
    vars['--dt-glowline-shadow'] = 'none'
  }
  return vars
})

const shellStyle = computed<CSSProperties>(() => {
  const style: CSSProperties = { ...shellVars.value }
  if (background.value !== '') style.backgroundColor = background.value
  return style
})

const contentStyle = computed<CSSProperties>(() => ({
  padding: `${layout.value.pad}px`,
}))
</script>

<template>
  <div
    class="dt-header"
    :class="[`dt-header--${variant}`, { 'dt-scanlines': isScanlineShown }]"
    :style="shellStyle"
  >
    <i
      v-if="isBgLayerShown"
      class="dt-header__bg"
      :class="{ 'dt-header__bg--podium': isPodiumOutline }"
      aria-hidden="true"
    />

    <div
      v-if="modern"
      class="dt-header__design"
      :style="designStyle"
      aria-hidden="true"
    >
      <i class="dt-header__plane" />
    </div>

    <div
      v-if="deco !== 'none' && isDecorated"
      class="dt-header__deco"
      :class="`dt-header__deco--${deco}`"
      aria-hidden="true"
    >
      <span class="dt-header__deco-bar dt-header__deco-bar--l" />
      <span class="dt-header__deco-bar dt-header__deco-bar--r" />
    </div>

    <div class="dt-header__content" :style="contentStyle"><slot /></div>

    <span
      v-if="isScanShown"
      class="dt-header__scan"
      :class="{ 'dt-header__scan--above': isScanAbove }"
      aria-hidden="true"
    />
  </div>
</template>

<style scoped lang="scss">
@use './deco';
@use './variants';
@use './modern';
@use './shell';
</style>
