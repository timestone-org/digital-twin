<script setup lang="ts">
/** @fileoverview 读取训练运行及其冻结版本的评估，旧绑定按版本回溯运行。 */
import { defineAsyncComponent, onBeforeUnmount, ref, watch } from 'vue'
import type { AcModel } from '@dt/contracts'
import { DtButton, DtCard, DtNotice } from '@dt/ui'
import {
  readWorkflowEvaluations,
  type WorkflowEvaluation,
} from '@/features/hvac/workflowEvaluation'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { runLabel } from '@/pages/Modeling/scripts/instancePresentation'

const RunResultsDialog = defineAsyncComponent(
  () => import('@/pages/Modeling/Runs/components/RunResultsDialog.vue'),
)
const emit = defineEmits<{ evaluated: [hasWorkflow: boolean] }>()
const props = defineProps<{ model: AcModel }>()
const fetcher = useRacedFetch()
const entries = ref<WorkflowEvaluation[]>([])
const opened = ref<WorkflowEvaluation | null>(null)
const error = ref('')
const loading = ref(false)
const metricNames = ['mae', 'rmse', 'r2'] as const
const labels = { mae: 'MAE（分钟）', rmse: 'RMSE（分钟）', r2: 'R²' }
const format = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 })

function reload(): void {
  opened.value = null
  entries.value = []
  error.value = ''
  loading.value = true
  void fetcher.run((signal) => readWorkflowEvaluations(props.model, signal), {
    ok: (value) => {
      entries.value = value
      emit('evaluated', value.length > 0)
    },
    fail: (cause) => {
      error.value = describeError(cause)
    },
    settled: () => {
      loading.value = false
    },
  })
}

watch(
  () => [props.model.id, props.model.workflow_run_id, props.model.status],
  reload,
  { immediate: true },
)
onBeforeUnmount(fetcher.cancel)
</script>
<template>
  <DtCard v-if="entries.length || model.training_pipeline_id || error">
    <h2 class="text-sm font-semibold">工作流训练结果</h2>
    <p v-if="model.description" class="my-1 text-xs text-text-secondary">
      {{ model.description }}
    </p>
    <DtNotice v-if="error" intent="warning"
      >{{ error }} <DtButton size="sm" @click="reload">重试</DtButton></DtNotice
    >
    <p v-else-if="!entries.length" class="text-sm">
      {{ loading ? '正在读取训练记录…' : model.error || '等待工作流开始训练' }}
    </p>
    <div
      v-for="entry in entries"
      :key="entry.run.id + entry.scope"
      class="my-2 space-y-2"
    >
      <p>
        {{ entry.scope }} · {{ entry.version?.name ?? model.name }}
        <span v-if="entry.version">v{{ entry.version.version }}</span> ·
        {{ runLabel(entry.run.status) }}
      </p>
      <p v-if="entry.run.error_text || entry.run.publication_error">
        {{ entry.run.error_text || entry.run.publication_error }}
      </p>
      <dl v-if="entry.version" class="flex flex-wrap gap-4">
        <div v-for="key in metricNames" :key="key">
          <dt class="text-xs text-text-secondary">{{ labels[key] }}</dt>
          <dd class="m-0 font-mono">
            {{
              entry.version.metrics[key] == null
                ? '—'
                : format.format(entry.version.metrics[key])
            }}
          </dd>
        </div>
      </dl>
      <p class="text-xs text-text-secondary">
        指标来自这次工作流训练的评估节点。
      </p>
      <DtButton size="sm" @click="opened = entry">查看本次训练结果</DtButton>
    </div>
    <RunResultsDialog
      v-if="opened"
      :run="opened.run"
      :pipeline-name="opened.version?.name ?? model.name"
      @close="opened = null"
    />
  </DtCard>
</template>
