<script setup lang="ts">
/** @fileoverview 空调观测来源的房间、机组和本地开机事件批次选择。 */
import type { AcUnit, Room, StartupBatch } from '@dt/contracts'
import { DtNotice } from '@dt/ui'
import { computed, onBeforeUnmount, ref, watch } from 'vue'

import * as hvac from '@/api/hvac'
import { useRacedFetch } from '@/composables/useRacedFetch'
import {
  listCatalogRooms,
  listRoomUnits,
} from '@/features/hvac/locationCatalog'
import { formatDay } from '@/utils/datetime'
import type { ConfigStatus } from '../scripts/configValues'
import type { FormField, FormOptions } from '../scripts/schemaForm'

import ConfigForm from './ConfigForm.vue'

const props = defineProps<{
  fields: readonly FormField[]
  config: Record<string, unknown>
  options: FormOptions
  isReadonly: boolean
  operatorCode?: string | undefined
  upstreamRoomId?: string | undefined
}>()
const emit = defineEmits<{
  change: [key: string, value: unknown]
  status: [value: ConfigStatus]
}>()

const rooms = ref<Room[]>([])
const units = ref<AcUnit[]>([])
const batches = ref<StartupBatch[]>([])
const roomError = ref(false)
const unitError = ref(false)
const batchError = ref(false)
const roomRequest = useRacedFetch()
const unitRequest = useRacedFetch()
const batchRequest = useRacedFetch()
const roomId = computed(() =>
  typeof props.config['room_id'] === 'string'
    ? props.config['room_id']
    : (props.upstreamRoomId ?? ''),
)
const batchId = computed(() =>
  typeof props.config['precomputed_batch_id'] === 'string'
    ? props.config['precomputed_batch_id']
    : '',
)
const hasBatchField = computed(() =>
  props.fields.some((field) => field.key === 'precomputed_batch_id'),
)
const roomOptions = computed(() =>
  rooms.value
    .filter((room) => room.ac_unit_count > 0)
    .map((room) => ({
      value: room.id,
      label: `${room.workshop.name} · ${room.name}`,
    })),
)
const unitOptions = computed(() =>
  units.value.map((unit) => ({
    value: unit.serial,
    label: `${unit.name}（${unit.serial}）`,
  })),
)
const serialOptions = computed(() => [
  { value: '', label: '不指定单机' },
  ...unitOptions.value,
])
const batchOptions = computed(() => {
  const choices = [
    { value: '', label: '使用当前批次（常规校验）' },
    ...batches.value.map((batch) => ({
      value: batch.id,
      label: `${formatDay(batch.window_start)} – ${formatDay(batch.window_end)} · ${batch.episode_count} 条${batch.is_current ? '（当前）' : ''}`,
    })),
  ]
  if (batchId.value && !choices.some(({ value }) => value === batchId.value)) {
    choices.push({
      value: batchId.value,
      label: `未列出的已选批次 · ${batchId.value}`,
    })
  }
  return choices
})
const hasRunningSet = computed(() => {
  const value = props.config['running_set']
  return Array.isArray(value) && value.length > 0
})
const fields = computed(() =>
  props.fields.map((field): FormField => {
    if (field.key === 'room_id' && roomOptions.value.length > 0) {
      return { ...field, widget: 'select', options: roomOptions.value }
    }
    if (field.key === 'serial' && units.value.length > 0) {
      return { ...field, widget: 'select', options: serialOptions.value }
    }
    if (field.key === 'precomputed_batch_id') {
      return { ...field, widget: 'select', options: batchOptions.value }
    }
    if (field.key === 'running_set') {
      return {
        ...field,
        widget: 'multi-select',
        options: unitOptions.value,
        minItems: hasRunningSet.value ? (field.minItems ?? 2) : null,
      }
    }
    return field
  }),
)

/** 加载有权查看的空调房间列表。 */
function loadRooms(): void {
  roomError.value = false
  void roomRequest.run(listCatalogRooms, {
    ok: (items) => (rooms.value = items),
    fail: () => (roomError.value = true),
    settled: () => undefined,
  })
}

