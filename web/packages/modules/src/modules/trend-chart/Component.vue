<script setup lang="ts">
/** @fileoverview 趋势曲线模块渲染组件，将配置与时序数据转换为图表配置并处理系列点击联动。 */
import type { InteractionEvent, ModuleMeta } from '@dt/contracts'
import { DtHelpTip } from '@dt/ui'
import { computed } from 'vue'

import type { ChartBuild } from '../../shared/chart/chartKit'
import ChartShell from '../../shared/chart/ChartShell.vue'
import { buildTrendOption, pickedSeriesValue, stackWarningOf } from './option'
import {
  ariaSummaryOf,
  buildSeriesViews,
  emptyStateOf,
  SERIES_SLOT_KEY,
  signatureOf,
} from './series'

const PARTIAL_MERGE = ['series', 'legend', 'yAxis'] // 值变化时替换的图表配置键

const props = defineProps<{
  config: Record<string, unknown>
  meta?: ModuleMeta
  values: Record<string, unknown>
}>()

const emit = defineEmits<{ interaction: [event: InteractionEvent] }>()

const views = computed(() =>
  buildSeriesViews({
    config: props.config,
    rows: props.values[SERIES_SLOT_KEY],
    slots: props.meta?.slots,
  }),
)

const signature = computed(() => signatureOf(views.value))

const empty = computed(() => emptyStateOf(props.config, views.value))

const stackWarning = computed(() => stackWarningOf(props.config, views.value))

const ariaSummary = computed(() =>
  [ariaSummaryOf(views.value), stackWarning.value]
    .filter((part) => part !== '')
    .join('；'),
)

/**
 * 生成趋势曲线渲染配置。
 * @param theme 当前主题色配置
 * @param resolve 颜色变量解析函数
 */
const build: ChartBuild = (theme, resolve) =>
  buildTrendOption(props.config, views.value, theme, resolve)

/**
 * 获取点击曲线对应的系列联动值。
 * @param params 图元点击回调参数
 */
function pickValue(params: unknown): string {
  return pickedSeriesValue(views.value, params)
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
  >
    <template #notice>
      <span v-if="stackWarning !== ''" class="dt-chart__notice">
        <DtHelpTip :text="stackWarning" label="图表状态说明" side="bottom" />
        <span class="dt-chart__notice-sr" role="status">
          {{ stackWarning }}
        </span>
      </span>
    </template>
  </ChartShell>
</template>

<style scoped lang="scss">
.dt-chart__notice {
  position: absolute;
  z-index: 1;
  top: 6px;
  right: 6px;
}

.dt-chart__notice-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  border: 0;
  margin: -1px;
  clip-path: inset(50%);
  overflow: hidden;
  white-space: nowrap;
}
</style>
