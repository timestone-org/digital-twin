<script setup lang="ts">
/** @fileoverview 直接使用已训练的固定版本创建房间预测配置。 */
import { computed, onBeforeUnmount, ref } from 'vue'
import { type ModelingRunSummary } from '@dt/contracts'
import {
  DtButton,
  DtCheckbox,
  DtInput,
  DtModal,
  DtNotice,
  DtPageState,
} from '@dt/ui'
import { newIdempotencyKey } from '@/api/idempotency'
import { createAcModel, getStartupBatches } from '@/api/hvac'
import { getModelingRun } from '@/api/modeling'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import PlanCombination from '@/features/hvac/PlanCombination.vue'
import {
  frozenPrediction,
  IncompatiblePrediction,
} from '../scripts/frozenPrediction'
const props = defineProps<{
  roomId: string
  run: ModelingRunSummary
  workflowName: string
}>()
const emit = defineEmits<{ close: []; created: [id: string] }>()
const name = ref('')
const loading = ref(true)
const saving = ref(false)
const error = ref('')
const warnings = ref('')
const frozen = ref<ReturnType<typeof frozenPrediction> | null>(null)
const offered = ref<string[][]>([])
const chosen = ref<string[][]>([])
const version = computed(() => props.run.published_version_id)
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
      const run = await getModelingRun(props.run.id, signal)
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
    version.value &&
    name.value.trim() &&
    (!frozen.value.startup || chosen.value.length),
)
async function save(): Promise<void> {
  if (!valid.value || !frozen.value || !version.value || saving.value) return
  saving.value = true
  error.value = ''
  try {
    const binding = frozen.value.startup
      ? {
          prediction_mode: 'startup' as const,
          startup_workflow_version_id: version.value,
          serving_sets: chosen.value,
          half_life_days: frozen.value.halfLife,
        }
      : {
          prediction_mode: 'shutdown' as const,
          shutdown_workflow_version_id: version.value,
        }
    const body = {
      room_id: props.roomId,
      name: name.value.trim(),
      ...binding,
    }
    const created = await createAcModel(body, submissionKey(body))
    emit('created', created.id)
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
    title="用于房间预测"
    description="使用本次训练的固定版本创建预测配置，可继续关联 OPC UA 点位。"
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
        <DtInput
          v-model="name"
          label="预测配置名称"
          :disabled="saving"
          required
          maxlength="64"
        />
        <fieldset v-if="frozen.startup" :disabled="saving">
          <legend class="mb-2 text-sm font-medium">用于推荐的开机组合</legend>
          <p v-if="frozen.sets.length" class="text-sm text-text-secondary">
            {{ chosen.map((item) => item.join(' + ')).join('、') }} · 半衰期
            {{ frozen.halfLife }} 天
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
        使用此版本
      </DtButton>
    </template>
  </DtModal>
</template>
