<script setup lang="ts">
/**
 * @fileoverview 日历热力图渲染组件，负责绑定数据视图组装、空态摘要与联动交互转发。
 */
import type { InteractionEvent, ModuleMeta } from '@dt/contracts'
import { computed } from 'vue'

import type { ChartBuild } from '../../shared/chart/chartKit'
import ChartShell from '../../shared/chart/ChartShell.vue'
import {
  ariaSummaryOf,
  buildMetricViews,
  DAY_SLOT_KEY,
  emptyStateOf,
  signatureOf,
} from './days'
import { buildCalendarOption, pickedMetricValue } from './option'

// 数值变化时局部更新的图表配置键
const PARTIAL_MERGE = [
  'series',
  'title',
  'calendar',
  'visualMap',
  'grid',
  'xAxis',
  'yAxis',
]

const props = defineProps<{
  config: Record<string, unknown>
  meta?: ModuleMeta
  values: Record<string, unknown>
}>()

const emit = defineEmits<{ interaction: [event: InteractionEvent] }>()

const views = computed(() =>
  buildMetricViews({
    config: props.config,
    rows: props.values[DAY_SLOT_KEY],
    slots: props.meta?.slots,
  }),
)

const signature = computed(() => signatureOf(views.value))

const empty = computed(() => emptyStateOf(props.config, views.value))

const ariaSummary = computed(() => ariaSummaryOf(views.value))

/**
 * 构建当前主题下的图表配置。
 * @param theme 当前图表主题
 */
const build: ChartBuild = (theme) =>
  buildCalendarOption(props.config, views.value, theme)

/**
 * 提取点击日历格对应的联动值。
 * @param params 图元点击参数
 */
function pickValue(params: unknown): string {
  return pickedMetricValue(views.value, params)
}

/**
 * 向上转发日历格点击产生的联动事件。
 * @param event 联动事件
 */
function onPick(event: InteractionEvent): void {
  emit('interaction', event)
}
</script>

<template>
  <ChartShell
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
