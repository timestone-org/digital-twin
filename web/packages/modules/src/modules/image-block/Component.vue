<script setup lang="ts">
/** @fileoverview 静态图片块渲染组件，展示素材、图片地址或背景样式并应用画面调节；未配置或加载失败时显示占位文案。 */
import type { ModuleMeta } from '@dt/contracts'
import { computed, ref, watch, type CSSProperties } from 'vue'

import ModulePanel from '../../shared/ModulePanel.vue'
import {
  readBoolean,
  readEnum,
  readNumber,
  readText,
  readTrimmedText,
} from '../../shared/config'
import { isAssetRef, resolveImageValue } from '../../shared/assetImage'
import { imageSourceKind } from '../../shared/background'

const props = defineProps<{
  config: Record<string, unknown>
  values: Record<string, unknown>
  meta?: ModuleMeta
}>()

const FITS = ['contain', 'cover', 'fill'] as const // 图片填充方式选项
const POSITIONS = ['center', 'top', 'bottom', 'left', 'right'] as const // 图片对齐位置选项
const REPEATS = ['no-repeat', 'repeat', 'repeat-x', 'repeat-y'] as const // 背景平铺方式选项
// 填充方式对应的背景尺寸映射
const BACKGROUND_SIZES = {
  contain: 'contain',
  cover: 'cover',
  fill: '100% 100%',
} as const

const title = computed(() => readText(props.config.title))
const rawSrc = computed(() => readTrimmedText(props.config.src))
const source = computed(() => resolveImageValue(rawSrc.value))
const kind = computed(() => imageSourceKind(source.value))
const isBrokenRef = computed(
  () => isAssetRef(rawSrc.value) && source.value === '',
)
const alt = computed(() => readText(props.config.alt))
const fit = computed(() => readEnum(props.config.fit, FITS, 'contain'))
const position = computed(() =>
  readEnum(props.config.position, POSITIONS, 'center'),
)

/**
 * 生成以 100% 为默认值的滤镜片段；等于默认值时省略。
 * @param name 滤镜函数名
 * @param raw 原始配置值
 */
function percentFilter(name: string, raw: unknown): string | null {
  const value = Math.max(0, readNumber(raw, 100))
  return value === 100 ? null : `${name}(${value}%)`
}

/**
 * 生成以 0% 为默认值的滤镜片段；等于默认值时省略。
 * @param name 滤镜函数名
 * @param raw 原始配置值
 */
function amountFilter(name: string, raw: unknown): string | null {
  const value = Math.max(0, readNumber(raw, 0))
  return value === 0 ? null : `${name}(${value}%)`
}

const filter = computed(() => {
  const blur = Math.max(0, readNumber(props.config.blur, 0))
  const hueRotate = readNumber(props.config.hueRotate, 0)
  const parts = [
    blur > 0 ? `blur(${blur}px)` : null,
    amountFilter('grayscale', props.config.grayscale),
    percentFilter('brightness', props.config.brightness),
    percentFilter('contrast', props.config.contrast),
    percentFilter('saturate', props.config.saturate),
    hueRotate === 0 ? null : `hue-rotate(${hueRotate}deg)`,
    amountFilter('invert', props.config.invert),
    amountFilter('sepia', props.config.sepia),
  ].filter((part) => part !== null)
  return parts.join(' ')
})

const transform = computed(() => {
  const rotate = readNumber(props.config.rotate, 0)
  const parts = [
    readBoolean(props.config.flipX) ? 'scaleX(-1)' : null,
    readBoolean(props.config.flipY) ? 'scaleY(-1)' : null,
    rotate === 0 ? null : `rotate(${rotate}deg)`,
  ].filter((part) => part !== null)
  return parts.join(' ')
})

const commonStyle = computed<CSSProperties>(() => {
  const opacity = Math.min(
    100,
    Math.max(0, readNumber(props.config.opacity, 100)),
  )
  const rounded = Math.max(0, readNumber(props.config.rounded, 0))
  const style: CSSProperties = { opacity: opacity / 100 }
  if (rounded > 0) style.borderRadius = `${rounded}px`
  if (transform.value !== '') style.transform = transform.value
  if (filter.value !== '') style.filter = filter.value
  return style
})

const imageStyle = computed<CSSProperties>(() => ({
  ...commonStyle.value,
  objectFit: fit.value,
  objectPosition: position.value,
}))

const cssStyle = computed<CSSProperties>(() => ({
  ...commonStyle.value,
  backgroundImage: source.value,
  backgroundSize: BACKGROUND_SIZES[fit.value],
  backgroundPosition: position.value,
  backgroundRepeat: readEnum(props.config.repeat, REPEATS, 'no-repeat'),
}))

const hasFailed = ref(false)
watch(source, () => {
  hasFailed.value = false
})

const placeholder = computed(() =>
  hasFailed.value || isBrokenRef.value
    ? readText(props.config.errorText, '图片加载失败')
    : readText(props.config.emptyText, '未设置图片'),
)
</script>

<template>
  <ModulePanel :title="title">
    <div class="dt-image-block">
      <img
        v-if="kind === 'url' && !hasFailed"
        class="dt-image-block__image"
        :src="source"
        :alt="alt"
        :style="imageStyle"
        loading="lazy"
        @error="hasFailed = true"
      />
      <span
        v-else-if="kind === 'css'"
        class="dt-image-block__css"
        :style="cssStyle"
      />
      <span v-else class="dt-image-block__empty">{{ placeholder }}</span>
    </div>
  </ModulePanel>
</template>

<style scoped lang="scss">
.dt-image-block {
  display: flex;
  width: 100%;
  height: 100%;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.dt-image-block__image,
.dt-image-block__css {
  display: block;
  width: 100%;
  height: 100%;
}

.dt-image-block__empty {
  color: var(--text-disabled);
  font-size: 12px;
}
</style>
