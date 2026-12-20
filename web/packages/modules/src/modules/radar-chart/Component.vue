<script setup lang="ts">
/** @fileoverview 多维雷达模块渲染组件，将配置与实时数据转换为图表配置并处理系列点击联动。 */
import type { InteractionEvent, ModuleMeta } from '@dt/contracts'
import { computed } from 'vue'

import type { ChartBuild } from '../../shared/chart/chartKit'
import ChartShell from '../../shared/chart/ChartShell.vue'
import {
  ariaSummaryOf,
  AXIS_SLOT_KEY,
  buildAxisViews,
  emptyStateOf,
  signatureOf,
} from './axes'
import { buildRadarOption, pickedGroupValue } from './option'

const PARTIAL_MERGE = ['series', 'legend', 'radar'] // 值变化时替换的图表配置键

const props = defineProps<{
  config: Record<string, unknown>
  meta?: ModuleMeta
  values: Record<string, unknown>
}>()

const emit = defineEmits<{ interaction: [event: InteractionEvent] }>()

const views = computed(() =>
  buildAxisViews({
    config: props.config,
    rows: props.values[AXIS_SLOT_KEY],
    slots: props.meta?.slots,
  }),
)

const signature = computed(() => signatureOf(views.value))

const empty = computed(() => emptyStateOf(props.config, views.value))

const ariaSummary = computed(() => ariaSummaryOf(props.config, views.value))

/**
 * 生成雷达图渲染配置。
 * @param theme 当前主题色配置
 * @param resolve 颜色变量解析函数
 */
const build: ChartBuild = (theme, resolve) =>
  buildRadarOption(props.config, views.value, theme, resolve)

/**
 * 获取点击系列对应的联动值。
 * @param params 图元点击回调参数
 */
function pickValue(params: unknown): string {
  return pickedGroupValue(props.config, views.value, params)
}

/**
 * 转发图元点击产生的联动事件。
 * @param event 联动事件对象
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