/**
 * 加载指定房间下的空调机组列表。
 * @param id 房间标识
 */
function loadUnits(id: string): void {
  unitRequest.cancel()
  units.value = []
  unitError.value = false
  if (!id) return
  void unitRequest.run((signal) => listRoomUnits(id, signal), {
    ok: (items) => (units.value = items),
    fail: () => (unitError.value = true),
    settled: () => undefined,
  })
}

/**
 * 加载指定房间下可用的开关机事件批次列表。
 * @param id 房间标识
 * @param hasField 是否包含批次配置项
 * @param isShutdown 是否读取关机事件批次
 */
function loadBatches(id: string, hasField: boolean, isShutdown: boolean): void {
  batchRequest.cancel()
  batches.value = []
  batchError.value = false
  if (!id || !hasField) return
  const fetchBatches = isShutdown
    ? hvac.getShutdownBatches
    : hvac.getStartupBatches
  void batchRequest.run(
    (signal) => fetchBatches(id, { includeSourceRange: false, signal }),
    {
      ok: ({ items }) => {
        batches.value = items.filter(
          (item) => item.status === 'ready' && item.episode_count > 0,
        )
      },
      fail: () => (batchError.value = true),
      settled: () => undefined,
    },
  )
}

watch(roomId, loadUnits, { immediate: true })
watch(
  [roomId, hasBatchField, () => props.operatorCode === 'hvac_shutdown_source'],
  ([id, hasField, isShutdown]) => loadBatches(id, hasField, isShutdown),
  { immediate: true },
)
watch(
  () => props.fields.some((field) => field.key === 'room_id'),
  (hasRoomField) => {
    if (hasRoomField) loadRooms()
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  roomRequest.cancel()
  unitRequest.cancel()
  batchRequest.cancel()
})

/**
 * 更新运行机组集合并清理互斥的单机选择。
 * @param value 选中的机组序列号集合
 */
function changeRunningSet(value: unknown): void {
  const group = Array.isArray(value) && value.length > 0 ? value : null
  if (group && props.config['serial']) emit('change', 'serial', null)
  emit('change', 'running_set', group)
}

/** 清空依赖房间的单机、机组集合与批次选择。 */
function resetRunningScope(): void {
  if (props.config['serial']) emit('change', 'serial', null)
  if (hasRunningSet.value) emit('change', 'running_set', null)
  if (batchId.value) emit('change', 'precomputed_batch_id', null)
}

/**
 * 在切换为不兼容的目标时重置输入模式。
 * @param key 变更字段键名
 * @param value 新的字段取值
 */
function resetIncompatibleMode(key: string, value: unknown): void {
  if (
    key === 'target' &&
    value === 'hold_minutes' &&
    props.config['input_mode'] === 'trend_5m'
  )
    emit('change', 'input_mode', 'snapshot')
}

/**
 * 处理表单项变更并联动重置受影响的关联配置。
 * @param key 变更字段键名
 * @param value 新的字段取值
 */
function change(key: string, value: unknown): void {
  resetIncompatibleMode(key, value)
  if (key === 'running_set') {
    changeRunningSet(value)
    return
  }
  if (key === 'serial') {
    if (value && hasRunningSet.value) emit('change', 'running_set', null)
    emit('change', key, value === '' ? null : value)
    return
  }
  if (['until', 'precomputed_batch_id'].includes(key)) {
    emit('change', key, value === '' ? null : value)
    return
  }
  if (key === 'room_id' && value !== roomId.value) resetRunningScope()
  emit('change', key, value)
}
</script>

<template>
  <DtNotice v-if="roomError" intent="warning"
    >暂时无法读取有权查看的空调房间</DtNotice
  >
  <DtNotice v-else-if="unitError" intent="warning"
    >暂时无法读取该房间的空调机组</DtNotice
  >
  <DtNotice v-else-if="batchError" intent="warning"
    >暂时无法读取该房间的已算事件批次</DtNotice
  >
  <ConfigForm
    :fields="fields"
    :options="props.options"
    :config="props.config"
    :is-readonly="props.isReadonly"
    @change="change"
    @status="emit('status', $event)"
  />
</template>
