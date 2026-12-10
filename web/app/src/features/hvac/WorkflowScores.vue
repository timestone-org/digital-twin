<script setup lang="ts">
/** @fileoverview 当前绑定版本的全部测试样本指标，训练数取加权前的切分结果。 */
import { computed, defineAsyncComponent, ref } from 'vue'
import { DtButton } from '@dt/ui'
import { formatMinuteStamp } from '@/utils/datetime'
import { formatMse } from './modelView'
import type { WorkflowEvaluation } from './workflowEvaluation'

const RunResultsDialog = defineAsyncComponent(
  () => import('@/pages/Modeling/Runs/components/RunResultsDialog.vue'),
)
const props = defineProps<{
  result: WorkflowEvaluation
  startup: boolean
  detail: boolean
}>()
const opened = ref(false)
const metrics = computed(() => props.result.version.metrics)
const mse = computed(() => {
  const { mse, rmse } = metrics.value
  return formatMse(mse ?? (rmse == null ? null : rmse ** 2))
})
function decimal(value: number | null | undefined) {
  return value != null && Number.isFinite(value) ? value.toFixed(3) : '—'
}
function events(value: number | null) {
  return value === null ? '—' : value + ' 次'
}
</script>
<template>
  <div class="grid gap-5 tabular-nums">
    <dl class="summary m-0 grid gap-5">
      <div>
        <dt class="text-sm text-text-secondary">预测与实际平均相差</dt>
        <dd class="m-0 mt-2 text-3xl font-semibold text-accent-on-surface">
          {{ decimal(metrics.mae)
          }}<span v-if="metrics.mae != null" class="ml-1 text-base"> 分钟</span>
        </dd>
      </div>
      <div>
        <dt class="text-sm text-text-secondary">训练样本</dt>
        <dd class="m-0 mt-2 text-2xl font-semibold">
          {{ events(result.training) }}
        </dd>
      </div>
      <div>
        <dt class="text-sm text-text-secondary">测试样本</dt>
        <dd class="m-0 mt-2 text-2xl font-semibold">
          {{ events(result.testing) }}
        </dd>
      </div>
    </dl>
    <p class="m-0 text-sm text-text-secondary">
      误差按全部测试样本计算<span v-if="startup && result.immediate !== null"
        >，其中 {{ result.immediate }} 次开机即达标</span
      >。
    </p>
    <details open class="border-t border-border-subtle pt-3">
      <summary class="cursor-pointer text-sm font-medium">评估明细</summary>
      <dl class="m-0 mt-4 grid gap-4 sm:grid-cols-2">
        <div>
          <dt class="text-sm text-text-secondary">决定系数 R²</dt>
          <dd class="m-0 mt-1 text-xl font-semibold">
            {{ decimal(metrics.r2) }}
          </dd>
          <dd class="m-0 mt-1 text-xs text-text-secondary">
            越接近 1，预测越能反映实际用时的变化。
          </dd>
        </div>
        <div>
          <dt class="text-sm text-text-secondary">均方误差 MSE</dt>
          <dd class="m-0 mt-1 text-xl font-semibold">{{ mse }}</dd>
          <dd class="m-0 mt-1 text-xs text-text-secondary">
            偏差较大的预测对这项指标影响更大，越小越好。
          </dd>
        </div>
      </dl>
    </details>
    <footer
      class="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-3 text-xs text-text-secondary"
    >
      <span
        >工作流 v{{ result.version.version }} ·
        {{
          formatMinuteStamp(result.run.finished_at ?? result.version.created_at)
        }}
        训练完成</span
      >
      <DtButton v-if="detail" size="sm" @click="opened = true"
        >查看本次训练结果</DtButton
      >
      <RouterLink
        v-else
        class="text-accent-on-surface underline"
        :to="{
          path: '/modeling/pipelines/' + result.version.pipeline_id,
          query: { run_id: result.version.run_id },
        }"
      >
        查看本次训练记录
      </RouterLink>
    </footer>
    <RunResultsDialog
      v-if="opened"
      :run="result.run"
      :pipeline-name="result.version.name"
      @close="opened = false"
    />
  </div>
</template>
<style scoped>
.summary {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 11rem), 1fr));
}
</style>
