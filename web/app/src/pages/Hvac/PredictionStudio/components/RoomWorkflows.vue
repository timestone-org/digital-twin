<script setup lang="ts">
/** @fileoverview 使用本房间观测数据的工作流及冻结训练结果。 */
import {
  computed,
  defineAsyncComponent,
  onBeforeUnmount,
  ref,
  watch,
} from 'vue'
import type { ModelingPipelineSummary, ModelingRunSummary } from '@dt/contracts'
import { DtButton, DtNotice, DtPageState, DtSelect, DtTag } from '@dt/ui'
import { PERMISSION_CODES } from '@dt/contracts'
import { useAuthStore } from '@/stores/auth'
import UseVersionDialog from './UseVersionDialog.vue'
import { listModelingRunHistory, startModelingRun } from '@/api/modeling'
import { describeError } from '@/composables/useAsyncList'
import { useBusyPolling } from '@/composables/useBusyPolling'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { formatDateTime } from '@/utils/datetime'
import { runLabel } from '@/pages/Modeling/scripts/instancePresentation'
import { listStudioWorkflows } from '../scripts/studioWorkflows'

const props = defineProps<{ roomId: string }>()
const auth = useAuthStore()
const emit = defineEmits<{ applied: [id: string] }>()
const applying = ref<ModelingRunSummary | null>(null)
const training = ref(false)
const trainError = ref('')
const Dialog = defineAsyncComponent(
  () => import('@/pages/Modeling/Runs/components/RunResultsDialog.vue'),
)
const workflows = ref<ModelingPipelineSummary[]>([])
const selected = ref('')
const rows = ref<ModelingRunSummary[]>([])
const viewing = ref<ModelingRunSummary | null>(null)
const loading = ref(true)
const readingRuns = ref(false)
const error = ref('')
const runError = ref('')
const page = useRacedFetch()
const history = useRacedFetch()
const workflow = computed(() =>
  workflows.value.find((item) => item.id === selected.value),
)
const options = computed(() =>
  workflows.value.map((item) => ({ value: item.id, label: item.name })),
)
const poll = useBusyPolling(loadRuns, 5000)
async function train(): Promise<void> {
  if (training.value || !selected.value) return
  const id = selected.value
  training.value = true
  trainError.value = ''
  try {
    await startModelingRun(id)
    if (selected.value === id && !poll.isDisposed()) await loadRuns()
  } catch (caught) {
    if (selected.value === id) trainError.value = describeError(caught)
  } finally {
    training.value = false
  }
}
function load(): void {
  loading.value = true
  error.value = ''
  void page.run((signal) => listStudioWorkflows(props.roomId, signal), {
    ok: (items) => {
      workflows.value = items
      selected.value = items[0]?.id ?? ''
    },
    fail: (caught) => {
      error.value = describeError(caught)
    },
    settled: () => {
      loading.value = false
    },
  })
}
async function loadRuns(): Promise<void> {
  if (!selected.value) return
  readingRuns.value = true
  await history.run(
    (signal) => listModelingRunHistory(selected.value, { limit: 5 }, signal),
    {
      ok: (result) => {
        rows.value = result.items
        runError.value = ''
        poll.sync(
          result.items.some((item) =>
            ['pending', 'running', 'cancelling'].includes(item.status),
          ),
        )
      },
      fail: (caught) => {
        runError.value = describeError(caught)
        poll.stop()
      },
      settled: () => {
        readingRuns.value = false
      },
    },
  )
}
watch(selected, () => {
  applying.value = null
  trainError.value = ''
  rows.value = []
  runError.value = ''
  viewing.value = null
  poll.stop()
  history.cancel()
  void loadRuns()
})
load()
onBeforeUnmount(() => {
  page.cancel()
  history.cancel()
})
</script>
<template>
  <section
    class="max-w-6xl rounded-lg border border-border-subtle bg-surface-raised p-4"
    aria-label="房间工作流"
  >
    <h3 class="mb-3 font-display text-base font-semibold text-text-title">
      房间工作流
    </h3>
    <DtNotice v-if="error" intent="danger">
      {{ error }}
      <DtButton size="sm" variant="ghost" @click="load"> 重试 </DtButton>
    </DtNotice>
    <DtPageState v-else-if="loading" :loading="true" :empty="false" />
    <div v-else-if="workflow" class="flex flex-col gap-3">
      <div class="flex flex-wrap items-end justify-between gap-3">
        <DtSelect
          v-model="selected"
          label="工作流"
          class="min-w-56 flex-1"
          :options="options"
        />
        <RouterLink
          class="text-sm text-accent-on-surface underline"
          :to="'/modeling/pipelines/' + workflow.id"
        >
          打开工作流画布
        </RouterLink>
        <DtButton
          v-if="auth.can([PERMISSION_CODES.modelingRun])"
          size="sm"
          variant="outline"
          :loading="training"
          :disabled="
            readingRuns ||
            rows.some((item) =>
              ['pending', 'running', 'cancelling'].includes(item.status),
            )
          "
          @click="train"
        >
          开始训练
        </DtButton>
      </div>
      <DtNotice v-if="trainError" intent="warning">
        {{ trainError }} 请在训练记录核对提交结果。
      </DtNotice>
      <div class="flex flex-wrap items-baseline justify-between gap-2">
        <h4 class="font-medium">最近训练</h4>
        <RouterLink
          class="text-sm text-accent-on-surface"
          :to="{ path: '/modeling/runs', query: { pipeline_id: workflow.id } }"
        >
          全部训练记录
        </RouterLink>
      </div>
      <DtNotice v-if="runError" intent="warning">
        {{ runError }}
        <DtButton size="sm" variant="ghost" @click="loadRuns"> 重试 </DtButton>
      </DtNotice>
      <p v-else-if="!rows.length" class="text-sm text-text-secondary">
        {{
          readingRuns
            ? '正在读取训练记录…'
            : '尚无训练记录，可在画布中配置并开始训练。'
        }}
      </p>
      <ul v-else class="divide-y divide-border-subtle">
        <li
          v-for="run in rows"
          :key="run.id"
          class="flex flex-wrap items-center gap-3 py-2 text-sm"
        >
          <time class="tabular-nums" :datetime="run.created_at">
            {{ formatDateTime(run.created_at) }}
          </time>
          <DtTag size="sm">
            {{ runLabel(run.status) }}
          </DtTag>
          <span v-if="run.row_count != null" class="text-text-secondary">
            {{ run.row_count }} 行
          </span>
          <DtButton variant="ghost" size="sm" @click="viewing = run">
            查看结果
          </DtButton>
          <DtButton
            v-if="
              run.status === 'succeeded' &&
              run.published_version_id &&
              auth.can([
                PERMISSION_CODES.acManage,
                PERMISSION_CODES.modelingPublish,
              ])
            "
            size="sm"
            variant="outline"
            @click="applying = run"
          >
            用于房间预测
          </DtButton>
        </li>
      </ul>
      <UseVersionDialog
        v-if="applying"
        :room-id="roomId"
        :run="applying"
        :workflow-name="workflow.name"
        @close="applying = null"
        @created="emit('applied', $event)"
      />
      <Dialog
        v-if="viewing"
        :run="viewing"
        :pipeline-name="workflow.name"
        @close="viewing = null"
      />
    </div>
    <p v-else class="text-sm text-text-secondary">
      该房间暂无预测工作流。选择「创建工作流」，从默认的开机或关机模板开始。
    </p>
  </section>
</template>
