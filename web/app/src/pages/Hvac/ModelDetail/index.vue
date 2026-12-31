<script setup lang="ts">
/** @fileoverview 模型详情页：展示评估指标、折外预测、点位绑定、关机失标、自动重训、工作流绑定及实时测试入口。 */

import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { AcModel, ModelPrediction } from '@dt/contracts'
import { DtNotice, DtSegmented, DtTag, useConfirm, useToast } from '@dt/ui'

import { BizError } from '@/api/client'
import * as hvac from '@/api/hvac'
import { AppShell, PageWarning } from '@/components/layout'
import { describeError, useAsyncList } from '@/composables/useAsyncList'
import { useBusyPolling } from '@/composables/useBusyPolling'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { useUnsavedGuard } from '@/composables/useUnsavedGuard'
import { useWorkspaceGuard } from '@/features/workspace/useWorkspaceGuard'
import DetailActions from './components/DetailActions.vue'
import MetricsPanel from './components/MetricsPanel.vue'
import PublicationPanel from './components/PublicationPanel.vue'
import ShutdownLossPanel from './components/ShutdownLossPanel.vue'
import TrainingSchedulePanel from './components/TrainingSchedulePanel.vue'
import WorkflowBindingPanel from './components/WorkflowBindingPanel.vue'
import LiveTestDialog from './components/LiveTestDialog.vue'
import { useOutOfFold } from './scripts/useOutOfFold'
import { usePublication } from './scripts/usePublication'
import {
  MODEL_STATUS_VIEW,
  isModelBusy,
  hasStartup,
  hasShutdown,
  predictionModeLabel,
} from '@/features/hvac/modelView'

const POLL_INTERVAL_MS = 5000 // 训练中刷新间隔
const PREDICTION_PAGE_SIZE = 20 // 逐条对比单页条数

const TAB_METRICS = 'metrics' // 评估页签标识
const TAB_PUBLICATION = 'publication' // 点位绑定页签标识
const TAB_SCHEDULE = 'schedule' // 自动重训页签标识
const TAB_WORKFLOW = 'workflow' // 工作流绑定页签标识
// 模型详情页签配置
const TABS = [
  { value: TAB_METRICS, label: '评估' },
  { value: TAB_PUBLICATION, label: '点位绑定' },
  { value: 'shutdown-loss', label: '关机失标' },
  { value: TAB_SCHEDULE, label: '自动重训' },
  { value: TAB_WORKFLOW, label: '工作流绑定' },
] as const

const route = useRoute()
const router = useRouter()
const toast = useToast()
const confirm = useConfirm()
const fetcher = useRacedFetch()
const polling = useBusyPolling(load, POLL_INTERVAL_MS)

const modelId = computed(() => String(route.params['modelId'] ?? ''))
const model = ref<AcModel | null>(null)
const error = ref<string | null>(null)
const isLiveTestOpen = ref(false)
const isRetraining = ref(false)
const isDeleting = ref(false)
const isActionBusy = computed(() => isRetraining.value || isDeleting.value)
const isScheduleDirty = ref(false)
const isWorkflowDirty = ref(false)
const tab = ref<string>(TAB_METRICS)
const startup = computed(
  () => model.value !== null && hasStartup(model.value.prediction_mode),
)
const shutdown = computed(
  () => model.value !== null && hasShutdown(model.value.prediction_mode),
)
const tabs = computed(() =>
  TABS.filter(({ value }) => {
    if (value === TAB_SCHEDULE)
      return Boolean(model.value?.training_pipeline_id)
    if (value === TAB_METRICS) return startup.value
    if (value === 'shutdown-loss') return shutdown.value
    return true
  }),
)

const setFilter = ref('')

const outOfFold = useOutOfFold(
  () => (startup.value ? modelId.value : ''),
  () => setFilter.value,
)

const publication = usePublication(
  () => modelId.value,
  () => model.value,
)

const hasUnsavedChanges = computed(
  () =>
    publication.isDirty.value || isScheduleDirty.value || isWorkflowDirty.value,
)

