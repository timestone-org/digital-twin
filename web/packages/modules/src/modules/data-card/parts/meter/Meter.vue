<script setup lang="ts">
/**
 * @fileoverview 数据卡片进度条部件的渲染组件，负责计算占比并交由共用进度条展示。
 */
import { computed } from 'vue'

import type { CardPartProps, CardSlotKey } from '../../../../cardParts/types'
import { CARD_SLOT_KEYS } from '../../../../cardParts/types'
import {
  readBoolean,
  readEnum,
  readNumber,
  readText,
} from '../../../../shared/config'
import { fmtTrim, toNumOrNull } from '../../../../shared/format'
import MeterBar from '../../../../shared/MeterBar.vue'
import { litSegments } from '../../../../shared/meter'
import type { MeterScale, MeterVars, MeterView } from '../../../../shared/meter'
import { cellState, reasonOf } from '../../../../shared/slotState'

const props = defineProps<CardPartProps>()

const LOOKS = ['bar', 'track', 'segments'] as const // 进度条形态
const DEFAULT_SEGMENTS = 16 // 分段模式默认格数
const SOURCES = ['auto', 'ratio', 'range', 'share'] as const // 占比计算方式

const look = computed(() => readEnum(props.part.look, LOOKS, 'bar'))

const source = computed(() => readEnum(props.part.source, SOURCES, 'auto'))

/** 当前部件配置的显式数据槽位。 */
const slot = computed<CardSlotKey>(() =>
  readEnum(props.part.slot, CARD_SLOT_KEYS, 'value'),
)

/** 实际参与占比计算的来源槽位。 */
const sourceSlot = computed<CardSlotKey>(() => {
  if (source.value !== 'auto') return slot.value
  if (props.meta.hasSlots) {
    return props.meta.slots.ratio === undefined ? 'value' : 'ratio'
  }
  return toNumOrNull(props.cell.values.ratio) === null ? 'value' : 'ratio'
})

/**
 * 读取指定槽位的有效原始值。
 * @param key 数据槽位键
 */
function trustedValue(key: CardSlotKey): unknown {
  const slotMeta = props.meta.slots[key]
  return slotMeta !== undefined && slotMeta.state !== 'ok'
    ? undefined
    : props.cell.values[key]
}

const raw = computed(() => trustedValue(sourceSlot.value))

const state = computed(() =>
  cellState(props.meta.slots[sourceSlot.value], raw.value, props.meta.hasSlots),
)

const statusReason = computed(() =>
  props.meta.hasSlots && state.value !== 'ok'
    ? reasonOf(state.value, props.meta.slots[sourceSlot.value])
    : '',
)

/**
 * 按配置的量程上下限将读数折算为百分比。
 * @param value 待折算的数值
 */
function byRange(value: number): number | null {
  const min = readNumber(props.part.min, 0)
  const max = readNumber(props.part.max, 100)
  const span = max - min
  return span <= 0 ? null : ((value - min) / span) * 100
}

/** 计算得到的原始百分比占比。 */
const percent = computed<number | null>(() => {
  if (state.value !== 'ok') return null
  const value = toNumOrNull(raw.value)
  if (value === null) return null
  if (source.value === 'auto') {
    return sourceSlot.value === 'ratio' ? value : byRange(value)
  }
  if (source.value === 'ratio') return value
  if (source.value === 'range') return byRange(value)
  const total = props.cell.totals[slot.value]
  return total === undefined || total === 0 ? null : (value / total) * 100
})

/** 传入进度条组件展示的视图数据。 */
const view = computed<MeterView>(() => {
  const pct = percent.value
  if (pct === null)
    return { show: false, label: '', text: '', fill: '', segments: null }
  const clamped = Math.max(0, Math.min(100, pct))
  return {
    show: true,
    label: readText(props.part.caption),
    text: readBoolean(props.part.showPercent, true)
      ? `${fmtTrim(pct, 1)}%`
      : '',
    fill: clamped > 0 ? `${fmtTrim(clamped, 1)}%` : '',
    segments:
      look.value === 'segments'
        ? litSegments(pct, readNumber(props.part.segments, DEFAULT_SEGMENTS))
        : null,
  }
})

/** 粗轨道形态下的量程与目标标注配置。 */
const scale = computed<MeterScale | null>(() => {
  if (look.value !== 'track') return null
  const target = readBoolean(props.part.showTarget, false)
    ? toNumOrNull(trustedValue('aux'))
    : null
  return {
    min: readNumber(props.part.min, 0),
    max: readNumber(props.part.max, 100),
    target,
    targetLabel: readText(props.part.targetLabel, '目标 '),
    wanFormat: false,
    wanDigits: 1,
    precision: props.cell.format.precision,
    pillValue: null,
    pillUnit: props.cell.format.unit,
  }
})

/** 进度条组件外观样式变量。 */
const vars = computed<MeterVars>(() => {
  const width = readNumber(props.part.width, 0)
  const color = readText(props.part.color)
  const glow = readNumber(props.part.glow, 6)
  const out: MeterVars = {
    '--dt-meter-h': `${String(readNumber(props.part.height, 4))}px`,
    '--dt-meter-w': width === 0 ? '100%' : `${String(width)}px`,
  }
  if (color !== '') out['--dt-meter-color'] = color
  if (glow > 0) out['--dt-meter-glow'] = `${String(glow)}px`
  if (look.value === 'segments') {
    out['--dt-meter-gap'] = `${String(readNumber(props.part.gap, 3))}px`
  }
  return out
})
</script>

<template>
  <div v-if="view.show" class="dc-meter" :style="vars">
    <MeterBar
      :meter="view"
      :dot="readBoolean(part.dot, false)"
      :kind="look"
      :scale="scale"
    />
  </div>
  <span
    v-else-if="statusReason !== ''"
    class="dc-meter__status"
    :class="`dc-meter__status--${state}`"
    :title="statusReason"
    >{{ cell.format.emptyText }}</span
  >
</template>

<style scoped lang="scss">
.dc-meter {
  width: 100%;
  min-width: 0;
}

.dc-meter__status {
  color: var(--text-disabled);
  font-size: 12px;
}

.dc-meter__status--pending {
  color: var(--text-secondary);
  opacity: 0.7;
}

.dc-meter__status--error {
  color: var(--state-danger);
}
</style>
