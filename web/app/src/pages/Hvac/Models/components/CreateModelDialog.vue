<script setup lang="ts">
/**
 * @fileoverview 新建模型：选房间 → 按组合覆盖度勾服务组合 → 提交入队。
 *
 * ⚠ 选组合选的是**服务面**不是训练集：训练永远用房间全部可用事件，勾选决定
 * 页面重点评估哪些、试算默认给哪些（AC_MODEL_DESIGN §1）。文案要说清，
 * 不然用户会以为没勾的组合被扔掉了。
 * ⚠ 换房间会触发覆盖度取数，防竞态：慢的那次后返回会把勾选项刷成上一个
 * 房间的组合。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type {
  AcModelPredictionMode,
  CombinationCoverage,
  Room,
  StartupBatches,
} from '@dt/contracts'
import { PERMISSION_CODES, MODEL_HALF_LIFE_DEFAULT_DAYS } from '@dt/contracts'
import {
  DtButton,
  DtCheckbox,
  DtField,
  DtInput,
  DtModal,
  DtNotice,
  DtNumberInput,
  DtSelect,
  DtSegmented,
} from '@dt/ui'

import { useFormDirty } from '@/composables/useFormDirty'

import TrainingWorkflowPicker from './TrainingWorkflowPicker.vue'
import { useAuthStore } from '@/stores/auth'
import * as hvac from '@/api/hvac'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import PlanCombination from '@/features/hvac/PlanCombination.vue'
import {
  formatSet,
  PREDICTION_MODES,
  hasStartup,
} from '@/features/hvac/modelView'

const props = defineProps<{
  open: boolean
  rooms: readonly Room[]
  /** 打开时预填的房间；预填后仍可改，改了照常走覆盖度取数。 */
  roomId?: string | undefined
}>()

const emit = defineEmits<{
  close: []
  created: [modelId: string]
}>()

const trainingWorkflow = ref('builtin')
const auth = useAuthStore()
const canTrainWorkflow = computed(() =>
  auth.can([
    PERMISSION_CODES.acView,
    PERMISSION_CODES.modelingView,
    PERMISSION_CODES.modelingRun,
    PERMISSION_CODES.modelingPublish,
  ]),
)

const coverageFetch = useRacedFetch()

const pickedRoom = ref('')
const mode = ref<AcModelPredictionMode | ''>('')
const needsStartup = computed(() => mode.value !== '' && hasStartup(mode.value))
function selectMode(value: string): void {
  const choice = PREDICTION_MODES.find((item) => item.value === value)
  if (choice && !busy.value) mode.value = choice.value
}
const name = ref('')
const description = ref('')
const halfLife = ref(MODEL_HALF_LIFE_DEFAULT_DAYS)
const isAdvancedOpen = ref(false)
const coverage = ref<CombinationCoverage[]>([])
const coverageError = ref<string | null>(null)
const coverageLoading = ref(false)
const picked = ref<Set<string>>(new Set())
const busy = ref(false)
const problem = ref<string | null>(null)

// ⚠ 填了一半误点遮罩就全没了；脏着时由 DtModal 拦下误关。
// ⚠ 勾选是 Set，JSON 序列化成 {}，必须摊成排好序的数组才认得出变化
const { isDirty } = useFormDirty(
  () => [
    pickedRoom.value,
    trainingWorkflow.value,
    mode.value,
    name.value,
    description.value,
    halfLife.value,
    [...picked.value].sort(),
  ],
  () => props.open,
)

const roomOptions = computed(() =>
  props.rooms
    .filter((room) => room.ac_unit_count > 0)
    .map((room) => ({
      value: room.id,
      label: `${room.workshop.name} · ${room.name}`,
    })),
)

/** 覆盖度里的组合选项；可用事件数直接标在名字后面。 */
const setOptions = computed(() =>
  coverage.value.map((item) => ({
    key: formatSet(item.running_set),
    label: `${formatSet(item.running_set)}（可用 ${item.usable_count} 条）`,
    set: item.running_set,
  })),
)

const canSubmit = computed(
  () =>
    pickedRoom.value !== '' &&
    name.value.trim() !== '' &&
    mode.value !== '' &&
    (!needsStartup.value || picked.value.size > 0) &&
    !busy.value,
)

watch(
  () => props.open,
  (open) => {
    if (!open) return
    // ⚠ 重置成预填值而不是空串：写 '' 会把 roomId prop 的预填立刻抹掉
    pickedRoom.value = props.roomId ?? ''
    trainingWorkflow.value = 'builtin'
    mode.value = ''
    name.value = ''
    description.value = ''
    halfLife.value = MODEL_HALF_LIFE_DEFAULT_DAYS
    isAdvancedOpen.value = false
    problem.value = null
  },
  { immediate: true },
)

// ⚠ 打开与换房间合成一条：只盯 roomId 的话，带着同一个预填房间第二次打开时
// 取值没变，覆盖度就永远停在「正在取…」
watch([pickedRoom, needsStartup], () => {
  trainingWorkflow.value = 'builtin'
})
onBeforeUnmount(coverageFetch.cancel)
watch(
  [() => props.open, pickedRoom, needsStartup],
  ([open, room, needsCoverage]) => {
    coverageFetch.cancel()
    coverage.value = []
    picked.value = new Set()
    coverageError.value = null
    coverageLoading.value = false
    if (!open || room === '' || !needsCoverage) return
    void loadCoverage(room)
  },
)

/**
 * 覆盖度为空时的那一句；有组合就是 null。
 * @param batches 这个房间的批次
 */
