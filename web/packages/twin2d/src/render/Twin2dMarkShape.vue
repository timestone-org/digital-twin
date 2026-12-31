<script setup lang="ts">
/**
 * @fileoverview 单条标注渲染组件，负责绘制矩形、辅助线与文字标注及其标签。
 */
import { computed } from 'vue'

import { sanitizeCssValue } from '../cssValue'
import type { Twin2dMarkAlignH, Twin2dMarkAlignV } from '../kinds'
import type { Twin2dMark } from '../types'
import type { FontValue } from '@dt/contracts'

const LABEL_PAD = 10 // 框内标签贴边留白
const BOX_LABEL_GAP = 8 // 框外标签与边框间距
const LINE_LABEL_ABOVE = 10 // 辅助线上方标签间距
const LINE_LABEL_BELOW = 14 // 辅助线下方标签间距
const DASH_PATTERN = '10 7' // 虚线样式模式
const STROKE_FALLBACK = 'var(--accent-primary)' // 默认描边色
const FILL_NONE = 'none' // 空填充关键字
const FIXED_STROKE = 'non-scaling-stroke' // 非缩放描边取值

// 横向对齐到 SVG 文字锚点映射
const H_ANCHOR: Readonly<Record<Twin2dMarkAlignH, string>> = {
  left: 'start',
  center: 'middle',
  right: 'end',
}

// 纵向对齐到 SVG 基线关键字映射
const V_BASELINE: Readonly<Record<Twin2dMarkAlignV, string>> = {
  top: 'hanging',
  middle: 'middle',
  bottom: 'auto',
}

/** 标签的落点与两条对齐。 */
interface MarkLabel {
  x: number
  y: number
  anchor: string
  baseline: string
}

const props = defineProps<{
  /** 已归一化的一条标注。 */
  mark: Twin2dMark
}>()

/**
 * 计算框内标签的定位与对齐参数。
 * @param mark 标注配置
 */
function insideLabel(mark: Twin2dMark): MarkLabel {
  const { labelAlignH: alignH, labelAlignV: alignV } = mark
  const left = alignH === 'left' ? mark.x + LABEL_PAD : mark.x + mark.w / 2
  const top = alignV === 'top' ? mark.y + LABEL_PAD : mark.y + mark.h / 2
  return {
    x: alignH === 'right' ? mark.x + mark.w - LABEL_PAD : left,
    y: alignV === 'bottom' ? mark.y + mark.h - LABEL_PAD : top,
    anchor: H_ANCHOR[alignH],
    baseline: V_BASELINE[alignV],
  }
}

/**
 * 计算矩形或文字标注的标签定位与对齐参数。
 * @param mark 标注配置
 */
function boxLabel(mark: Twin2dMark): MarkLabel {
  if (mark.labelPos === 'inside') return insideLabel(mark)
  const x = mark.x + mark.w / 2
  if (mark.labelPos === 'bottom') {
    return {
      x,
      y: mark.y + mark.h + BOX_LABEL_GAP,
      anchor: 'middle',
      baseline: 'hanging',
    }
  }
  return { x, y: mark.y - BOX_LABEL_GAP, anchor: 'middle', baseline: 'auto' }
}

/**
 * 计算辅助线标注的标签定位与对齐参数。
 * @param mark 标注配置
 */
function lineLabel(mark: Twin2dMark): MarkLabel {
  const x = (mark.x + mark.x2) / 2
  const mid = (mark.y + mark.y2) / 2
  if (mark.labelPos === 'inside') {
    return { x, y: mid, anchor: 'middle', baseline: 'middle' }
  }
  if (mark.labelPos === 'bottom') {
    return {
      x,
      y: mid + LINE_LABEL_BELOW,
      anchor: 'middle',
      baseline: 'hanging',
    }
  }
  return { x, y: mid - LINE_LABEL_ABOVE, anchor: 'middle', baseline: 'auto' }
}

/**
 * 将标注字体配置转换为内联 CSS 样式对象。
 * @param font 标注字体配置
 */
function fontCss(font: FontValue): Record<string, string> {
  const style: Record<string, string> = {}
  const family = sanitizeCssValue(font.family, '')
  if (family !== '') style['font-family'] = family
  if (font.size !== undefined) style['font-size'] = `${font.size}px`
  if (font.weight !== undefined) style['font-weight'] = String(font.weight)
  if (font.letterSpacing !== undefined) {
    style['letter-spacing'] = `${font.letterSpacing}px`
  }
  return style
}

const stroke = computed(() =>
  sanitizeCssValue(props.mark.stroke, STROKE_FALLBACK),
)

const fill = computed(() => sanitizeCssValue(props.mark.fill, FILL_NONE))

const dash = computed<string | undefined>(() =>
  props.mark.strokeDash ? DASH_PATTERN : undefined,
)

const vectorEffect = computed<string | undefined>(() =>
  props.mark.nonScalingStroke ? FIXED_STROKE : undefined,
)

const label = computed<MarkLabel>(() =>
  props.mark.kind === 'line' ? lineLabel(props.mark) : boxLabel(props.mark),
)

const labelFill = computed(() =>
  sanitizeCssValue(props.mark.font.color, stroke.value),
)

const labelStyle = computed(() => fontCss(props.mark.font))
</script>

<template>
  <g
    class="t2m-mark"
    data-test="mark"
    :data-id="mark.id"
    :data-kind="mark.kind"
    :stroke="stroke"
    :stroke-width="mark.strokeWidth"
    :stroke-dasharray="dash"
    :opacity="mark.opacity"
  >
    <rect
      v-if="mark.kind === 'rect'"
      class="t2m-shape"
      data-test="mark-shape"
      :x="mark.x"
      :y="mark.y"
      :width="mark.w"
      :height="mark.h"
      :fill="fill"
      :vector-effect="vectorEffect"
    />
    <line
      v-else-if="mark.kind === 'line'"
      class="t2m-shape"
      data-test="mark-shape"
      :x1="mark.x"
      :y1="mark.y"
      :x2="mark.x2"
      :y2="mark.y2"
      :vector-effect="vectorEffect"
    />
    <text
      v-if="mark.text !== ''"
      class="t2m-label"
      data-test="mark-label"
      :x="label.x"
      :y="label.y"
      :text-anchor="label.anchor"
      :dominant-baseline="label.baseline"
      :fill="labelFill"
      :style="labelStyle"
    >
      {{ mark.text }}
    </text>
  </g>
</template>

<style scoped lang="scss">
.t2m-shape {
  stroke-linejoin: round;
  stroke-linecap: round;
}

.t2m-label {
  font-size: 16px;
  font-weight: 600;
  letter-spacing: 0.02em;
  paint-order: stroke;
  stroke: color-mix(in srgb, var(--surface-base) 80%, transparent);
  stroke-width: 3px;
  stroke-dasharray: none;
}
</style>
