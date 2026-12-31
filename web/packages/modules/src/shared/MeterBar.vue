<script setup lang="ts">
/**
 * @fileoverview 通用进度展示组件，支持细条、粗轨道与分段格子三种模式，
 * 按传入的进度数据与主题样式变量完成渲染。
 */
import { computed, type CSSProperties } from 'vue'

import { fmtDecimal, fmtNumber, NO_DATA } from './format'
import type { MeterKind, MeterScale, MeterView } from './meter'

const props = withDefaults(
  defineProps<{
    meter: MeterView
    /** 条前面的发光圆点。 */
    dot: boolean
    kind?: MeterKind
    scale?: MeterScale | null
  }>(),
  { kind: 'bar', scale: null },
)

const WAN = 10000 // 「万」单位换算门槛
const TICK_COUNT = 4 // 粗轨道刻度数量
const EDGE_FRAC = 0.02 // 贴边对齐切换阈值

/** 是否启用「万」单位格式。 */
const useWan = computed(() => {
  const scale = props.scale
  return scale !== null && scale.wanFormat && scale.max >= WAN
})

/**
 * 格式化刻度值文本。
 * @param value 刻度处量程值
 */
function tickText(value: number): string {
  const digits = props.scale?.wanDigits ?? 0
  return useWan.value
    ? `${fmtDecimal(value / WAN, digits)}万`
    : fmtNumber(value, 0)
}

/**
 * 格式化轨道读数与目标标签文本。
 * @param value 原始数值
 */
function readoutText(value: number): string {
  const scale = props.scale
  return useWan.value
    ? `${fmtDecimal(value / WAN, scale?.wanDigits ?? 0)}万`
    : fmtNumber(value, scale?.precision ?? 0)
}

/**
 * 计算贴近轨道两端时的水平对齐偏移量。
 * @param frac 落点在量程上的比例
 */
function edgeShift(frac: number): string {
  if (frac <= EDGE_FRAC) return '0'
  return frac >= 1 - EDGE_FRAC ? '-100%' : '-50%'
}

/** 目标标记落在量程上的比例；无有效目标或非粗轨道模式时为空。 */
const targetFrac = computed(() => {
  const scale = props.scale
  if (props.kind !== 'track' || scale === null || scale.target === null) {
    return null
  }
  const span = scale.max - scale.min
  if (span <= 0) return null
  return Math.max(0, Math.min(1, (scale.target - scale.min) / span))
})

const targetText = computed(() => {
  const scale = props.scale
  if (targetFrac.value === null || scale === null || scale.target === null) {
    return ''
  }
  return `${scale.targetLabel}${readoutText(scale.target)}`
})

const targetLabelStyle = computed<CSSProperties>(() => {
  const frac = targetFrac.value ?? 0
  return { left: `${frac * 100}%`, transform: `translateX(${edgeShift(frac)})` }
})

/** 粗轨道模式下的等距刻度列表。 */
const ticks = computed(() => {
  const scale = props.scale
  if (scale === null || props.kind !== 'track') return []
  const span = scale.max - scale.min
  if (span <= 0) return []
  return Array.from({ length: TICK_COUNT }, (_, index) => {
    const frac = index / (TICK_COUNT - 1)
    return {
      key: `tick-${String(index)}`,
      label: tickText(scale.min + span * frac),
      style: {
        left: `${frac * 100}%`,
        transform: `translateX(${edgeShift(frac)})`,
      } satisfies CSSProperties,
    }
  })
})

/** 分段模式下的格子点亮列表。 */
const blocks = computed(() => {
  const seg = props.meter.segments
  if (props.kind !== 'segments' || seg === null) return []
  return Array.from({ length: seg.total }, (_, index) => ({
    key: `seg-${String(index)}`,
    on: index < seg.lit,
  }))
})

/** 粗轨道内展示的读数、单位与占比文本。 */
const pillText = computed(() => {
  const scale = props.scale
  if (props.kind !== 'track' || scale === null || scale.pillValue === null) {
    return ''
  }
  const pct = props.meter.text
  const share = pct === '' || pct === NO_DATA ? '' : ` (${pct})`
  return `${readoutText(scale.pillValue)}${scale.pillUnit}${share}`
})
</script>

