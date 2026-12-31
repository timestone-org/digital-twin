<script setup lang="ts">
/** @fileoverview 按工作流查看训练历史结果、直接发布与清理记录。 */
import type {
  ModelingPipelineSummary,
  ModelingRunSummary,
  ModelingRunStatus,
} from '@dt/contracts'
import {
  DtButton,
  DtIcon,
  DtIconButton,
  DtInput,
  DtPagination,
  DtSelect,
} from '@dt/ui'
import {
  computed,
  defineAsyncComponent,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from 'vue'
import { useRoute } from 'vue-router'
import * as modeling from '@/api/modeling'
import { AppShell } from '@/components/layout'
import { describeError } from '@/composables/useAsyncList'
import { useCursorPages } from '@/composables/useCursorPages'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { useViewMode } from '@/composables/useViewMode'
import RunTable from './components/RunTable.vue'
import RunWorkflowPicker from './components/RunWorkflowPicker.vue'
import { useRunOps } from '../scripts/useRunOps'
import ModelingBatchBar from '../components/ModelingBatchBar.vue'
import { useRunBatch } from './scripts/useRunBatch'

const RunResultsDialog = defineAsyncComponent(
  () => import('./components/RunResultsDialog.vue'),
)

const viewingRun = ref<ModelingRunSummary | null>(null)
const route = useRoute()
const initialId = route.query['pipeline_id']
const pipelineId = ref(typeof initialId === 'string' ? initialId : '')
const selectedPipeline = ref<ModelingPipelineSummary | null>(null)
const isPickingWorkflow = ref(false)
const keyword = ref('')
const appliedKeyword = ref('')
const status = ref<ModelingRunStatus | ''>('')
const limit = ref(20)
const statusOptions: { value: ModelingRunStatus | ''; label: string }[] = [
  { value: '', label: '全部状态' },
  { value: 'pending', label: '排队中' },
  { value: 'running', label: '训练中' },
  { value: 'cancelling', label: '取消中' },
  { value: 'succeeded', label: '已成功' },
  { value: 'failed', label: '已失败' },
  { value: 'cancelled', label: '已取消' },
]
const SIZE_OPTIONS = [20, 50, 100, 200] // 每页条数选项
const ACTIVE_POLL_MS = 5000 // 活跃训练轮询间隔毫秒数
const pipelineRead = useRacedFetch()
const view = useViewMode('modeling-runs')
const runs = useCursorPages<ModelingRunSummary, string>(
  (after, signal) =>
    modeling.listModelingRunHistory(
      pipelineId.value || null,
      {
        limit: limit.value,
        ...(after === null ? {} : { after }),
        ...(appliedKeyword.value === '' ? {} : { q: appliedKeyword.value }),
        ...(status.value === '' ? {} : { status: status.value }),
      },
      signal,
    ),
  describeError,
)
const ops = useRunOps(() => void runs.refresh())
const bulk = useRunBatch(
  () => runs.items.value,
  () =>
    JSON.stringify([
      appliedKeyword.value,
      pipelineId.value,
      status.value,
      limit.value,
      runs.pageNumber.value,
    ]),
  () => runs.refresh(),
  () => runs.loading.value || ops.busyId.value !== '',
)
const canWriteRun = computed(
  () =>
    ops.busyId.value === '' &&
    !bulk.batch.isBusy.value &&
    !bulk.batch.isBlocked.value,
)
const names = computed(
  () =>
    new Map(
      selectedPipeline.value
        ? [[selectedPipeline.value.id, selectedPipeline.value.name]]
        : [],
    ),
)
const workflowLabel = computed(
  () => selectedPipeline.value?.name ?? (pipelineId.value || '全部工作流'),
)
const savedModels = computed(
  () =>
    new Set(
      runs.items.value
        .filter((row) => row.published_version_id)
        .map((row) => row.id),
    ),
)
/** 按当前关键词重新查询训练记录。 */
async function search(): Promise<void> {
  appliedKeyword.value = keyword.value.trim()
  await runs.reload()
}
/**
 * 更新训练状态筛选条件。
 * @param value 训练状态筛选项值
 */
function setStatus(value: string): void {
  const option = statusOptions.find((item) => item.value === value)
  if (option) status.value = option.value
}
/**
 * 应用选中的工作流筛选或清除筛选。
 * @param row 选中的工作流摘要，传空表示清除筛选
 */
function selectWorkflow(row: ModelingPipelineSummary | null): void {
  selectedPipeline.value = row
  pipelineId.value = row?.id ?? ''
  isPickingWorkflow.value = false
}
/** 加载当前筛选的工作流详情。 */
async function loadSelectedPipeline(): Promise<void> {
  const id = pipelineId.value
  pipelineRead.cancel()
  if (selectedPipeline.value?.id === id) return
  selectedPipeline.value = null
  if (id === '') return
  await pipelineRead.run((signal) => modeling.getModelingPipeline(id, signal), {
    ok: (row) => {
      selectedPipeline.value = row
    },
    fail: () => {},
    settled: () => {},
  })
}
/**
 * 发布指定训练记录产出的模型。
 * @param row 待发布的训练记录
 */
async function publishRun(row: ModelingRunSummary): Promise<void> {
  if (!canWriteRun.value) return
  await ops.publish(row.id)
}
/**
 * 取消指定训练记录。
 * @param row 待取消的训练记录
 */
async function cancelRun(row: ModelingRunSummary): Promise<void> {
  if (!canWriteRun.value) return
  await ops.cancel(row)
}
/**
 * 删除指定训练记录。
 * @param row 待删除的训练记录
 */
async function removeRun(row: ModelingRunSummary): Promise<void> {
  if (!canWriteRun.value) return
  await ops.remove(row)
}
const hasActiveRuns = computed(() =>
  runs.items.value.some((row) =>
    ['pending', 'running', 'cancelling'].includes(row.status),
  ),
)
let pollTimer: ReturnType<typeof setInterval> | null = null
/** 停止活跃训练状态的定时刷新。 */
function stopActivePolling(): void {
  if (pollTimer === null) return
  clearInterval(pollTimer)
  pollTimer = null
}
watch(hasActiveRuns, (isActive) => {
  stopActivePolling()
  if (!isActive) return
  pollTimer = setInterval(() => {
    if (
      !runs.isFetching.value &&
      ops.busyId.value === '' &&
      !bulk.batch.isBusy.value
    ) {
      void runs.refresh({ background: true })
    }
  }, ACTIVE_POLL_MS)
})
watch(
  () => route.query['pipeline_id'],
  (value) => {
    viewingRun.value = null
    pipelineId.value = typeof value === 'string' ? value : ''
  },
)
watch(pipelineId, () => {
  void loadSelectedPipeline()
  void runs.reload()
})
watch([status, limit], () => void runs.reload())
onMounted(() => {
  void loadSelectedPipeline()
  void runs.reload()
})
onBeforeUnmount(() => {
  stopActivePolling()
  pipelineRead.cancel()
  runs.cancel()
})
</script>

<template>
  <AppShell
    title="训练记录"
    subtitle="查看每次训练的配置、结果和模型；训练成功后可直接发布"
    :back-to="pipelineId ? '/modeling/pipelines' : undefined"
  >
    <div class="flex h-full min-h-0 flex-col gap-3">
      <ModelingBatchBar
        v-if="bulk.selection.value"
        :selected-count="bulk.batch.selectedCount.value"
        :state="bulk.batch.state.value"
        scope-label="当前页训练记录"
        @clear="bulk.batch.clear"
        @stop="bulk.batch.stop"
      >
        <DtButton
          v-if="bulk.canCancel.value"
          size="sm"
          variant="soft"
          :disabled="
            !bulk.batch.canRun.value ||
            runs.loading.value ||
            ops.busyId.value !== ''
          "
          @click="void bulk.cancel()"
        >
          批量取消训练
        </DtButton>
        <DtButton
          v-if="bulk.canRemove.value"
          size="sm"
          variant="soft"
          intent="danger"
          :disabled="
            !bulk.batch.canRun.value ||
            runs.loading.value ||
            ops.busyId.value !== ''
          "
          @click="void bulk.remove()"
        >
          批量删除记录
        </DtButton>
      </ModelingBatchBar>
      <RunTable
        v-model:view="view"
        :selection="bulk.selection.value"
        :rows="runs.items.value"
        :pipeline-names="names"
        :published-run-ids="savedModels"
        :can-publish="canWriteRun"
        :is-loading="runs.loading.value"
        class="min-h-0 flex-1"
        :error="runs.problem.value"
        @update:selected-ids="bulk.batch.selectedIds.value = $event"
        @retry="void runs.refresh()"
        @detail="viewingRun = $event"
        @publish="void publishRun($event)"
        @cancel="void cancelRun($event)"
        @remove="void removeRun($event)"
      >
        <template #toolbar>
          <form
            class="flex min-w-0 flex-1 flex-wrap items-center gap-2"
            @submit.prevent="void search()"
          >
            <DtInput
              v-model="keyword"
              class="w-80 max-w-full min-w-0 flex-none"
              aria-label="搜索训练记录"
              type="search"
              size="sm"
              placeholder="工作流、创建者或训练 UUID"
              :maxlength="128"
            >
              <template #leading><DtIcon name="search" :size="14" /></template>
            </DtInput>
            <DtButton
              type="submit"
              size="sm"
              variant="outline"
              intent="neutral"
              icon="search"
            >
              查询
            </DtButton>
            <DtButton
              :variant="pipelineId ? 'soft' : 'outline'"
              :intent="pipelineId ? 'primary' : 'neutral'"
              class="max-w-64"
              size="sm"
              aria-label="筛选工作流"
              :title="workflowLabel"
              @click="isPickingWorkflow = true"
            >
              {{ workflowLabel }}
            </DtButton>
            <DtIconButton
              v-if="pipelineId"
              size="sm"
              variant="ghost"
              intent="neutral"
              icon="close"
              label="清除工作流筛选"
              data-test="clear-workflow-filter"
              @click="selectWorkflow(null)"
            />
            <DtSelect
              :model-value="status"
              aria-label="训练状态"
              :options="statusOptions"
              size="sm"
              @update:model-value="setStatus"
            />
            <DtIconButton
              size="sm"
              variant="outline"
              intent="neutral"
              icon="refresh-cw"
              label="刷新训练状态"
              :loading="runs.loading.value"
              @click="void runs.refresh()"
            />
          </form>
        </template>
        <template #pagination>
          <DtPagination
            class="dt-data-view__pager shrink-0"
            :page="runs.pageNumber.value"
            :size="limit"
            :size-options="SIZE_OPTIONS"
            :cursor="{
              count: runs.items.value.length,
              hasNext: runs.hasNext.value,
            }"
            :disabled="runs.loading.value || bulk.batch.isBusy.value"
            aria-label="训练记录分页"
            @update:page="runs.goToPage"
            @update:size="limit = $event"
          />
        </template>
      </RunTable>
    </div>
    <RunResultsDialog
      v-if="viewingRun"
      :run="viewingRun"
      :pipeline-name="
        viewingRun.pipeline_name ?? names.get(viewingRun.pipeline_id) ?? ''
      "
      @close="viewingRun = null"
    />
    <RunWorkflowPicker
      v-if="isPickingWorkflow"
      :selected-id="pipelineId"
      @select="selectWorkflow"
      @close="isPickingWorkflow = false"
    />
  </AppShell>
</template>
