<script setup lang="ts">
/**
 * @fileoverview 弧度盘组件：渲染弧形轨道、进度填充、可选指针与刻度，并定位中心读数层。
 */
import { computed, useId, type CSSProperties } from 'vue'
import { keyedList } from '@dt/ui'

import {
  arcAngleAt,
  GAUGE_NEEDLE_HUB_RADIUS,
  arcFrame,
  needlePath,
} from './geometry'

import type { GaugeView } from './gauges'
import type { GaugeLook } from './look'

const props = defineProps<{ view: GaugeView; look: GaugeLook }>()

/** 中心读数插槽；未提供时不显示中心读数层。 */
defineSlots<{ center?: () => unknown }>()

/** 弧形渐变的实例唯一标识。 */
const gradientId = `gc-arc-${useId()}`

/** 非纯色填充时引用实例渐变。 */
const arcStroke = computed(() =>
  props.look.fillStyle === 'solid' ? '' : `url(#${gradientId})`,
)

/** 自定义色标列表；非自定义色标模式为空。 */
const stops = computed(() =>
  props.look.fillStyle === 'stops'
    ? keyedList(
        props.look.colorStops,
        (stop) => `${String(stop.at)}:${stop.color}`,
      )
    : [],
)

/**
 * 将数值格式化为紧凑字符串。
 * @param value 待格式化的数值
 */
function compact(value: number): string {
  return String(Number(value.toFixed(3)))
}

/** 是否启用弧形满弧指针指示模式。 */
const hasNeedle = computed(
  () => props.look.shape === 'arc' && props.look.indicator === 'needle',
)

const needleD = computed(() =>
  needlePath(
    props.view.percent,
    props.look.geometry.arcSpan,
    props.look.geometry.thickness,
  ),
)

/** 弧形有效取景范围及读数定位比例。 */
const frame = computed(() =>
  arcFrame(
    props.look.geometry.thickness,
    props.look.geometry.arcSpan,
    hasNeedle.value,
  ),
)

const viewBox = computed(
  () => `0 ${String(frame.value.minY)} 100 ${String(frame.value.height)}`,
)

/** 表盘容器的宽高比样式。 */
const dialStyle = computed<CSSProperties>(() => ({
  aspectRatio: `100 / ${String(frame.value.height)}`,
}))

/** 中心读数层的纵向定位样式。 */
const readStyle = computed<CSSProperties>(() => {
  const f = frame.value
  const top = hasNeedle.value ? f.needleReadRatio : f.centerRatio
  return {
    top: `${compact(top * 100)}%`,
    transform: hasNeedle.value ? undefined : 'translateY(-50%)',
  }
})
</script>

<template>
  <span class="gc-dial" :style="dialStyle">
    <svg
      class="gc-arc"
      :viewBox="viewBox"
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
    >
      <defs v-if="arcStroke !== ''">
        <linearGradient
          :id="gradientId"
          :x1="stops.length > 0 ? 0 : 0"
          :y1="stops.length > 0 ? 0 : 1"
          :x2="stops.length > 0 ? 1 : 0"
          :y2="0"
        >
          <template v-if="stops.length > 0">
            <stop
              v-for="{ item: stop, key } in stops"
              :key="key"
              :offset="`${String(stop.at)}%`"
              :stop-color="stop.color"
            />
          </template>
          <template v-else>
            <stop class="gc-arc__stop-a" offset="0%" />
            <stop class="gc-arc__stop-b" offset="100%" />
          </template>
        </linearGradient>
      </defs>
      <g
        v-if="view.ticks.length"
        class="gc-arc__graduations"
        aria-hidden="true"
      >
        <circle
          cx="50"
          cy="50"
          r="32.5"
          fill="none"
          stroke="var(--border-hover)"
          stroke-width="1.3"
        />
        <path
          v-for="tick in view.ticks"
          :key="tick.key"
          d="M50 14.5v3"
          :transform="
            'rotate(' +
            arcAngleAt(tick.percent, look.geometry.arcSpan) +
            ' 50 50)'
          "
          fill="none"
          stroke="var(--gc-tone)"
          stroke-width="1.35"
          stroke-linecap="round"
        />
      </g>
      <path
        class="gc-arc__track"
        :d="look.geometry.arcPath"
        fill="none"
        :stroke-width="look.geometry.thickness"
        stroke-linecap="round"
      />
      <path
        v-if="hasNeedle"
        class="gc-arc__fill gc-arc__fill--full"
        :d="look.geometry.arcPath"
        fill="none"
        :stroke-width="look.geometry.thickness"
        stroke-linecap="round"
        :style="{ stroke: arcStroke }"
      />
      <path
        v-else-if="view.fill !== ''"
        class="gc-arc__fill"
        :d="look.geometry.arcPath"
        fill="none"
        :stroke-width="look.geometry.thickness"
        stroke-linecap="round"
        pathLength="100"
        stroke-dasharray="100"
        :stroke-dashoffset="view.dashOffset"
        :style="{ stroke: arcStroke }"
      />
      <g v-if="hasNeedle && view.percent !== null" class="gc-needle">
        <path class="gc-needle__blade" :d="needleD" />
        <circle
          class="gc-needle__hub"
          cx="50"
          cy="50"
          :r="GAUGE_NEEDLE_HUB_RADIUS"
        />
      </g>
    </svg>
    <span
      v-if="$slots.center !== undefined"
      class="gc-center"
      :style="readStyle"
      ><slot name="center"
    /></span>
  </span>
</template>

<style scoped lang="scss">
@use './variants';
</style>
