<script setup lang="ts">
/**
 * @fileoverview 节点传感器配置面板，支持启停预置传感器并调整其显示位置。
 */
import {
  TWIN_2D_SENSOR_DEFAULT_AT,
  TWIN_2D_SENSOR_DEFS,
  twin2dSensorIdPrefix,
  twin2dSensorSlot,
  twin2dShippedSensorPill,
} from '@dt/twin2d'
import type {
  Twin2dPlacement,
  Twin2dPrim,
  Twin2dSensorDef,
  Twin2dSlot,
} from '@dt/twin2d'
import { DtCheckbox } from '@dt/ui'
import { computed } from 'vue'

import PlacementField from '../fields/PlacementField.vue'

const props = defineProps<{
  /** 节点级追加图元列表。 */
  layers: readonly Twin2dPrim[]
  /** 节点级追加槽位列表。 */
  slots: readonly Twin2dSlot[]
}>()

const emit = defineEmits<{
  /** 产出更新后的图元、槽位与连续输入分段标识。 */
  update: [readonly Twin2dPrim[], readonly Twin2dSlot[], string | null]
  /** 通知结束当前连续输入分段。 */
  blur: []
}>()

/**
 * 获取指定传感器对应的图元标识。
 * @param def 传感器定义
 */
function pillIdOf(def: Twin2dSensorDef): string {
  return `${twin2dSensorIdPrefix(def)}-pill`
}

/** 传感器配置行数据结构。 */
interface SensorRow {
  def: Twin2dSensorDef
  /** 对应的传感器图元，未启用时为 null。 */
  prim: Twin2dPrim | null
  at: Twin2dPlacement
}

const rows = computed<readonly SensorRow[]>(() =>
  TWIN_2D_SENSOR_DEFS.map((def) => {
    const prim = props.layers.find((item) => item.id === pillIdOf(def)) ?? null
    return { def, prim, at: prim?.at ?? TWIN_2D_SENSOR_DEFAULT_AT }
  }),
)

/**
 * 添加指定传感器及其读数槽位。
 * @param def 传感器定义
 */
function add(def: Twin2dSensorDef): void {
  const pill = twin2dShippedSensorPill(
    def,
    TWIN_2D_SENSOR_DEFAULT_AT,
    twin2dSensorIdPrefix(def),
  )
  const slots = props.slots.some((slot) => slot.key === def.slotKey)
    ? props.slots
    : [...props.slots, twin2dSensorSlot(def)]
  emit('update', [...props.layers, pill], slots, null)
}

/**
 * 移除指定传感器及其读数槽位。
 * @param def 传感器定义
 */
function remove(def: Twin2dSensorDef): void {
  const pillId = pillIdOf(def)
  emit(
    'update',
    props.layers.filter((item) => item.id !== pillId),
    props.slots.filter((slot) => slot.key !== def.slotKey),
    null,
  )
}

/**
 * 切换指定传感器的启用状态。
 * @param def 传感器定义
 * @param on 是否启用
 */
function toggle(def: Twin2dSensorDef, on: boolean): void {
  if (on) add(def)
  else remove(def)
}

/**
 * 更新指定传感器的显示位置。
 * @param def 传感器定义
 * @param at 新的定位配置
 */
function moveTo(def: Twin2dSensorDef, at: Twin2dPlacement): void {
  const pillId = pillIdOf(def)
  emit(
    'update',
    props.layers.map((item) => (item.id === pillId ? { ...item, at } : item)),
    props.slots,
    `sensor-at:${def.id}`,
  )
}
</script>

<template>
  <div class="flex flex-col gap-1.5" @focusout="emit('blur')">
    <div
      v-for="row in rows"
      :key="row.def.id"
      class="flex flex-col gap-1.5 rounded border border-border-subtle bg-surface-sunken p-2"
      :data-test="`sensor-row-${row.def.id}`"
    >
      <DtCheckbox
        :model-value="row.prim !== null"
        :label="`${row.def.id} · ${row.def.label}`"
        :data-test="`sensor-toggle-${row.def.id}`"
        @update:model-value="toggle(row.def, $event)"
      />
      <p class="text-2xs text-text-disabled">
        读数槽位 {{ row.def.slotKey }} · 单位 {{ row.def.unit }}
      </p>
      <PlacementField
        v-if="row.prim !== null"
        :model-value="row.at"
        :data-test="`sensor-at-${row.def.id}`"
        @update:model-value="moveTo(row.def, $event)"
      />
    </div>
  </div>
</template>
