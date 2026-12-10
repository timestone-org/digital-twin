<script setup lang="ts">
/**
 * @fileoverview 推荐结果里一个组合的成绩卡：p50、区间、瞬时达标概率与标注。
 */
import type { ModelRecommendEntry } from '@dt/contracts'
import { DtTag } from '@dt/ui'

import {
  RELIABILITY_VIEW,
  formatMinutes,
  formatRate,
} from '@/features/hvac/modelView'

const props = defineProps<{
  entry: ModelRecommendEntry
  hotCount?: number | undefined
  hotCoverage?: number | undefined
  hotMae?: number | undefined
}>()
</script>

<template>
  <div
    class="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 rounded-md border p-3"
    :class="
      props.entry.is_recommended
        ? 'border-accent-primary/60'
        : 'border-border-subtle'
    "
  >
    <p class="flex min-w-0 flex-wrap items-center gap-2">
      <span class="break-all font-mono text-sm text-text-primary">
        {{ props.entry.set_key }}
      </span>
      <DtTag v-if="props.entry.is_recommended" size="sm" intent="success">
        推荐开机
      </DtTag>
      <DtTag
        v-if="entry.is_in_serving_sets === false"
        size="sm"
        intent="warning"
        >额外试算</DtTag
      >
    </p>
    <p class="row-span-2 flex flex-col items-end gap-1">
      <span
        class="flex items-baseline gap-2 text-xl font-semibold tabular-nums text-text-primary"
      >
        <span class="text-xs font-normal text-text-secondary">预计达标</span>
        {{ formatMinutes(props.entry.p50) }}
      </span>
      <span
        v-if="entry.p10 != null && entry.p90 != null"
        class="text-xs text-text-secondary"
      >
        P10–P90 {{ entry.p10.toFixed(1) }} – {{ entry.p90.toFixed(1) }} 分钟
      </span>
    </p>
    <p class="flex flex-wrap items-center gap-2">
      <span
        v-if="entry.instant_probability != null"
        class="text-xs text-text-secondary"
      >
        开机即达标 {{ formatRate(props.entry.instant_probability) }}
      </span>
      <DtTag
        v-if="props.entry.reliability"
        size="sm"
        :intent="RELIABILITY_VIEW[props.entry.reliability].intent"
      >
        {{
          { reliable: '区间较窄', indicative: '区间适中', weak: '区间较宽' }[
            props.entry.reliability
          ]
        }}
      </DtTag>
      <DtTag v-if="props.entry.workflow_model_version_id" size="sm">
        工作流估计用时
      </DtTag>
      <DtTag v-else-if="props.entry.is_dedicated" size="sm" intent="success">
        组合专属模型
      </DtTag>
      <DtTag v-else size="sm" intent="info"> 房间共用模型 </DtTag>
    </p>
    <p
      v-if="!entry.workflow_model_version_id"
      class="m-0 text-xs text-text-secondary"
    >
      {{
        hotCount && hotMae !== undefined
          ? `开机模型折外验证 · 等待达标 ${hotCount} 次 · 平均误差 ${formatMinutes(hotMae)} · 区间覆盖 ${formatRate(hotCoverage)}`
          : '暂无该组合的历史等待误差'
      }}
    </p>
  </div>
</template>