function emptyCoverageReason(batches: StartupBatches): string | null {
  if (batches.current === null) {
    return '这个房间还没抽取过开机事件，先去开机事件页重算'
  }
  if (batches.coverage.length > 0) return null
  if (batches.current.status === 'running') {
    return '首次抽取还在进行，完成后再来勾选组合'
  }
  return '这个房间的开机事件里还没有可用组合，先去开机事件页查看'
}

async function loadCoverage(room: string): Promise<void> {
  coverageLoading.value = true
  await coverageFetch.run(
    (signal) =>
      hvac.getStartupBatches(room, { includeSourceRange: false, signal }),
    {
      ok: (batches) => {
        coverage.value = batches.coverage
        coverageError.value = emptyCoverageReason(batches)
      },
      fail: (caught) => {
        coverageError.value = describeError(caught)
      },
      settled: () => (coverageLoading.value = false),
    },
  )
}

function addPlan(group: string[]): void {
  const key = formatSet(group)
  if (!setOptions.value.some((option) => option.key === key)) {
    coverage.value = [
      ...coverage.value,
      { running_set: group, usable_count: 0 },
    ]
  }
  picked.value = new Set([...picked.value, key])
}

function toggle(key: string): void {
  const next = new Set(picked.value)
  if (next.has(key)) {
    next.delete(key)
  } else {
    next.add(key)
  }
  picked.value = next
}

async function submit(): Promise<void> {
  if (!canSubmit.value || mode.value === '') return
  busy.value = true
  problem.value = null
  try {
    // 与后端口径一致：serial 升序
    const sets = setOptions.value
      .filter((option) => picked.value.has(option.key))
      .map((option) => [...option.set].sort())
    const model = await hvac.createAcModel({
      room_id: pickedRoom.value,
      name: name.value.trim(),
      ...(description.value.trim() === ''
        ? {}
        : { description: description.value.trim() }),
      prediction_mode: mode.value,
      ...(needsStartup.value &&
      canTrainWorkflow.value &&
      trainingWorkflow.value !== 'builtin'
        ? { training_pipeline_id: trainingWorkflow.value }
        : {}),
      ...(needsStartup.value
        ? { serving_sets: sets, half_life_days: halfLife.value }
        : {}),
    })
    emit('created', model.id)
  } catch (caught) {
    problem.value = describeError(caught)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <DtModal
    :model-value="props.open"
    :dirty="isDirty"
    title="新建模型"
    description="选择房间和预测用途。"
    width="46rem"
    @update:model-value="emit('close')"
  >
    <div class="dt-form-grid">
      <DtSelect
        v-model="pickedRoom"
        label="房间"
        :options="roomOptions"
        required
      />
      <DtField label="预测用途" required class="dt-form-grid__wide">
        <DtSegmented
          :model-value="mode"
          :options="PREDICTION_MODES"
          aria-label="预测用途"
          @update:model-value="selectMode"
        />
      </DtField>
      <TrainingWorkflowPicker
        v-if="open && needsStartup && pickedRoom && canTrainWorkflow"
        v-model="trainingWorkflow"
        :room-id="pickedRoom"
      />
      <DtInput v-model="name" label="模型名称" required maxlength="64" />

      <DtField
        v-if="needsStartup"
        label="服务组合"
        required
        class="dt-form-grid__wide"
      >
        <DtNotice v-if="coverageError" intent="warning">
          {{ coverageError }}
        </DtNotice>
        <p v-else-if="pickedRoom === ''" class="text-xs text-text-secondary">
          先选房间，再从它抽出的组合里勾选。
        </p>
        <p v-else-if="coverageLoading" class="text-xs text-text-secondary">
          正在取组合覆盖度…
        </p>
        <div v-else class="flex max-h-48 flex-col gap-1 overflow-y-auto">
          <DtCheckbox
            v-for="option in setOptions"
            :key="option.key"
            :model-value="picked.has(option.key)"
            :label="option.label"
            @update:model-value="toggle(option.key)"
          />
        </div>
        <div
          v-if="pickedRoom && !coverageLoading && !coverageError"
          class="mt-2 flex flex-wrap items-start gap-2"
        >
          <DtButton
            v-if="setOptions.length > 1"
            size="sm"
            variant="ghost"
            @click="picked = new Set(setOptions.map((option) => option.key))"
            >全选列表组合</DtButton
          >
          <PlanCombination
            :key="pickedRoom"
            :room-id="pickedRoom"
            @add="addPlan"
          />
        </div>
      </DtField>

      <DtInput
        v-model="description"
        class="dt-form-grid__wide"
        label="描述"
        placeholder="可选"
        maxlength="200"
      />

      <button
        v-if="needsStartup"
        type="button"
        class="dt-form-grid__wide justify-self-start text-xs text-text-secondary hover:text-text-primary"
        :aria-expanded="isAdvancedOpen"
        @click="isAdvancedOpen = !isAdvancedOpen"
      >
        {{ isAdvancedOpen ? '收起高级参数' : '高级参数…' }}
      </button>
      <DtNumberInput
        v-if="needsStartup && isAdvancedOpen"
        v-model="halfLife"
        class="dt-form-grid__wide"
        label="样本半衰期（天）"
        hint="老样本每过一个半衰期权重减半；季节差异由特征承担，不靠丢老数据"
        :range="{ min: 7, max: 3650 }"
      />

      <DtNotice v-if="problem" intent="danger">
        {{ problem }}
      </DtNotice>
    </div>

    <template #footer>
      <DtButton variant="ghost" intent="neutral" @click="emit('close')">
        取消
      </DtButton>
      <DtButton
        intent="primary"
        :disabled="!canSubmit"
        :loading="busy"
        @click="submit"
      >
        {{ needsStartup ? '建模并训练' : '创建模型' }}
      </DtButton>
    </template>
  </DtModal>
</template>