/** 在存在未保存配置修改时提示用户确认是否离开当前模型页。 */
async function confirmLeave(): Promise<boolean> {
  if (!hasUnsavedChanges.value) return true
  return await confirm.ask({
    title: '尚有未保存的配置修改',
    message: '离开后将丢失当前未保存的配置草稿，是否继续离开？',
    confirmText: '放弃修改并离开',
    danger: true,
  })
}

useUnsavedGuard(() => hasUnsavedChanges.value)
useWorkspaceGuard(
  confirmLeave,
  (to, from) => to.params['modelId'] !== from.params['modelId'],
)

watch(tab, (value) => {
  if (value === TAB_PUBLICATION) void publication.load()
})

const predictions = useAsyncList<ModelPrediction>(
  (query) =>
    hvac.listModelPredictions(modelId.value, {
      page: query.page,
      size: query.size,
      ...(setFilter.value === ''
        ? {}
        : { running_set: setFilter.value.split('+').join(',') }),
    }),
  PREDICTION_PAGE_SIZE,
)

watch(setFilter, () => {
  if (startup.value) void predictions.reloadFromFirstPage()
})

const statusView = computed(() =>
  model.value ? MODEL_STATUS_VIEW[model.value.status] : null,
)
const staleNotice = computed(() => {
  if (model.value?.is_batch_stale === true) return '数据已更新，可重训取最新'
  if (model.value?.is_feature_stale === true) {
    return '特征口径已更新，建议重训'
  }
  return null
})
const backTo = computed(
  () =>
    `/hvac/prediction-studio?view=service&room=${model.value?.room.id ?? ''}`,
)

watch(
  modelId,
  () => {
    model.value = null
    error.value = null
    tab.value = TAB_METRICS
    isLiveTestOpen.value = false
    setFilter.value = ''
    isScheduleDirty.value = false
    isWorkflowDirty.value = false
    publication.reset()
    polling.stop()
    void load()
  },
  { immediate: true },
)

onBeforeUnmount(() => fetcher.cancel())

/**
 * 根据查询参数与模型能力确定初始激活页签。
 * @param found 当前加载的模型信息
 */
function selectInitialTab(found: AcModel): void {
  const requested = route.query?.['tab']
  tab.value =
    tabs.value.find((item) => item.value === requested)?.value ??
    (startup.value ? TAB_METRICS : 'shutdown-loss')
  if (requested === 'recommend' && startup.value && found.trained_at)
    isLiveTestOpen.value = true
}

/** 加载模型详情并按需同步预测评估结果。 */
async function load(): Promise<void> {
  if (polling.isDisposed()) return
  await fetcher.run(() => hvac.getAcModel(modelId.value), {
    ok: (found) => {
      const firstLoad = model.value === null
      const wasBusy = model.value ? isModelBusy(model.value) : false
      model.value = found
      error.value = null
      polling.sync(isModelBusy(found))
      if (firstLoad) selectInitialTab(found)
      if (
        startup.value &&
        !found.training_pipeline_id &&
        !found.workflow_run_id &&
        (firstLoad || (wasBusy && !isModelBusy(found)))
      ) {
        void predictions.reloadFromFirstPage()
        outOfFold.reload()
      }
    },
    fail: (caught) => {
      error.value = describeError(caught)
      if (caught instanceof BizError && caught.status === 404) polling.stop()
    },
    settled: () => undefined,
  })
}

/** 触发当前模型重新训练。 */
async function retrain(): Promise<void> {
  if (isActionBusy.value) return
  const targetId = modelId.value
  isRetraining.value = true
  try {
    await hvac.retrainAcModel(targetId)
    toast.success('重训已排队')
    if (modelId.value === targetId) await load()
  } catch (caught) {
    toast.error(describeError(caught))
  } finally {
    isRetraining.value = false
  }
}

