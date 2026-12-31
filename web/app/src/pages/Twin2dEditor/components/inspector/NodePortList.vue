<script setup lang="ts">
/**
 * @fileoverview 节点引脚配置面板，支持追加节点级引脚及覆盖样式定义引脚。
 */
import {
  TWIN_2D_PORT_AT_KINDS,
  TWIN_2D_PORT_DIRS,
  TWIN_2D_PORT_SIDES,
} from '@dt/twin2d'
import type {
  Twin2dPort,
  Twin2dPortAtKind,
  Twin2dPortDir,
  Twin2dPortSide,
} from '@dt/twin2d'
import {
  DtButton,
  DtCheckbox,
  DtEmpty,
  DtInput,
  DtNumberInput,
  DtSelect,
} from '@dt/ui'
import { computed } from 'vue'

import { freshTwin2dId } from '../../scripts/nodeOps'
import { TWIN_2D_UNIT_RANGE } from '../../scripts/inspectorFields'

const props = defineProps<{
  /** 节点级端口列表。 */
  modelValue: readonly Twin2dPort[]
  /** 节点所属样式的端口列表。 */
  stylePorts: readonly Twin2dPort[]
}>()

const emit = defineEmits<{
  /** 产出更新后的端口列表与连续输入分段标识。 */
  update: [readonly Twin2dPort[], string | null]
  /** 通知结束当前连续输入分段。 */
  blur: []
}>()

// 新建引脚标识前缀
const PORT_PREFIX = 'port'

// 盒内坐标模式的默认位置
const XY_DEFAULT = { x: 0.5, y: 0.5 }

// 连线方向标签映射
const DIR_LABELS: Readonly<Record<Twin2dPortDir, string>> = {
  in: '入线',
  out: '出线',
  both: '双向',
  passive: '无向',
}

// 出线朝向标签映射
const SIDE_LABELS: Readonly<Record<Twin2dPortSide, string>> = {
  top: '朝上',
  right: '朝右',
  bottom: '朝下',
  left: '朝左',
  auto: '自动（按落点解析）',
}

// 落点类型标签映射
const AT_LABELS: Readonly<Record<Twin2dPortAtKind, string>> = {
  perim: '沿周长',
  xy: '盒内坐标',
}

// 连线方向下拉选项
const DIR_OPTIONS = TWIN_2D_PORT_DIRS.map((value) => ({
  value,
  label: DIR_LABELS[value],
}))

// 出线朝向下拉选项
const SIDE_OPTIONS = TWIN_2D_PORT_SIDES.map((value) => ({
  value,
  label: SIDE_LABELS[value],
}))

// 落点类型下拉选项
const AT_OPTIONS = TWIN_2D_PORT_AT_KINDS.map((value) => ({
  value,
  label: AT_LABELS[value],
}))

/** 样式中尚未被覆盖的引脚选项。 */
const overridable = computed(() =>
  props.stylePorts
    .filter((port) => !props.modelValue.some((own) => own.id === port.id))
    .map((port) => ({
      value: port.id,
      label: port.name === '' ? port.id : `${port.name} · ${port.id}`,
    })),
)

/**
 * 判断指定引脚是否覆盖了样式中的同名引脚。
 * @param id 引脚标识
 */
function isOverride(id: string): boolean {
  return props.stylePorts.some((port) => port.id === id)
}

/** 引脚列表展示行数据结构。 */
interface PortRow {
  port: Twin2dPort
  /** 沿周长位置参数。 */
  perim: number | null
  /** 盒内坐标位置参数。 */
  xy: { x: number; y: number } | null
}

const rows = computed<readonly PortRow[]>(() =>
  props.modelValue.map((port) => ({
    port,
    perim: port.at.kind === 'perim' ? port.at.t : null,
    xy: port.at.kind === 'xy' ? { x: port.at.x, y: port.at.y } : null,
  })),
)

/**
 * 更新指定引脚的配置字段。
 * @param id 引脚标识
 * @param patch 要更新的引脚字段
 * @param mergeKey 连续输入分段标识，一次性修改为 null
 */
function patchPort(
  id: string,
  patch: Partial<Omit<Twin2dPort, 'id'>>,
  mergeKey: string | null,
): void {
  emit(
    'update',
    props.modelValue.map((port) =>
      port.id === id ? { ...port, ...patch } : port,
    ),
    mergeKey,
  )
}

/**
 * 切换引脚连线方向。
 * @param id 引脚标识
 * @param value 目标方向取值
 */
function setDir(id: string, value: string): void {
  const dir = TWIN_2D_PORT_DIRS.find((item) => item === value)
  if (dir !== undefined) patchPort(id, { dir }, null)
}

/**
 * 切换引脚出线朝向。
 * @param id 引脚标识
 * @param value 目标朝向取值
 */
function setSide(id: string, value: string): void {
  const side = TWIN_2D_PORT_SIDES.find((item) => item === value)
  if (side !== undefined) patchPort(id, { side }, null)
}

/**
 * 切换引脚落点定位方式。
 * @param id 引脚标识
 * @param kind 目标定位方式
 */
function setAtKind(id: string, kind: string): void {
  if (kind === 'xy') patchPort(id, { at: { kind, ...XY_DEFAULT } }, null)
  else if (kind === 'perim') patchPort(id, { at: { kind, t: 0 } }, null)
}

/**
 * 更新沿周长定位的引脚位置。
 * @param id 引脚标识
 * @param t 周长位置参数
 */
function setPerim(id: string, t: number): void {
  patchPort(id, { at: { kind: 'perim', t } }, `port-at:${id}`)
}

