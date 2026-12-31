<script setup lang="ts">
/** @fileoverview 直接使用已训练的固定版本创建房间预测配置。 */
import { computed, onBeforeUnmount, ref } from 'vue'
import { type AcModel, type ModelingRunSummary } from '@dt/contracts'
import {
  DtButton,
  DtCheckbox,
  DtInput,
  DtSelect,
  DtModal,
  DtNotice,
  DtPageState,
} from '@dt/ui'
import { newIdempotencyKey } from '@/api/idempotency'
import {
  adoptAcVersion,
  retrainAcModel,
  createAcModel,
  getStartupBatches,
} from '@/api/hvac'
import { getModelingPipeline, getModelingRun } from '@/api/modeling'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import PlanCombination from '@/features/hvac/PlanCombination.vue'
import {
  frozenPrediction,
  IncompatiblePrediction,
} from '../scripts/frozenPrediction'
const props = defineProps<{
  roomId: string
  run?: ModelingRunSummary | undefined
  pipelineId: string
  models: readonly AcModel[]
  workflowName: string
}>()
const emit = defineEmits<{
  close: []
  created: [id: string]
  trainingStarted: [id: string]
}>()
const name = ref('')
const loading = ref(true)
const saving = ref(false)
const error = ref('')
const warnings = ref('')
const frozen = ref<ReturnType<typeof frozenPrediction> | null>(null)
const offered = ref<string[][]>([])
const chosen = ref<string[][]>([])
const version = computed(() => props.run?.published_version_id)
const destination = ref('')
/**
 * 判断房间预测配置是否兼容当前工作流推导的预测模式。
 * @param model 房间预测配置
 * @param startup 当前工作流是否为开机预测模式
 */
function supportsMode(model: AcModel, startup: boolean): boolean {
  return model.prediction_mode !== (startup ? 'shutdown' : 'startup')
}

const options = computed(() => [
  { value: '', label: '新建预测配置' },
  ...props.models
    .filter((m) => supportsMode(m, Boolean(frozen.value?.startup)))
    .map((m) => ({ value: m.id, label: m.name })),
])
const read = useRacedFetch()
/**
 * 将开机机组组合规范化为可用于比较和去重的键字符串。
 * @param group 机组名称组合
 */
const keyOf = (group: string[]) => JSON.stringify([...group].sort())
const selectedKeys = computed(() => new Set(chosen.value.map(keyOf)))
/**
 * 将开机机组组合加入候选项并设为选中。
 * @param group 待添加的机组组合
 */
function add(group: string[]): void {
  const key = keyOf(group)
  if (!offered.value.some((item) => keyOf(item) === key))
    offered.value.push(group)
  if (!selectedKeys.value.has(key)) chosen.value.push(group)
}
/**
 * 切换指定开机机组组合的选中状态。
 * @param group 目标机组组合
 * @param checked 是否选中
 */
function pick(group: string[], checked: boolean): void {
  if (checked) add(group)
  else
    chosen.value = chosen.value.filter((item) => keyOf(item) !== keyOf(group))
}
/**
 * 加载训练或工作流的适用范围及可选开机组合。
 * @param signal 取消请求信号
 */
async function loadTrainingScope(signal: AbortSignal) {
  const run = props.run
    ? await getModelingRun(props.run.id, signal)
    : await getModelingPipeline(props.pipelineId, signal)
  const context = frozenPrediction(run.graph, props.roomId)
  if (!context.startup || context.sets.length)
    return { context, groups: context.sets, warning: '' }
  try {
    const result = await getStartupBatches(props.roomId, {
      includeSourceRange: false,
      signal,
    })
    return {
      context,
      groups: result.coverage.map((item) => item.running_set),
      warning: '',
    }
  } catch (ex) {
    return {
      context,
      groups: [],
      warning: '无法读取观测组合，可手动添加。' + describeError(ex),
    }
  }
}
/** 读取当前工作流或训练记录并初始化弹窗表单状态。 */
function load(): void {
  name.value ||= Array.from(props.workflowName).slice(0, 64).join('')
  loading.value = true
  error.value = ''
  warnings.value = ''
  void read.run(loadTrainingScope, {
    ok: (result) => {
      frozen.value = result.context
      const bound = props.models.filter(
        (m) =>
          m.training_pipeline_id === props.pipelineId &&
          supportsMode(m, result.context.startup),
      )
      destination.value =
        !props.run && bound.length === 1 ? (bound[0]?.id ?? '') : ''
      offered.value = [...result.groups]
      chosen.value = [...result.context.sets]
      warnings.value = result.warning
    },
    fail: (ex) => {
      error.value =
        ex instanceof IncompatiblePrediction ? ex.message : describeError(ex)
    },
    settled: () => {
      loading.value = false
    },
  })
}
let attempt: { payload: string; key: string } | null = null
/**
 * 为当前提交载荷生成或复用幂等键。
 * @param body 待提交的请求内容
 */
