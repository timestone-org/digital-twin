<script setup lang="ts">
/** @fileoverview 以房间全停时刻为起点，预测温湿度首次超出达标范围的时间。 */
import type {
  AcModel,
  AcShutdownLoss,
  AcUnitLiveReading,
  AcUnitReadingValues,
} from '@dt/contracts'
import {
  DtButton,
  DtCheckbox,
  DtDateTimeInput,
  DtNotice,
  DtNumberInput,
} from '@dt/ui'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { predictShutdownLoss } from '@/api/hvac'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import {
  draftFromUnits,
  toRecommendReadings,
  type ReadingDraft,
} from '@/features/hvac/liveTest'
import ShutdownLossResult from './ShutdownLossResult.vue'
import { blankRoomReadings } from '../scripts/manualReadings'
import LiveReadingsTable from './LiveReadingsTable.vue'

const props = defineProps<{ model: AcModel }>()
const catalog = useRacedFetch()
const forecast = useRacedFetch()
const units = ref<AcUnitLiveReading[]>([])
const selected = ref<string[]>([])
const at = ref('')
const days = ref<number | undefined>(7)
const manual = ref(false)
const draft = ref<ReadingDraft>({})
const result = ref<AcShutdownLoss | null>(null)
const loading = ref(true)
const pending = ref(false)
const catalogError = ref('')
const error = ref('')
const selectionFull = computed(() => selected.value.length >= 32)
const readings = computed(() => toRecommendReadings(draft.value))
const canRun = computed(
  () =>
    selected.value.length > 0 &&
    selected.value.length <= 32 &&
    days.value !== undefined &&
    Number.isInteger(days.value) &&
    days.value >= 1 &&
    days.value <= 14 &&
    (!manual.value || Object.keys(readings.value).length > 0),
)

async function loadUnits(): Promise<void> {
  loading.value = true
  catalogError.value = ''
  await catalog.run(
    (signal) => blankRoomReadings(props.model.room.id, signal),
    {
      ok: (found) => {
        units.value = found
        draft.value = draftFromUnits(found)
      },
      fail: (caught) => {
        catalogError.value = describeError(caught)
      },
      settled: () => {
        loading.value = false
      },
    },
  )
}

function edit(
  serial: string,
  key: keyof AcUnitReadingValues,
  value: number | null,
): void {
  const previous = draft.value[serial]
  if (previous)
    draft.value = { ...draft.value, [serial]: { ...previous, [key]: value } }
}

function select(serial: string, value: boolean): void {
  selected.value = value
    ? [...selected.value, serial].sort()
    : selected.value.filter((item) => item !== serial)
}

async function predict(): Promise<void> {
  if (!canRun.value || days.value === undefined || pending.value) return
  const body = {
    running_set: [...selected.value],
    lookback_days: days.value,
    ...(at.value ? { at: at.value } : {}),
    ...(manual.value ? { readings: readings.value } : {}),
  }
  pending.value = true
  result.value = null
  error.value = ''
  await forecast.run(
    (signal) => predictShutdownLoss(props.model.id, body, signal),
    {
      ok: (found) => {
        result.value = found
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

watch(
  [selected, at, days, manual, draft],
  () => {
    forecast.cancel()
    pending.value = false
    result.value = null
    error.value = ''
  },
  { flush: 'sync' },
)
onMounted(loadUnits)
onBeforeUnmount(() => {
  catalog.cancel()
  forecast.cancel()
})
</script>

<template>
  <section
    aria-label="全停至首次失标预测"
    class="flex w-full min-w-0 max-w-6xl flex-col gap-4 rounded-lg border border-border-subtle bg-surface-raised p-5"
  >
    <header class="flex flex-col gap-1">
      <h2 class="m-0 text-base font-semibold">全停至首次失标</h2>
      <p class="m-0 text-sm text-text-secondary">
        选择关机前同时运行的机组，估算房间全停后温湿度首次超出达标范围的时间。
      </p>
    </header>
    <DtNotice v-if="catalogError" intent="danger">
      {{ catalogError }}
      <DtButton size="sm" variant="outline" @click="loadUnits"
        >重新读取机组</DtButton
      >
    </DtNotice>
    <p
      v-else-if="loading"
      role="status"
      class="m-0 text-sm text-text-secondary"
    >
      正在读取房间机组…
    </p>
    <DtNotice v-else-if="units.length === 0" intent="warning"
      >该房间尚未配置机组。</DtNotice
    >
    <template v-else>
      <fieldset class="m-0 flex flex-wrap gap-3 border-0 p-0">
        <legend class="mb-2 text-sm">关机前运行的机组</legend>
        <DtCheckbox
          v-for="unit in units"
          :key="unit.serial"
          :disabled="selectionFull && !selected.includes(unit.serial)"
          :label="unit.serial"
          :model-value="selected.includes(unit.serial)"
          @update:model-value="select(unit.serial, $event)"
        />
      </fieldset>
      <div class="grid gap-3 sm:grid-cols-2">
        <DtDateTimeInput
          v-model="at"
          label="关机时刻"
          hint="留空使用当前工况，历史时刻读取当时的工况，未来时刻请手动录入房间工况。"
        />
        <DtNumberInput
          v-model="days"
          label="历史回看（天）"
          :range="{ min: 1, max: 14, step: 1 }"
        />
      </div>
      <DtCheckbox v-model="manual" label="手动录入房间工况" />
      <LiveReadingsTable
        v-if="manual"
        :units="units"
        :draft="draft"
        :as-of="at"
        :is-tuning="true"
        @edit="edit"
      />
      <div class="flex justify-end border-t border-border-subtle pt-4">
        <DtButton :disabled="!canRun" :loading="pending" @click="predict"
          >预测失标时间</DtButton
        >
      </div>
    </template>
    <DtNotice v-if="error" intent="danger">{{ error }}</DtNotice>
    <ShutdownLossResult v-if="result" :result="result" />
  </section>
</template>