/**
 * 更新盒内坐标定位的引脚位置。
 * @param id 引脚标识
 * @param at 当前坐标值
 * @param axis 要更新的坐标轴
 * @param value 新的坐标值
 */
function setXy(
  id: string,
  at: { x: number; y: number },
  axis: 'x' | 'y',
  value: number,
): void {
  patchPort(
    id,
    {
      at: {
        kind: 'xy',
        x: axis === 'x' ? value : at.x,
        y: axis === 'y' ? value : at.y,
      },
    },
    `port-at:${id}`,
  )
}

/** 追加一个新的节点级引脚。 */
function addPort(): void {
  const id = freshTwin2dId(
    PORT_PREFIX,
    new Set(props.modelValue.map((port) => port.id)),
  )
  const port: Twin2dPort = {
    id,
    name: '',
    at: { kind: 'perim', t: 0 },
    dir: 'both',
    side: 'auto',
    showName: false,
    marker: null,
  }
  emit('update', [...props.modelValue, port], null)
}

/**
 * 从样式中复制指定引脚以添加节点级覆盖。
 * @param id 样式引脚标识
 */
function overridePort(id: string): void {
  const port = props.stylePorts.find((item) => item.id === id)
  if (port === undefined) return
  emit('update', [...props.modelValue, { ...port }], null)
}

/**
 * 删除指定节点级引脚。
 * @param id 引脚标识
 */
function removePort(id: string): void {
  emit(
    'update',
    props.modelValue.filter((port) => port.id !== id),
    null,
  )
}
</script>

<template>
  <div class="flex flex-col gap-1.5" @focusout="emit('blur')">
    <DtEmpty
      v-if="modelValue.length === 0"
      size="inline"
      class="flex-wrap"
      title="没有节点级引脚"
      hint="连线默认使用样式定义的引脚。若只需调整当前节点的引脚位置，请先添加引脚覆盖。"
      data-test="port-empty"
    />

    <div
      v-for="row in rows"
      :key="row.port.id"
      class="flex flex-col gap-1.5 rounded border border-border-subtle bg-surface-sunken p-2"
      :data-test="`port-row-${row.port.id}`"
    >
      <div class="flex items-center gap-1">
        <span class="min-w-0 flex-1 truncate text-xs text-text-secondary">
          {{ row.port.id }}
          <template v-if="isOverride(row.port.id)">· 覆盖样式引脚</template>
        </span>
        <DtButton
          size="xs"
          variant="ghost"
          intent="danger"
          icon="trash"
          aria-label="删除引脚"
          title="删除引脚"
          :data-test="`port-remove-${row.port.id}`"
          @click="removePort(row.port.id)"
        />
      </div>

      <DtInput
        :model-value="row.port.name"
        label="引脚名"
        size="sm"
        placeholder="1 / A / GND"
        :data-test="`port-name-${row.port.id}`"
        @update:model-value="
          patchPort(row.port.id, { name: $event }, `port-name:${row.port.id}`)
        "
      />

      <div class="grid grid-cols-2 gap-1.5">
        <DtSelect
          :model-value="row.port.dir"
          :options="DIR_OPTIONS"
          label="方向"
          size="sm"
          :data-test="`port-dir-${row.port.id}`"
          @update:model-value="setDir(row.port.id, $event)"
        />
        <DtSelect
          :model-value="row.port.side"
          :options="SIDE_OPTIONS"
          label="出线朝向"
          size="sm"
          :data-test="`port-side-${row.port.id}`"
          @update:model-value="setSide(row.port.id, $event)"
        />
      </div>

      <DtSelect
        :model-value="row.port.at.kind"
        :options="AT_OPTIONS"
        label="落点"
        size="sm"
        :data-test="`port-at-kind-${row.port.id}`"
        @update:model-value="setAtKind(row.port.id, $event)"
      />

      <DtNumberInput
        v-if="row.perim !== null"
        :model-value="row.perim"
        :range="TWIN_2D_UNIT_RANGE"
        label="周长位置"
        size="sm"
        :steppers="false"
        :data-test="`port-t-${row.port.id}`"
        @update:model-value="setPerim(row.port.id, $event ?? 0)"
      />

      <div v-if="row.xy !== null" class="grid grid-cols-2 gap-1.5">
        <DtNumberInput
          :model-value="row.xy.x"
          :range="TWIN_2D_UNIT_RANGE"
          label="横向"
          size="sm"
          :steppers="false"
          :data-test="`port-x-${row.port.id}`"
          @update:model-value="setXy(row.port.id, row.xy, 'x', $event ?? 0)"
        />
        <DtNumberInput
          :model-value="row.xy.y"
          :range="TWIN_2D_UNIT_RANGE"
          label="纵向"
          size="sm"
          :steppers="false"
          :data-test="`port-y-${row.port.id}`"
          @update:model-value="setXy(row.port.id, row.xy, 'y', $event ?? 0)"
        />
      </div>

      <DtCheckbox
        :model-value="row.port.showName"
        label="在图上显示引脚名"
        :data-test="`port-show-name-${row.port.id}`"
        @update:model-value="patchPort(row.port.id, { showName: $event }, null)"
      />
    </div>

    <DtSelect
      v-if="overridable.length > 0"
      model-value=""
      :options="overridable"
      :display="{ placeholder: '覆盖样式中的引脚…' }"
      size="sm"
      aria-label="选择要覆盖的引脚"
      data-test="port-override"
      @update:model-value="overridePort"
    />

    <DtButton
      size="sm"
      variant="soft"
      intent="neutral"
      icon="plus"
      block
      data-test="port-add"
      @click="addPort"
    >
      追加一个引脚
    </DtButton>
  </div>
</template>