function submissionKey(body: unknown): string {
  const payload = JSON.stringify(body)
  if (attempt?.payload !== payload)
    attempt = { payload, key: newIdempotencyKey() }
  return attempt.key
}
const valid = computed(
  () =>
    frozen.value &&
    (!props.run || version.value) &&
    (destination.value ||
      (name.value.trim() && (!frozen.value.startup || chosen.value.length))),
)
/**
 * 对已有预测配置采用所选版本或触发重新训练。
 * @param id 目标预测配置标识
 */
async function useExisting(id: string) {
  if (version.value)
    await adoptAcVersion(
      id,
      version.value,
      submissionKey({ id: id, version: version.value }),
    )
  else
    await retrainAcModel(
      id,
      submissionKey({ id: id, pipeline: props.pipelineId }),
      props.pipelineId,
    )
}
/**
 * 依据操作模式通知父组件已完成版本采用或启动训练。
 * @param id 预测配置标识
 */
function notifySaved(id: string) {
  if (version.value) emit('created', id)
  else emit('trainingStarted', id)
}
/** 校验表单并保存新预测配置或更新既有配置绑定。 */
async function save(): Promise<void> {
  if (!valid.value || !frozen.value || saving.value) return
  saving.value = true
  error.value = ''
  try {
    if (destination.value) {
      await useExisting(destination.value)
      notifySaved(destination.value)
      return
    }
    const source = version.value
      ? frozen.value.startup
        ? { startup_workflow_version_id: version.value }
        : { shutdown_workflow_version_id: version.value }
      : { training_pipeline_id: props.pipelineId }
    const binding = frozen.value.startup
      ? {
          prediction_mode: 'startup' as const,

          serving_sets: chosen.value,
        }
      : {
          prediction_mode: 'shutdown' as const,
        }
    const body = {
      room_id: props.roomId,
      name: name.value.trim(),
      ...binding,
      ...source,
    }
    const created = await createAcModel(body, submissionKey(body))
    notifySaved(created.id)
  } catch (ex) {
    error.value = describeError(ex)
  } finally {
    saving.value = false
  }
}
load()
onBeforeUnmount(read.cancel)
</script>
<template>
  <DtModal
    :model-value="true"
    :title="run ? '采用工作流版本' : '绑定工作流并训练'"
    :description="workflowName"
    :width="!destination && offered.length > 4 ? '48rem' : '36rem'"
    :prevent-close="saving"
    @update:model-value="emit('close')"
  >
    <DtPageState v-if="loading" :loading="true" :empty="false" />
    <div v-else class="grid min-w-0 gap-4">
      <DtNotice v-if="error" intent="danger" role="alert">
        {{ error }}
        <DtButton v-if="!frozen" variant="ghost" size="sm" @click="load">
          重新读取
        </DtButton>
      </DtNotice>
      <template v-if="frozen">
        <DtSelect
          v-model="destination"
          label="房间预测配置"
          :options="options"
          :disabled="saving"
        />
        <p
          v-if="destination"
          class="m-0 rounded-md bg-surface-sunken px-3 py-2 text-xs text-text-secondary"
        >
          {{
            run
              ? '采用后，这份配置将使用所选训练版本进行预测。'
              : '将使用所选工作流重新训练这份配置。'
          }}
        </p>
        <DtInput
          v-if="!destination"
          v-model="name"
          label="预测配置名称"
          :disabled="saving"
          required
          maxlength="64"
        />
        <fieldset
          v-if="!destination && frozen.startup"
          class="m-0 min-w-0 border-0 p-0"
          :disabled="saving"
        >
          <legend
            class="mb-2 flex w-full items-center justify-between gap-2 text-sm font-medium"
          >
            用于推荐的开机组合
            <span
              v-if="!frozen.sets.length && offered.length"
              class="text-xs tabular-nums text-text-secondary"
              >已选 {{ chosen.length }} / {{ offered.length }} 组</span
            >
          </legend>
          <p v-if="frozen.sets.length" class="text-sm text-text-secondary">
            {{ chosen.map((item) => item.join(' + ')).join('、') }}
          </p>
          <template v-else>
            <DtNotice v-if="warnings" intent="warning">
              {{ warnings }}
            </DtNotice>
            <div
              v-if="offered.length"
              class="mb-3 grid max-h-[min(35vh,20rem)] gap-2 overflow-y-auto p-1"
              :class="offered.length > 4 ? 'grid-cols-2' : 'grid-cols-1'"
            >
              <DtCheckbox
                v-for="group in offered"
                :key="keyOf(group)"
                class="min-h-9 min-w-0 rounded-md border px-3 py-2 text-sm"
                :class="
                  selectedKeys.has(keyOf(group))
                    ? 'border-accent-primary bg-accent-primary/10'
                    : 'border-border-subtle hover:bg-surface-raised'
                "
                :label="group.join(' + ')"
                :model-value="selectedKeys.has(keyOf(group))"
                @update:model-value="pick(group, $event)"
              />
            </div>
            <PlanCombination :room-id="roomId" @add="add" />
          </template>
        </fieldset>
      </template>
    </div>
    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="saving"
        @click="emit('close')"
      >
        取消
      </DtButton>
      <DtButton
        intent="primary"
        :disabled="!valid"
        :loading="saving"
        @click="save"
      >
        {{ run ? '采用此版本' : '绑定并训练' }}
      </DtButton>
    </template>
  </DtModal>
</template>
