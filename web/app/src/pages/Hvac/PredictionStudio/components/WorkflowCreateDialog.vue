<script setup lang="ts">
/** @fileoverview 在选定房间使用默认模板创建工作流，可沿用既有模型的训练参数。 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { PERMISSION_CODES, type Room, type StartupBatch } from '@dt/contracts'
import { DtButton, DtInput, DtModal, DtNotice, DtSelect } from '@dt/ui'
import { newClientUuid } from '@/api/idempotency'
import { getShutdownBatches, getStartupBatches } from '@/api/hvac'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { describeError } from '@/composables/useAsyncList'
import { useAuthStore } from '@/stores/auth'
import { formatDay } from '@/utils/datetime'
import {
  createStudioWorkflow,
  PREDICTION_TARGETS,
  type PredictionTarget,
} from '../scripts/studioWorkflows'

const props = defineProps<{ room: Room }>()
const emit = defineEmits<{
  close: []
  created: [id: string]
  trained: [id: string]
}>()
const auth = useAuthStore()
const target = ref<PredictionTarget>('hvac_startup')
const startup = computed(() => target.value === 'hvac_startup')
const batchId = ref('')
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
/** 加载当前房间可用的开机事件批次选项。 */
function loadBatches(): void {
  batchError.value = ''
  const fetchBatches = startup.value ? getStartupBatches : getShutdownBatches
  void batchRead.run(
    (signal) =>
      fetchBatches(props.room.id, { includeSourceRange: false, signal }),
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
/** 切换高级训练参数区域的展开状态并按需加载批次。 */
function showAdvanced(): void {
  advanced.value = !advanced.value
  if (advanced.value) loadBatches()
}
watch(target, () => {
  batchId.value = ''
  batches.value = []
  if (advanced.value) loadBatches()
})
onBeforeUnmount(batchRead.cancel)

/**
 * 提交创建工作流请求并在成功后通知编辑或绑定流程。
 * @param train 创建后是否直接进入绑定训练流程
 */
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
      batchId: batchId.value,
    })
    createdId.value = workflow.id
    if (!train) {
      emit('created', workflow.id)
      return
    }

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
    width="40rem"
    @update:model-value="!busy && emit('close')"
  >
    <div class="flex flex-col gap-4">
      <fieldset
        class="m-0 grid min-w-0 grid-cols-2 gap-3 border-0 p-0"
        :disabled="busy || Boolean(createdId)"
      >
        <legend class="mb-2 text-sm font-medium">预测目标</legend>
        <label
          v-for="item in PREDICTION_TARGETS"
          :key="item.value"
          class="flex cursor-pointer items-start gap-3 rounded-md border p-4 transition-colors hover:border-accent-primary"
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
            <strong class="mb-1 block text-sm">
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

      <button
        type="button"
        :aria-expanded="advanced"
        class="inline-flex min-h-8 items-center self-start rounded-md text-sm text-accent-on-surface hover:underline"
        @click="showAdvanced"
      >
        {{ advanced ? '收起训练参数' : '调整训练参数' }}
      </button>
      <template v-if="advanced">
        <DtSelect
          v-model="batchId"
          :label="startup ? '开机事件批次' : '关机事件批次'"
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
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="busy"
        @click="emit('close')"
        >取消</DtButton
      >
      <DtButton v-if="createdId && !busy" @click="emit('trained', createdId)">
        选择预测配置
      </DtButton>
      <template v-else>
        <DtButton variant="outline" :disabled="busy" @click="create(false)">
          创建并编辑
        </DtButton>
        <DtButton
          v-if="
            auth.can([
              PERMISSION_CODES.acManage,
              PERMISSION_CODES.modelingRun,
              PERMISSION_CODES.modelingPublish,
            ])
          "
          intent="primary"
          :loading="busy"
          @click="create(true)"
        >
          创建并绑定
        </DtButton>
      </template>
    </template>
  </DtModal>
</template>
