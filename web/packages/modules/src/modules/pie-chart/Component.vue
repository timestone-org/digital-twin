<script setup lang="ts">
/** @fileoverview pie-chart 构成环图组件，负责绑定扇区数据并处理图元点击联动。 */
import type { InteractionEvent, ModuleMeta } from '@dt/contracts'
import { computed } from 'vue'

import type { ChartBuild } from '../../shared/chart/chartKit'
import ChartShell from '../../shared/chart/ChartShell.vue'
import { buildPieOption, pickedSliceValue } from './option'
import {
  ariaSummaryOf,
  buildSliceViews,
  emptyStateOf,
  signatureOf,
  SLICE_SLOT_KEY,
} from './slices'

const PARTIAL_MERGE = ['series', 'legend', 'title'] // 数值更新时需替换的图表配置键

const props = defineProps<{
  config: Record<string, unknown>
  meta?: ModuleMeta
  values: Record<string, unknown>
}>()

const emit = defineEmits<{ interaction: [event: InteractionEvent] }>()

const views = computed(() =>
  buildSliceViews({
    config: props.config,
    rows: props.values[SLICE_SLOT_KEY],
    slots: props.meta?.slots,
  }),
)

const signature = computed(() => signatureOf(views.value))

const empty = computed(() => emptyStateOf(props.config, views.value))

const ariaSummary = computed(() => ariaSummaryOf(views.value))

/**
 * 构建构成环图的图表配置。
 * @param theme 当前主题配色
 * @param resolve 主题变量解析函数
 */
const build: ChartBuild = (theme, resolve) =>
  buildPieOption(props.config, views.value, theme, resolve)

/**
 * 提取被点击扇区对应的联动值。
 * @param params 图元点击回调参数
 */
function pickValue(params: unknown): string {
  return pickedSliceValue(views.value, params)
}

/**
 * 向上转发扇区点击产生的联动事件。
 * @param event 联动事件对象
 */
function onPick(event: InteractionEvent): void {
  emit('interaction', event)
}
</script>

<template>
  <ChartShell
    :class="{
      'pie-shelf': config.chartStyle === 'raised',
      'pie-shelf--legend':
        config.chartStyle === 'raised' && config.showLegend !== false,
    }"
    :config="config"
    :values="values"
    :build="build"
    :is-empty="empty.isEmpty"
    :empty-text="empty.text"
    :aria-summary="ariaSummary"
    :item-click="{ emit: onPick, readValue: pickValue }"
    :partial-merge="PARTIAL_MERGE"
    :values-deep="false"
    :watch-values="() => signature"
  />
</template>

<style scoped lang="scss">
.pie-shelf :deep(.dt-chart__canvas) {
  height: 133%;
  transform-origin: top center;
  transform: scaleY(0.75);
}
.pie-shelf--legend :deep(.dt-chart__body)::before {
  content: '';
  position: absolute;
  width: 48%;
  height: 48%;
  left: 4%;
  top: 32%;
  border: 1px solid var(--border-hover);
  border-radius: 50%;
  box-shadow:
    0 5px 0 var(--surface-sunken),
    inset 0 -3px 0 var(--border-default);
  pointer-events: none;
}
.pie-shelf :deep(.dt-chart__body) {
  overflow: hidden;
}
</style>
