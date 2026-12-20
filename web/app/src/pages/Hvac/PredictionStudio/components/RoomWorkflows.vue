<script setup lang="ts">
/** @fileoverview 使用本房间观测数据的工作流及冻结训练结果。 */
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onBeforeUnmount,
  ref,
  watch,
} from 'vue'
import type {
  AcModel,
  ModelingPipelineSummary,
  ModelingRunSummary,
} from '@dt/contracts'
import { DtButton, DtNotice, DtPageState, DtRadioGroup, DtTag } from '@dt/ui'
import { PERMISSION_CODES } from '@dt/contracts'
import { useAuthStore } from '@/stores/auth'
import UseVersionDialog from './UseVersionDialog.vue'
import { listModelingRunHistory } from '@/api/modeling'
import { describeError } from '@/composables/useAsyncList'
import { useBusyPolling } from '@/composables/useBusyPolling'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { formatDateTime } from '@/utils/datetime'
import { runLabel } from '@/pages/Modeling/scripts/instancePresentation'
import { listStudioWorkflows } from '../scripts/studioWorkflows'

const props = defineProps<{
  roomId: string
  initialBinding?: string
  models: readonly AcModel[]
}>()
const auth = useAuthStore()
const emit = defineEmits<{
  applied: [id: string]
  bindingOpened: []
  trainingStarted: [id: string]
}>()
const applying = ref<ModelingRunSummary | null>(null)
const binding = ref(false)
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
/** 关闭绑定或版本采用弹窗并重置待处理记录。 */
function closeBinding(): void {
  applying.value = null
  binding.value = false
}
/** 加载当前房间关联的工作流列表并选中默认项。 */
function load(): void {
  loading.value = true
  error.value = ''
  void page.run((signal) => listStudioWorkflows(props.roomId, signal), {
    ok: (items) => {
      workflows.value = items
      selected.value =
        items.find((item) => item.id === props.initialBinding)?.id ??
        items[0]?.id ??
        ''
      if (props.initialBinding && selected.value === props.initialBinding) {
        void nextTick(() => {
          binding.value = true
          emit('bindingOpened')
        })
      }
    },
    fail: (caught) => {
      error.value = describeError(caught)
    },
    settled: () => {
      loading.value = false
    },
  })
}
/**
 * 判断训练记录是否处于未完成的运行或发布状态。
 * @param run 训练记录摘要
 */
function isBusy(run: ModelingRunSummary): boolean {
  return (
    run.publication_status === 'pending' ||
    ['pending', 'running', 'cancelling'].includes(run.status)
  )
}
/** 加载当前选中工作流的最近训练记录并同步轮询状态。 */
async function loadRuns(): Promise<void> {
  if (!selected.value) return
  readingRuns.value = true
  await history.run(
    (signal) => listModelingRunHistory(selected.value, { limit: 5 }, signal),
    {
      ok: (result) => {
        rows.value = result.items
        runError.value = ''
        poll.sync(result.items.some(isBusy))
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
  binding.value = false
  applying.value = null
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
    class="max-w-[100rem] rounded-lg border border-border-subtle bg-surface-raised p-5"
    aria-label="房间工作流"
  >
    <h3 class="mb-3 font-display text-base font-semibold text-text-title">
      房间工作流<span v-if="workflows.length">（{{ workflows.length }}）</span>
    </h3>
    <DtNotice v-if="error" intent="danger">
      {{ error }}
      <DtButton size="sm" variant="ghost" @click="load"> 重试 </DtButton>
    </DtNotice>
    <DtPageState v-else-if="loading" :loading="true" :empty="false" />
    <div v-else-if="workflow" class="flex flex-col gap-3">
      <DtRadioGroup v-model="selected" aria-label="工作流" :options="options" />
      <div class="flex flex-wrap items-center gap-2">
        <RouterLink
          class="inline-flex h-8 items-center rounded-md border border-border-default px-3 text-sm text-accent-on-surface hover:bg-accent-primary/10"
          :to="'/modeling/pipelines/' + workflow.id"
        >
          打开工作流画布
        </RouterLink>
        <DtButton
          v-if="
            auth.can([
              PERMISSION_CODES.acManage,
              PERMISSION_CODES.modelingView,
              PERMISSION_CODES.modelingRun,
              PERMISSION_CODES.modelingPublish,
            ])
          "
          size="sm"
          variant="soft"
          intent="primary"
          :disabled="readingRuns || rows.some(isBusy)"
          @click="binding = true"
        >
          绑定工作流并训练
        </DtButton>
      </div>
      <div
        class="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle pt-4"
      >
        <h4 class="font-medium">最近训练</h4>
        <RouterLink
          class="inline-flex min-h-8 items-center text-sm text-accent-on-surface hover:underline"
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
      <ul
        v-else
        class="m-0 list-none divide-y divide-border-subtle rounded-md border border-border-subtle p-0"
      >
        <li
          v-for="run in rows"
          :key="run.id"
          class="grid grid-cols-[10rem_5rem_1fr_auto] items-center gap-3 px-3 py-2 text-sm hover:bg-accent-primary/5"
        >
          <time class="tabular-nums" :datetime="run.created_at">
            {{ formatDateTime(run.created_at) }}
          </time>
          <DtTag
            size="sm"
            class="justify-self-start"
            :intent="run.status === 'succeeded' ? 'success' : 'neutral'"
          >
            {{ runLabel(run.status) }}
          </DtTag>
          <span class="text-xs tabular-nums text-text-secondary">
            {{ run.row_count == null ? '' : '输入 ' + run.row_count + ' 行' }}
          </span>
          <div class="flex items-center justify-end gap-2">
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
          </div>
        </li>
      </ul>
      <UseVersionDialog
        v-if="applying || binding"
        :room-id="roomId"
        :run="applying ?? undefined"
        :pipeline-id="workflow.id"
        :models="models"
        :workflow-name="workflow.name"
        @close="closeBinding"
        @created="emit('applied', $event)"
        @training-started="emit('trainingStarted', $event)"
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
