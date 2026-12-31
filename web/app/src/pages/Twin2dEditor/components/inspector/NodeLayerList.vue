<script setup lang="ts">
/**
 * @fileoverview 节点图元覆盖面板，用于管理节点级追加图元与样式图元属性覆盖。
 */
import { TWIN_2D_SENSOR_DEFS, twin2dSensorIdPrefix } from '@dt/twin2d'
import type { Twin2dPlacement, Twin2dPrim, Twin2dPrimPatch } from '@dt/twin2d'
import { DtButton, DtEmpty, DtNumberInput, DtSelect } from '@dt/ui'
import { computed } from 'vue'

import { TWIN_2D_UNIT_RANGE } from '../../scripts/inspectorFields'
import {
  TWIN_2D_PRIM_KIND_LABELS,
  twin2dPatchOptions,
} from '../../scripts/primTreeRows'
import PlacementField from '../fields/PlacementField.vue'

const props = defineProps<{
  /** 节点级追加图元列表。 */
  layers: readonly Twin2dPrim[]
  /** 节点级图元覆盖补丁表。 */
  patch: Readonly<Record<string, Twin2dPrimPatch>>
  /** 当前节点样式的图元列表。 */
  stylePrims: readonly Twin2dPrim[]
}>()

const emit = defineEmits<{
  /** 产出更新后的追加图元、覆盖补丁及分段标识。 */
  update: [
    readonly Twin2dPrim[],
    Readonly<Record<string, Twin2dPrimPatch>>,
    string | null,
  ]
  /** 通知结束当前连续输入分段。 */
  blur: []
}>()

// 传感器药丸对应的图元标识集合
const SENSOR_PILL_IDS: ReadonlySet<string> = new Set(
  TWIN_2D_SENSOR_DEFS.map((def) => `${twin2dSensorIdPrefix(def)}-pill`),
)

// 图元显示覆盖下拉选项
const SHOW_OPTIONS = [
  { value: '', label: '不覆盖' },
  { value: 'show', label: '强制显示' },
  { value: 'hide', label: '强制隐藏' },
]

/** 可在当前面板展示的追加图元列表。 */
const rows = computed(() =>
  props.layers.filter((prim) => !SENSOR_PILL_IDS.has(prim.id)),
)

const patchRows = computed(() =>
  Object.entries(props.patch).map(([primId, value]) => ({
    primId,
    patch: value,
    hidden: value.hidden === undefined ? '' : value.hidden ? 'hide' : 'show',
    opacity: value.opacity,
  })),
)

/** 样式中尚未添加覆盖的图元选项。 */
const patchable = computed(() =>
  twin2dPatchOptions(props.stylePrims, props.patch),
)

/**
 * 提交更新后的追加图元列表。
 * @param layers 新的追加图元列表
 * @param mergeKey 连续输入分段标识，一次性修改为 null
 */
function writeLayers(
  layers: readonly Twin2dPrim[],
  mergeKey: string | null,
): void {
  emit('update', layers, props.patch, mergeKey)
}

/**
 * 提交更新后的图元覆盖补丁表。
 * @param patch 新的覆盖补丁表
 * @param mergeKey 连续输入分段标识，一次性修改为 null
 */
function writePatch(
  patch: Readonly<Record<string, Twin2dPrimPatch>>,
  mergeKey: string | null,
): void {
  emit('update', props.layers, patch, mergeKey)
}

/**
 * 更新指定追加图元的定位。
 * @param id 图元标识
 * @param at 新的定位配置
 */
function setLayerAt(id: string, at: Twin2dPlacement): void {
  writeLayers(
    props.layers.map((prim) => (prim.id === id ? { ...prim, at } : prim)),
    `layer-at:${id}`,
  )
}

/**
 * 更新指定追加图元的不透明度。
 * @param id 图元标识
 * @param opacity 不透明度数值
 */
function setLayerOpacity(id: string, opacity: number): void {
  writeLayers(
    props.layers.map((prim) => (prim.id === id ? { ...prim, opacity } : prim)),
    `layer-opacity:${id}`,
  )
}

/**
 * 删除指定追加图元。
 * @param id 图元标识
 */
function removeLayer(id: string): void {
  writeLayers(
    props.layers.filter((prim) => prim.id !== id),
    null,
  )
}

/**
 * 为指定样式图元新增空覆盖条目。
 * @param primId 样式图元标识
 */
function addPatch(primId: string): void {
  if (props.patch[primId] !== undefined) return
  writePatch({ ...props.patch, [primId]: {} }, null)
}

/**
 * 移除指定图元的全部覆盖配置。
 * @param primId 目标图元标识
 */
function clearPatch(primId: string): void {
  const kept = new Map(
    Object.entries(props.patch).filter(([key]) => key !== primId),
  )
  writePatch(Object.fromEntries(kept), null)
}

/**
 * 移除单个覆盖补丁中的指定字段。
 * @param patch 当前图元覆盖补丁
 * @param key 要移除的字段名
 */
