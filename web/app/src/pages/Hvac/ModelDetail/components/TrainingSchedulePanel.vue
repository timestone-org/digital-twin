<script setup lang="ts">
/** @fileoverview 空调自学习周期与最近一次模型比较结果。 */
import type { AcTrainingSchedule, AcTrainingScheduleInput } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import {
  DtButton,
  DtCheckbox,
  DtDateTimeInput,
  DtNotice,
  DtNumberInput,
  DtPageState,
} from '@dt/ui'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { getAcTrainingSchedule, saveAcTrainingSchedule } from '@/api/hvac'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { useAuthStore } from '@/stores/auth'
import { formatDateTime } from '@/utils/datetime'

const props = defineProps<{ modelId: string }>()
const emit = defineEmits<{ dirty: [value: boolean] }>()
const auth = useAuthStore()
const read = useRacedFetch()
const canEdit = computed(() => auth.can([PERMISSION_CODES.acManage]))
const schedule = ref<AcTrainingSchedule | null>(null)
const enabled = ref(false)
const interval = ref<number | undefined>(1440)
const firstRun = ref('')
const error = ref('')
const message = ref('')
const loading = ref(false)
const saving = ref(false)
const locked = computed(() => loading.value || saving.value || !canEdit.value)
let disposed = false

// 最近调度状态文案映射
const STATUS: Record<string, string> = {
  queued: '已登记训练',
  initialized: '已启用首次训练产物',
  promoted: '验证误差下降，已启用候选模型',
  retained: '保留现用模型',
  failed: '本轮训练失败',
}

/**
 * 将训练计划数据回填至表单状态。
 * @param value 训练计划配置与状态
 */
function show(value: AcTrainingSchedule): void {
  schedule.value = value
  enabled.value = value.is_enabled ?? false
  interval.value = value.interval_minutes ?? 1440
  firstRun.value = ''
}

/** 加载当前模型的训练计划与最近状态。 */
async function load(): Promise<void> {
  error.value = ''
  message.value = ''
  loading.value = true
  await read.run((signal) => getAcTrainingSchedule(props.modelId, signal), {
    ok: show,
    fail: (caught) => {
      error.value = describeError(caught)
    },
    settled: () => {
      loading.value = false
    },
  })
}

const intervalValid = computed(() => {
  const value = interval.value
  return (
    value !== undefined &&
    Number.isInteger(value) &&
    value >= 5 &&
    value <= 525600
  )
})

const intervalError = computed(() =>
  intervalValid.value ? undefined : '请输入 5 至 525600 之间的整数分钟',
)

const isDirty = computed(() => {
  const current = schedule.value
  if (current === null) return false
  return (
    enabled.value !== (current.is_enabled ?? false) ||
    interval.value !== (current.interval_minutes ?? 1440) ||
    (enabled.value && firstRun.value !== '')
  )
})

watch(isDirty, (value) => emit('dirty', value), { immediate: true })

const payload = computed<AcTrainingScheduleInput | null>(() => {
  const current = schedule.value
  const minutes = interval.value
  if (!current || !intervalValid.value || minutes === undefined) return null
  return {
    is_enabled: enabled.value,
    interval_minutes: minutes,
    first_run_at: enabled.value && firstRun.value ? firstRun.value : null,
    expected_revision: current.revision ?? 0,
  }
})

/** 保存自动重训周期设置。 */
async function save(): Promise<void> {
  const body = payload.value
  if (locked.value || !body) return
  error.value = ''
  message.value = ''
  saving.value = true
  try {
    const result = await saveAcTrainingSchedule(props.modelId, body)
    if (disposed) return
    show(result)
    message.value = enabled.value ? '自动重训计划已保存' : '已暂停自动重训'
  } catch (caught) {
    if (!disposed) error.value = describeError(caught)
  } finally {
    if (!disposed) saving.value = false
  }
}

onMounted(() => {
  void load()
})
onBeforeUnmount(() => {
  disposed = true
  read.cancel()
  emit('dirty', false)
})
</script>

<template>
  <section
    class="flex w-full min-w-0 flex-col gap-4 rounded-lg border border-border-subtle bg-surface-raised p-5"
  >
    <DtPageState v-if="loading && !schedule" :loading="true" :empty="false" />
    <template v-if="schedule">
      <DtCheckbox v-model="enabled" label="启用自动重训" :disabled="locked" />
      <div class="grid gap-3 md:grid-cols-2">
        <DtNumberInput
          v-model="interval"
          label="重训周期（分钟）"
          :range="{ min: 5, max: 525600, step: 1, precision: 0 }"
          :error="intervalError"
          :disabled="locked"
          hint="每日填 1440，每周填 10080。"
        />
        <DtDateTimeInput
          v-model="firstRun"
          label="指定首次训练时刻（选填）"
          :disabled="locked || !enabled"
        />
      </div>
      <DtNotice intent="info">
        到期后运行已绑定的工作流。已有生效版本时，请在工作台比较候选版本的评估后采用。
      </DtNotice>
      <p v-if="schedule.next_run_at" class="m-0 text-sm text-text-secondary">
        下次训练 {{ formatDateTime(schedule.next_run_at) }}
      </p>
      <p v-if="schedule.last_run_at" class="m-0 text-sm text-text-secondary">
        最近调度 {{ formatDateTime(schedule.last_run_at) }}
        <span v-if="schedule.last_status">
          · {{ STATUS[schedule.last_status] }}</span
        >
      </p>
      <p
        v-if="schedule.incumbent_mae != null && schedule.candidate_mae != null"
        class="m-0 text-sm text-text-secondary"
      >
        {{ schedule.sample_count }} 条共同样本。现用 MAE
        {{ schedule.incumbent_mae.toFixed(2) }} 分钟，候选 MAE
        {{ schedule.candidate_mae.toFixed(2) }} 分钟。
      </p>
      <DtNotice v-if="schedule.last_reason" intent="warning">{{
        schedule.last_reason
      }}</DtNotice>
    </template>
    <DtNotice v-if="message" intent="success">{{ message }}</DtNotice>
    <DtNotice v-if="error" intent="danger">{{ error }}</DtNotice>
    <div
      class="flex flex-wrap items-center justify-end gap-2 border-t border-border-subtle pt-4"
    >
      <DtButton
        variant="outline"
        :disabled="loading || saving"
        @click="void load()"
        >刷新状态</DtButton
      >
      <DtButton
        v-if="schedule && canEdit"
        :disabled="locked || !intervalValid"
        :loading="saving"
        @click="void save()"
      >
        保存周期
      </DtButton>
    </div>
  </section>
</template>
