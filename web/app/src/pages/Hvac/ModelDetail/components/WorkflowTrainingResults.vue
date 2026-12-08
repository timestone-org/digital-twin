<script setup lang="ts">
/** @fileoverview 读取训练运行及其冻结版本的评估，旧绑定按版本回溯运行。 */
import { defineAsyncComponent, onBeforeUnmount, ref, watch } from 'vue'
import type { AcModel, ModelingRun, ModelingVersion } from '@dt/contracts'
import { DtButton, DtCard, DtNotice } from '@dt/ui'
import { listAcWorkflowBindings } from '@/api/hvac'
import { getModelingRun, getModelingVersion } from '@/api/modeling'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { runLabel } from '@/pages/Modeling/scripts/instancePresentation'

const RunResultsDialog = defineAsyncComponent(
  () => import('@/pages/Modeling/Runs/components/RunResultsDialog.vue'),
)
const props = defineProps<{ model: AcModel }>()
const fetcher = useRacedFetch()
interface Entry {
  run: ModelingRun
  version: ModelingVersion | null
  scope: string
}
const entries = ref<Entry[]>([])
const opened = ref<Entry | null>(null)
const error = ref('')
const loading = ref(false)
const metricNames = ['mae', 'rmse', 'r2'] as const
const labels = { mae: 'MAE（分钟）', rmse: 'RMSE（分钟）', r2: 'R²' }
const format = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 })

async function read(signal: AbortSignal): Promise<Entry[]> {
  if (props.model.training_pipeline_id) {
    if (!props.model.workflow_run_id) return []
    const run = await getModelingRun(props.model.workflow_run_id, signal)
    const version = run.published_version_id
      ? await getModelingVersion(run.published_version_id, signal)
      : null
    return [{ run, version, scope: '本次工作流训练' }]
  }
  const bindings = await listAcWorkflowBindings(props.model.id, signal)
  return Promise.all(
    bindings
      .filter((b) => b.kind === 'hvac_startup')
      .map(async (b) => {
        const version = await getModelingVersion(b.model_version_id, signal)
        return {
          version,
          run: await getModelingRun(version.run_id, signal),
          scope: b.running_set?.join(' + ') ?? b.serial ?? '整个房间',
        }
      }),
  )
}

function reload(): void {
  opened.value = null
  entries.value = []
  error.value = ''
  loading.value = true
  void fetcher.run(read, {
    ok: (value) => {
      entries.value = value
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