<template>
  <div class="dt-meter" :class="`dt-meter--${kind}`">
    <i v-if="meter.label !== ''" class="dt-meter__label">{{ meter.label }}</i>
    <b v-if="meter.text !== ''" class="dt-meter__pct">{{ meter.text }}</b>
    <i v-if="dot" class="dt-meter__dot" aria-hidden="true" />
    <span class="dt-meter__wrap">
      <span v-if="blocks.length > 0" class="dt-meter__blocks">
        <i
          v-for="block in blocks"
          :key="block.key"
          class="dt-meter__block"
          :class="{ 'dt-meter__block--on': block.on }"
          aria-hidden="true"
        />
      </span>
      <span v-else class="dt-meter__track">
        <span
          v-if="meter.fill !== ''"
          class="dt-meter__fill"
          :style="{ width: meter.fill }"
        />
        <span v-if="pillText !== ''" class="dt-meter__pill">{{
          pillText
        }}</span>
        <i
          v-if="targetFrac !== null"
          class="dt-meter__target"
          :style="{ left: `${targetFrac * 100}%` }"
          aria-hidden="true"
        />
        <span
          v-if="targetText !== ''"
          class="dt-meter__target-label"
          :style="targetLabelStyle"
          >{{ targetText }}</span
        >
      </span>
      <span v-if="ticks.length > 0" class="dt-meter__ticks">
        <i
          v-for="tick in ticks"
          :key="tick.key"
          class="dt-meter__tick"
          :style="tick.style"
          >{{ tick.label }}</i
        >
      </span>
    </span>
  </div>
</template>

<style scoped lang="scss">
.dt-meter {
  --dt-meter-ink: var(
    --dt-meter-color,
    var(--dt-meter-base, var(--accent-primary))
  );

  display: flex;
  flex: 1 1 auto;
  align-items: center;
  min-width: 0;
  white-space: nowrap;
  gap: 5px;
}

.dt-meter__label {
  flex: none;
  color: var(--text-secondary);
  font-style: normal;
  font-size: 11px;
  line-height: 1;
}

.dt-meter__pct {
  flex: none;
  color: var(--dt-meter-ink);
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
  text-shadow: 0 0 6px var(--dt-meter-ink);
}

.dt-meter__dot {
  flex: none;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--dt-meter-ink);
  box-shadow: 0 0 6px var(--dt-meter-ink);
}

.dt-meter__wrap {
  display: block;
  flex: 1 1 auto;
  min-width: 36px;
  max-width: var(--dt-meter-w, 100%);
}

.dt-meter__track {
  position: relative;
  display: block;
  width: 100%;
  border-radius: var(--radius-pill);
  background: color-mix(in srgb, var(--accent-primary) 16%, transparent);
}

.dt-meter--bar .dt-meter__track {
  overflow: hidden;
  height: var(--dt-meter-h, 4px);
  min-height: 2px;
}

.dt-meter--track .dt-meter__track {
  overflow: visible;
  height: 18px;
  background: color-mix(in srgb, var(--border-strong) 55%, transparent);
}

.dt-meter__blocks {
  display: flex;
  gap: var(--dt-meter-gap, 3px);
  width: 100%;
}

.dt-meter__block {
  flex: 1 1 0;
  min-width: 0;
  height: var(--dt-meter-h, 8px);
  border-radius: 1px;
  background: color-mix(in srgb, var(--text-primary) 12%, transparent);
  transition: background 0.3s ease;
}

.dt-meter__block--on {
  background: var(--dt-meter-ink);
  box-shadow: 0 0 var(--dt-meter-glow, 0px) var(--dt-meter-ink);
}

.dt-meter__fill {
  position: absolute;
  inset: 0 auto 0 0;
  min-width: 2px;
  height: 100%;
  border-radius: var(--radius-pill);
  background: var(--dt-meter-ink);
  box-shadow: 0 0 var(--dt-meter-glow, 0px) var(--dt-meter-ink);
  transition: width 0.4s ease;
}

.dt-meter--track .dt-meter__fill {
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--dt-meter-ink) 60%, transparent),
    var(--dt-meter-ink)
  );
}

.dt-meter__pill {
  position: absolute;
  top: 50%;
  left: 10px;
  transform: translateY(-50%);
  color: var(--text-title);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
  white-space: nowrap;
  text-shadow: 0 1px 2px
    color-mix(in srgb, var(--text-inverse) 70%, transparent);
  pointer-events: none;
}

.dt-meter__target {
  position: absolute;
  top: -3px;
  bottom: -3px;
  width: 0;
  border-left: 1px dashed var(--state-warning);
}

.dt-meter__target-label {
  position: absolute;
  bottom: calc(100% + 2px);
  color: var(--state-warning);
  font-size: 10px;
  white-space: nowrap;
}

.dt-meter__ticks {
  position: relative;
  display: block;
  height: 14px;
  margin-top: 5px;
}

.dt-meter__tick {
  position: absolute;
  top: 0;
  color: var(--text-secondary);
  font-style: normal;
  font-size: 10px;
  white-space: nowrap;
}

@media (prefers-reduced-motion: reduce) {
  .dt-meter__fill {
    transition: none;
  }
}
</style>
