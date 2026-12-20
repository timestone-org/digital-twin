<script setup lang="ts">
/**
 * @fileoverview 对比柱图渲染组件，负责绑定数据视图组装、空态摘要与联动交互转发。
 */
import type { InteractionEvent, ModuleMeta } from '@dt/contracts'
import { computed } from 'vue'

import type { ChartBuild } from '../../shared/chart/chartKit'
import ChartShell from '../../shared/chart/ChartShell.vue'
import {
  ariaSummaryOf,
  BAR_SLOT_KEY,
  buildBarViews,
  emptyStateOf,
  signatureOf,
} from './bars'
import { buildBarOption, pickedBarValue } from './option'

// 数值变化时局部更新的图表配置键
const PARTIAL_MERGE = ['series', 'legend', 'xAxis', 'yAxis']

const props = defineProps<{
  config: Record<string, unknown>
  meta?: ModuleMeta
  values: Record<string, unknown>
}>()

const emit = defineEmits<{ interaction: [event: InteractionEvent] }>()

const view = computed(() =>
  buildBarViews({
    config: props.config,
    rows: props.values[BAR_SLOT_KEY],
    slots: props.meta?.slots,
  }),
)

const signature = computed(() => signatureOf(view.value))

const empty = computed(() => emptyStateOf(props.config, view.value))

const ariaSummary = computed(() => ariaSummaryOf(props.config, view.value))

/**
 * 构建当前主题下的图表配置。
 * @param theme 当前图表主题
 * @param resolve 主题颜色解析函数
 */
const build: ChartBuild = (theme, resolve) =>
  buildBarOption(props.config, view.value, theme, resolve)

/**
 * 提取点击柱体对应的联动值。
 * @param params 图元点击参数
 */
function pickValue(params: unknown): string {
  return pickedBarValue(view.value, params)
}

/**
 * 向上转发柱体点击产生的联动事件。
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
