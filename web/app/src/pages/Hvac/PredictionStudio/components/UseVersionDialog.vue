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
const options = computed(() => [
  { value: '', label: '新建预测配置' },
  ...props.models
    .filter(
      (m) =>
        m.prediction_mode !== (frozen.value?.startup ? 'shutdown' : 'startup'),
    )
    .map((m) => ({ value: m.id, label: m.name })),
])
const read = useRacedFetch()
const keyOf = (group: string[]) => JSON.stringify([...group].sort())
function add(group: string[]): void {
  const key = keyOf(group)
  if (!offered.value.some((item) => keyOf(item) === key))
    offered.value.push(group)
  if (!chosen.value.some((item) => keyOf(item) === key))
    chosen.value.push(group)
}
function pick(group: string[], checked: boolean): void {
  if (checked) add(group)
  else
    chosen.value = chosen.value.filter((item) => keyOf(item) !== keyOf(group))
}
function load(): void {
  name.value ||= Array.from(props.workflowName).slice(0, 64).join('')
  loading.value = true
  error.value = ''
  warnings.value = ''
  void read.run(
    async (signal) => {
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
    },
    {
      ok: (result) => {
        frozen.value = result.context
        const bound = props.models.filter(
          (m) => m.training_pipeline_id === props.pipelineId,
        )
        if (!props.run && bound.length === 1)
          destination.value = bound[0]?.id ?? ''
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
    },
  )
}
let attempt: { payload: string; key: string } | null = null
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
async function save(): Promise<void> {
  if (!valid.value || !frozen.value || saving.value) return
  saving.value = true
  error.value = ''
  try {
    if (destination.value) {
      if (version.value)
        await adoptAcVersion(
          destination.value,
          version.value,
          submissionKey({ id: destination.value, version: version.value }),
        )
      else
        await retrainAcModel(
          destination.value,
          submissionKey({ id: destination.value, pipeline: props.pipelineId }),
          props.pipelineId,
        )
      if (version.value) emit('created', destination.value)
      else emit('trainingStarted', destination.value)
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
    if (version.value) emit('created', created.id)
    else emit('trainingStarted', created.id)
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
    width="36rem"
    @update:model-value="!saving && emit('close')"
  >
    <DtPageState v-if="loading" :loading="true" :empty="false" />
    <div v-else class="flex flex-col gap-3">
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
        <DtInput
          v-if="!destination"
          v-model="name"
          label="预测配置名称"
          :disabled="saving"
          required
          maxlength="64"
        />
        <fieldset v-if="!destination && frozen.startup" :disabled="saving">
          <legend class="mb-2 text-sm font-medium">用于推荐的开机组合</legend>
          <p v-if="frozen.sets.length" class="text-sm text-text-secondary">
            {{ chosen.map((item) => item.join(' + ')).join('、') }}
          </p>
          <template v-else>
            <DtNotice v-if="warnings" intent="warning">
              {{ warnings }}
            </DtNotice>
            <DtCheckbox
              v-for="group in offered"
              :key="keyOf(group)"
              :label="group.join(' + ')"
              :model-value="chosen.some((item) => keyOf(item) === keyOf(group))"
              @update:model-value="pick(group, $event)"
            />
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
