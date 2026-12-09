<script setup lang="ts">
/** @fileoverview 在选定房间使用默认模板创建工作流，可沿用既有模型的训练参数。 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  PERMISSION_CODES,
  type AcModel,
  type Room,
  type StartupBatch,
} from '@dt/contracts'
import { DtButton, DtInput, DtModal, DtNotice, DtSelect } from '@dt/ui'
import { newClientUuid } from '@/api/idempotency'
import { getStartupBatches } from '@/api/hvac'
import { startModelingRun } from '@/api/modeling'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { describeError } from '@/composables/useAsyncList'
import { useAuthStore } from '@/stores/auth'
import { formatDay } from '@/utils/datetime'
import PlanCombination from '@/features/hvac/PlanCombination.vue'
import { hasStartup } from '@/features/hvac/modelView'
import {
  createStudioWorkflow,
  PREDICTION_TARGETS,
  type PredictionTarget,
} from '../scripts/studioWorkflows'

const props = defineProps<{ room: Room; models: readonly AcModel[] }>()
const emit = defineEmits<{
  close: []
  created: [id: string]
  trained: [id: string]
}>()
const auth = useAuthStore()
const target = ref<PredictionTarget>('hvac_startup_default')
const startup = computed(() => target.value === 'hvac_startup_default')
const references = computed(() =>
  props.models.filter((item) => hasStartup(item.prediction_mode)),
)
const referenceId = ref(references.value[0]?.id ?? '')
const reference = computed(() =>
  references.value.find((item) => item.id === referenceId.value),
)
const referenceOptions = computed(() => [
  { value: '', label: '使用房间默认参数' },
  ...references.value.map((item) => ({ value: item.id, label: item.name })),
])
const batchId = ref(reference.value?.precomputed_batch_id ?? '')
const batches = ref<StartupBatch[]>([])
const batchError = ref('')
const batchRead = useRacedFetch()
const batchOptions = computed(() => {
  const options = batches.value.map((item) => ({
    value: item.id,
    label: `${formatDay(item.window_start)} – ${formatDay(item.window_end)} · ${item.episode_count} 条`,
  }))
  if (batchId.value && !options.some((item) => item.value === batchId.value))
    options.push({ value: batchId.value, label: '沿用配置固定的历史批次' })
  return [{ value: '', label: '训练时使用当前有效批次' }, ...options]
})
watch(reference, (item) => {
  batchId.value = item?.precomputed_batch_id ?? ''
})
function loadBatches(): void {
  batchError.value = ''
  void batchRead.run(
    (signal) =>
      getStartupBatches(props.room.id, { includeSourceRange: false, signal }),
    {
      ok: (result) => {
        batches.value = result.items.filter(
          (item) => item.status === 'ready' && item.episode_count > 0,
        )
      },
      fail: (error) => {
        batchError.value = describeError(error)
      },
      settled: () => undefined,
    },
  )
}
const customSets = ref<string[][]>([])
function addSet(group: string[]): void {
  const members = [...group].sort()
  if (
    !customSets.value.some(
      (item) => JSON.stringify(item) === JSON.stringify(members),
    )
  )
    customSets.value.push(members)
}
function removeSet(group: string[]): void {
  customSets.value = customSets.value.filter((item) => item !== group)
}
const name = ref('')
const defaultName = computed(
  () =>
    `${props.room.name} · ${PREDICTION_TARGETS.find((item) => item.value === target.value)?.label}时间预测`,
)
const nonce = newClientUuid()
const busy = ref(false)
const createdId = ref('')
const problem = ref('')
const advanced = ref(false)
function showAdvanced(): void {
  advanced.value = !advanced.value
  if (advanced.value && startup.value) loadBatches()
}
watch(startup, (value) => {
  if (value && advanced.value) loadBatches()
})
onBeforeUnmount(batchRead.cancel)

async function create(train: boolean): Promise<void> {
  if (busy.value || createdId.value) return
  busy.value = true
  problem.value = ''
  try {
    const workflow = await createStudioWorkflow({
      room: props.room,
      target: target.value,
      name: name.value.trim() || defaultName.value,
      nonce,
      reference: reference.value,
      servingSets: customSets.value,
      batchId: batchId.value,
    })
    createdId.value = workflow.id
    if (!train) {
      emit('created', workflow.id)
      return
    }
    await startModelingRun(workflow.id)
    emit('trained', workflow.id)
  } catch (error) {
    problem.value =
      (createdId.value ? '工作流已保存。请在训练记录核对本次提交。' : '') +
      describeError(error)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <DtModal
    :model-value="true"
    title="创建预测工作流"
    :description="room.workshop.name + ' · ' + room.name"
    width="36rem"
    @update:model-value="!busy && emit('close')"
  >
    <div class="flex flex-col gap-4">
      <fieldset
        class="m-0 grid grid-cols-2 gap-2 border-0 p-0"
        :disabled="busy || Boolean(createdId)"
      >
        <legend class="mb-2 text-sm font-medium">预测目标</legend>
        <label
          v-for="item in PREDICTION_TARGETS"
          :key="item.value"
          class="flex cursor-pointer items-start gap-2 rounded border p-3"
          :class="
            target === item.value
              ? 'border-accent-primary bg-accent-primary/10'
              : 'border-border-subtle'
          "
        >
          <input
            v-model="target"
            type="radio"
            name="prediction-target"
            :value="item.value"
            class="mt-1"
          />
          <span>
            <strong class="block text-sm">
              {{ item.label }}
            </strong>
            <span class="text-xs text-text-secondary">
              {{ item.hint }}
            </span>
          </span>
        </label>
      </fieldset>
      <DtInput
        v-model="name"
        label="工作流名称"
        :placeholder="defaultName"
        :disabled="busy || Boolean(createdId)"
        maxlength="128"
      />
      <template v-if="startup && references.length">
        <DtSelect
          v-model="referenceId"
          label="服务组合与样本半衰期"
          :options="referenceOptions"
          :disabled="busy || Boolean(createdId)"
        />
        <p v-if="reference" class="text-xs text-text-secondary">
          {{ reference.serving_sets.length }} 个服务组合 · 半衰期
          {{ reference.half_life_days }} 天
        </p>
      </template>
      <button
        v-if="startup"
        type="button"
        :aria-expanded="advanced"
        class="self-start text-sm text-accent-on-surface"
        @click="showAdvanced"
      >
        {{ advanced ? '收起训练参数' : '调整训练参数' }}
      </button>
      <template v-if="advanced && startup">
        <fieldset v-if="!reference" :disabled="busy || Boolean(createdId)">
          <legend class="mb-2 text-sm font-medium">组合专属模型</legend>
          <p class="mb-2 text-xs text-text-secondary">
            可添加需要单独拟合的组合；其余组合使用房间共用模型。
          </p>
          <div class="mb-2 flex flex-wrap gap-2">
            <DtButton
              v-for="group in customSets"
              :key="JSON.stringify(group)"
              size="sm"
              variant="outline"
              :aria-label="'移除组合 ' + group.join(' + ')"
              @click="removeSet(group)"
              >{{ group.join(' + ') }} ×</DtButton
            >
          </div>
          <PlanCombination :room-id="room.id" @add="addSet" />
        </fieldset>
        <DtSelect
          v-model="batchId"
          label="开机事件批次"
          :options="batchOptions"
          :disabled="busy || Boolean(createdId)"
        />
        <DtNotice v-if="batchError" intent="warning">
          {{ batchError }}
          <DtButton size="sm" variant="ghost" @click="loadBatches">
            重试
          </DtButton>
        </DtNotice>
      </template>
      <DtNotice v-if="problem" intent="danger" role="alert">
        {{ problem }}
      </DtNotice>
    </div>
    <template #footer>
      <DtButton v-if="createdId && !busy" @click="emit('trained', createdId)">
        查看训练记录
      </DtButton>
      <template v-else>
        <DtButton variant="outline" :disabled="busy" @click="create(false)">
          创建并编辑
        </DtButton>
        <DtButton
          v-if="auth.can([PERMISSION_CODES.modelingRun])"
          intent="primary"
          :loading="busy"
          @click="create(true)"
        >
          创建并训练
        </DtButton>
      </template>
    </template>
  </DtModal>
</template>