function withoutOne(
  patch: Twin2dPrimPatch,
  key: 'hidden' | 'opacity',
): Twin2dPrimPatch {
  const next = { ...patch }
  delete next[key]
  return next
}

/**
 * 更新单个图元的覆盖补丁。
 * @param primId 目标图元标识
 * @param next 新的覆盖补丁内容
 * @param mergeKey 连续输入分段标识，一次性修改为 null
 */
function writeOne(
  primId: string,
  next: Twin2dPrimPatch,
  mergeKey: string | null,
): void {
  writePatch({ ...props.patch, [primId]: next }, mergeKey)
}

/**
 * 更新指定图元的显示覆盖状态。
 * @param primId 目标图元标识
 * @param current 当前覆盖补丁
 * @param choice 显示选项取值
 */
function setPatchHidden(
  primId: string,
  current: Twin2dPrimPatch,
  choice: string,
): void {
  if (choice === '') {
    writeOne(primId, withoutOne(current, 'hidden'), null)
    return
  }
  writeOne(primId, { ...current, hidden: choice === 'hide' }, null)
}

/**
 * 更新或清除指定图元的不透明度覆盖。
 * @param primId 目标图元标识
 * @param current 当前覆盖补丁
 * @param opacity 不透明度数值，为空时取消覆盖
 */
function setPatchOpacity(
  primId: string,
  current: Twin2dPrimPatch,
  opacity: number | undefined,
): void {
  if (opacity === undefined) {
    writeOne(primId, withoutOne(current, 'opacity'), null)
    return
  }
  writeOne(primId, { ...current, opacity }, `patch-opacity:${primId}`)
}
</script>

<template>
  <div class="flex flex-col gap-2" @focusout="emit('blur')">
    <DtEmpty
      v-if="rows.length === 0"
      size="inline"
      class="flex-wrap"
      title="没有节点级追加图元"
      hint="传感器读数标签计入传感器图层。"
      data-test="layer-empty"
    />

    <div
      v-for="prim in rows"
      :key="prim.id"
      class="flex flex-col gap-1.5 rounded border border-border-subtle bg-surface-sunken p-2"
      :data-test="`layer-row-${prim.id}`"
    >
      <div class="flex items-center gap-1">
        <span class="min-w-0 flex-1 truncate text-xs text-text-secondary">
          {{ prim.id }} · {{ TWIN_2D_PRIM_KIND_LABELS[prim.kind] }}
        </span>
        <DtButton
          size="xs"
          variant="ghost"
          intent="danger"
          icon="trash"
          aria-label="删除图元"
          title="删除图元"
          :data-test="`layer-remove-${prim.id}`"
          @click="removeLayer(prim.id)"
        />
      </div>

      <PlacementField
        :model-value="prim.at"
        :data-test="`layer-at-${prim.id}`"
        @update:model-value="setLayerAt(prim.id, $event)"
      />

      <DtNumberInput
        :model-value="prim.opacity"
        :range="TWIN_2D_UNIT_RANGE"
        label="不透明度"
        size="sm"
        :steppers="false"
        :data-test="`layer-opacity-${prim.id}`"
        @update:model-value="setLayerOpacity(prim.id, $event ?? 1)"
      />
    </div>

    <div
      v-for="row in patchRows"
      :key="row.primId"
      class="flex flex-col gap-1.5 rounded border border-border-subtle bg-surface-sunken p-2"
      :data-test="`patch-row-${row.primId}`"
    >
      <div class="flex items-center gap-1">
        <span class="min-w-0 flex-1 truncate text-xs text-text-secondary">
          覆盖 {{ row.primId }}
        </span>
        <DtButton
          size="xs"
          variant="ghost"
          intent="danger"
          icon="trash"
          aria-label="移除属性覆盖"
          title="移除属性覆盖"
          :data-test="`patch-clear-${row.primId}`"
          @click="clearPatch(row.primId)"
        />
      </div>

      <DtSelect
        :model-value="row.hidden"
        :options="SHOW_OPTIONS"
        label="显示"
        size="sm"
        :data-test="`patch-hidden-${row.primId}`"
        @update:model-value="setPatchHidden(row.primId, row.patch, $event)"
      />

      <DtNumberInput
        :model-value="row.opacity"
        :range="TWIN_2D_UNIT_RANGE"
        label="不透明度"
        hint="留空时沿用样式中的值。"
        size="sm"
        :steppers="false"
        :data-test="`patch-opacity-${row.primId}`"
        @update:model-value="setPatchOpacity(row.primId, row.patch, $event)"
      />
    </div>

    <DtSelect
      v-if="patchable.length > 0"
      model-value=""
      :options="patchable"
      :display="{ placeholder: '覆盖样式中的图元…' }"
      size="sm"
      aria-label="选择要覆盖的图元"
      data-test="patch-add"
      @update:model-value="addPatch"
    />
  </div>
</template>
