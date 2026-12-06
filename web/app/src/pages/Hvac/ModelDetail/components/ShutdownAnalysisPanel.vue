<script setup lang="ts">
/** @fileoverview 用历史全停事件估算目标时刻前的可提前关机时长。 */
import type { AcShutdownAnalysis } from '@dt/contracts'
import {
  DtButton,
  DtDateTimeInput,
  DtNotice,
  DtNumberInput,
  DtSelect,
} from '@dt/ui'
import { computed, onBeforeUnmount, ref, watch } from 'vue'

import { getAcShutdownAnalysis } from '@/api/hvac'
import { describeError } from '@/composables/useAsyncList'
import { listRoomUnits } from '@/features/hvac/locationCatalog'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { formatDateTime } from '@/utils/datetime'

const props = defineProps<{ modelId: string; roomId: string }>()
const read = useRacedFetch()
const target = ref('')
const serial = ref('')
const catalog = useRacedFetch()
const roomSerials = ref<string[]>([])
const catalogError = ref('')
watch(
  () => props.roomId,
  (roomId) => {
    catalog.cancel()
    roomSerials.value = []
    serial.value = ''
    catalogError.value = ''
    void catalog.run((signal) => listRoomUnits(roomId, signal), {
      ok: (found) => {
        roomSerials.value = found.map((unit) => unit.serial).sort()
      },
      fail: (caught) => {
        catalogError.value = describeError(caught)
      },
      settled: () => undefined,
    })
  },
  { immediate: true },
)
onBeforeUnmount(catalog.cancel)
const units = computed(() => [
  { value: '', label: '整个房间' },
  ...roomSerials.value.map((value) => ({ value, label: value })),
])
const days = ref<number | undefined>(7)
const margin = ref<number | undefined>(10)
const result = ref<AcShutdownAnalysis | null>(null)
const error = ref('')
const pending = ref(false)

watch([target, days, margin, serial], () => {
  result.value = null
  error.value = ''
})

const REASONS = {
  insufficient_samples: '相同达标范围下的有效历史停机样本不足 3 条。',
  no_compliance: '目标时刻没有有效的温湿度达标范围。',
  no_advance: '历史证据不足以支持扣除预留余量后提前关机。',
  incomplete_sources: '房间内还有机组缺少可用的分钟数据源。',
} as const

const canQuery = computed(
  () =>
    target.value !== '' &&
    days.value !== undefined &&
    Number.isInteger(days.value) &&
    days.value >= 1 &&
    days.value <= 14 &&
    margin.value !== undefined &&
    Number.isInteger(margin.value) &&
    margin.value >= 0 &&
    margin.value <= 180,
)

async function analyze(): Promise<void> {
  const lookback = days.value
  const reserved = margin.value
  if (!canQuery.value || lookback === undefined || reserved === undefined)
    return
  const query = {
    target_at: target.value,
    lookback_days: lookback,
    margin_minutes: reserved,
    ...(serial.value ? { serial: serial.value } : {}),
  }
  result.value = null
  pending.value = true
  error.value = ''
  await read.run(
    (signal) => getAcShutdownAnalysis(props.modelId, query, signal),
    {
      ok: (value) => {
        result.value = value
      },
      fail: (caught) => {
        error.value = describeError(caught)
      },
      settled: () => {
        pending.value = false
      },
    },
  )
}

onBeforeUnmount(read.cancel)
</script>

<template>
  <section
    class="flex max-w-4xl flex-col gap-4 rounded border border-border-subtle p-4"
  >
    <p class="m-0 text-sm text-text-secondary">
      按房间历史全停后的连续达标观测估算关机时刻，供调度参考。
    </p>
    <DtNotice v-if="catalogError" intent="warning"
      >读取房间机组失败：{{ catalogError }}</DtNotice
    >
    <div
      class="grid gap-3"
      :class="
        units.length > 1 ? 'sm:grid-cols-2 lg:grid-cols-4' : 'md:grid-cols-3'
      "
    >
      <DtSelect
        v-if="units.length > 1"
        v-model="serial"
        label="机组"
        :options="units"
        :disabled="pending"
      />
      <DtDateTimeInput
        v-model="target"
        label="需保持达标至"
        :disabled="pending"
      />
      <DtNumberInput
        v-model="days"
        label="历史回看（天）"
        :range="{ min: 1, max: 14, step: 1 }"
        :disabled="pending"
      />
      <DtNumberInput
        v-model="margin"
        label="预留余量（分钟）"
        :range="{ min: 0, max: 180, step: 1 }"
        :disabled="pending"
      />
    </div>
    <div>
      <DtButton
        :disabled="!canQuery"
        :loading="pending"
        @click="void analyze()"
      >
        分析提前关机
      </DtButton>
    </div>
    <DtNotice v-if="error" intent="danger">{{ error }}</DtNotice>
    <template v-if="result">
      <p
        v-if="result.workflow_model_version_id"
        class="m-0 text-xs text-text-secondary"
      >
        本次建议应用了分析工作流。
      </p>
      <DtNotice
        v-if="result.status === 'recommended' && result.recommended_shutdown_at"
        intent="success"
      >
        建议关机时间
        {{ formatDateTime(result.recommended_shutdown_at) }}，可提前
        {{ result.advance_minutes }} 分钟。
      </DtNotice>
      <DtNotice v-else-if="result.status !== 'recommended'" intent="warning">{{
        REASONS[result.status]
      }}</DtNotice>
      <p class="m-0 text-sm text-text-secondary">
        有效历史停机样本 {{ result.sample_count }} 条<span
          v-if="result.observed_minutes !== null"
          >，保守达标时长 {{ result.observed_minutes }} 分钟</span
        >。
      </p>
    </template>
  </section>
</template>