/** 关闭实时测试弹窗并跳转或触发重训。 */
function retrainFromDialog(): void {
  isLiveTestOpen.value = false
  if (!model.value?.training_pipeline_id) {
    void router.push({
      path: '/hvac/prediction-studio',
      query: { room: model.value?.room.id, view: 'workflows' },
    })
  } else void retrain()
}

/** 确认后删除当前模型并返回工作台。 */
async function remove(): Promise<void> {
  const found = model.value
  if (found === null || isActionBusy.value) return
  const targetId = found.id
  isDeleting.value = true
  try {
    const accepted = await confirm.ask({
      title: '删除模型',
      message: `删除「${found.name}」将同时删除评估结果与逐条对比记录，且无法恢复。`,
      confirmText: '删除',
      danger: true,
    })
    if (!accepted || modelId.value !== targetId) return
    await hvac.deleteAcModel(targetId)
    toast.success('已删除')
    if (modelId.value === targetId) {
      publication.reset()
      isScheduleDirty.value = false
      isWorkflowDirty.value = false
      void router.push(backTo.value)
    }
  } catch (caught) {
    toast.error(describeError(caught))
  } finally {
    isDeleting.value = false
  }
}
</script>

<template>
  <AppShell
    :title="model?.name ?? '模型详情'"
    :subtitle="
      model ? `${model.workshop.name} · ${model.room.name}` : undefined
    "
    :back-to="backTo"
    back-label="预测工作台"
  >
    <template #actions>
      <DetailActions
        :model="model"
        :workflow-training="!model?.training_pipeline_id"
        :retraining="isRetraining"
        :deleting="isDeleting"
        @live-test="isLiveTestOpen = true"
        @retrain="retrain"
        @remove="remove"
      />
    </template>

    <div class="flex h-full min-h-0 w-full flex-col gap-3 overflow-y-auto">
      <DtNotice v-if="error" intent="danger">{{ error }}</DtNotice>

      <template v-if="model">
        <div class="flex flex-wrap items-center gap-2">
          <DtTag size="sm">{{
            predictionModeLabel(model.prediction_mode)
          }}</DtTag>
          <DtTag v-if="statusView" size="sm" :intent="statusView.intent">
            {{ statusView.label }}
          </DtTag>
          <span v-if="isModelBusy(model)" class="text-xs text-text-secondary">
            训练大约几十秒；期间显示的是上一次训练的评估。
          </span>
          <PageWarning
            v-if="staleNotice"
            title="模型需要更新"
            :message="staleNotice"
          />
        </div>

        <DtNotice
          v-if="model.status === 'failed' && model.error"
          intent="danger"
        >
          {{ model.error }}
        </DtNotice>

        <DtSegmented
          v-model="tab"
          :options="tabs"
          variant="tabs"
          aria-label="模型详情页签"
        />

        <template v-if="tab === TAB_PUBLICATION">
          <PublicationPanel
            :publication="publication"
            :mode="model.prediction_mode"
            @saved="toast.success('绑定已保存')"
            @unbound="toast.success('已解绑')"
            @published="toast.success('已下发一次')"
          />
        </template>

        <ShutdownLossPanel
          v-else-if="tab === 'shutdown-loss'"
          :key="modelId"
          :model="model"
        />
        <TrainingSchedulePanel
          v-else-if="tab === TAB_SCHEDULE"
          :key="modelId"
          :model-id="modelId"
          @dirty="isScheduleDirty = $event"
        />

        <WorkflowBindingPanel
          v-else-if="tab === TAB_WORKFLOW"
          :key="modelId"
          :model-id="modelId"
          :model="model"
          @dirty="isWorkflowDirty = $event"
          @updated="model = $event"
        />

        <MetricsPanel
          v-else-if="startup"
          :model="model"
          :out-of-fold="outOfFold"
          :predictions="predictions"
          :filter="setFilter"
          @update:filter="setFilter = $event"
        />
      </template>
    </div>

    <LiveTestDialog
      v-if="startup"
      :open="isLiveTestOpen"
      :model="model"
      @close="isLiveTestOpen = false"
      @retrain="retrainFromDialog"
    />
  </AppShell>
</template>
