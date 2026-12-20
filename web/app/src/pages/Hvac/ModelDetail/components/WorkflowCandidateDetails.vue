<script setup lang="ts">
/** @fileoverview 候选版本的发布评估及对应工作流入口。 */

import { computed } from 'vue'
import type { AcWorkflowCandidate } from '@dt/contracts'

const props = defineProps<{ candidate: AcWorkflowCandidate }>()
const formatter = new Intl.NumberFormat('zh-CN', {
  maximumSignificantDigits: 4,
})
const errors = computed(() =>
  [
    { label: '平均绝对误差（MAE）', value: props.candidate.evaluation_mae },
    { label: '均方根误差（RMSE）', value: props.candidate.evaluation_rmse },
  ].flatMap(({ label, value }) =>
    value == null ? [] : [{ label, value: formatter.format(value) }],
  ),
)
</script>
<template>
  <section
    class="flex flex-col gap-2 rounded border border-border-subtle p-3 text-sm"
    aria-label="候选版本评估"
  >
    <header class="flex flex-wrap items-center justify-between gap-2">
      <strong>{{ candidate.name }} · v{{ candidate.version }}</strong>
      <RouterLink
        v-if="candidate.pipeline_id"
        class="text-accent-on-surface"
        :to="`/modeling/pipelines/${candidate.pipeline_id}`"
        >打开工作流</RouterLink
      >
    </header>
    <dl v-if="errors.length" class="m-0 flex flex-wrap gap-x-6 gap-y-1">
      <div v-for="metric in errors" :key="metric.label" class="flex gap-2">
        <dt>{{ metric.label }}</dt>
        <dd class="m-0 font-mono">{{ metric.value }}</dd>
      </div>
    </dl>
    <p v-if="errors.length" class="m-0 text-xs text-text-secondary">
      误差取自此版本的工作流评估，单位随评估目标。比较新旧模型时，请使用同一批留出事件。
    </p>
    <p v-else class="m-0 text-xs text-text-secondary">
      此版本没有记录回归误差。可在工作流中连接回归评估节点后重新训练。
    </p>
  </section>
</template>
