<script setup lang="ts">
/** @fileoverview 端口列表编辑表单，支持端口增删、标识编辑、方向与落点设置及引脚符号配置。 */
import {
  TWIN_2D_PORT_AT_KINDS,
  TWIN_2D_PORT_DIRS,
  TWIN_2D_PORT_SIDES,
} from '@dt/twin2d'
import type {
  Twin2dPinMarker,
  Twin2dPort,
  Twin2dPortAtKind,
  Twin2dPortDir,
  Twin2dPortSide,
  Twin2dShape,
  Twin2dStrokePass,
} from '@dt/twin2d'
import {
  DtHelpTip,
  DtButton,
  DtCheckbox,
  DtEmpty,
  DtInput,
  DtNumberInput,
  DtSelect,
} from '@dt/ui'
import { computed, ref, watch } from 'vue'

import { TWIN_2D_UNIT_RANGE } from '../../scripts/inspectorFields'
import { freshTwin2dId } from '../../scripts/nodeOps'
import { useKeyDrafts } from '../../scripts/useKeyDrafts'
import PinMarkerField from './PinMarkerField.vue'

const props = defineProps<{
  modelValue: readonly Twin2dPort[]
  /** 各引脚 ID 当前被连线引用的数量。 */
  usage?: Readonly<Record<string, number>>
  /** 其它已占用的引脚 ID，用于重名校验。 */
  reservedIds?: readonly string[]
  /** 是否隐藏底部新增按钮。 */
  hideAdd?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [readonly Twin2dPort[]]
  blur: []
}>()

const PORT_PREFIX = 'port' // 新建引脚 ID 前缀

const INHERITED_COLOR = 'currentColor' // 默认继承当前前景色

const PIN_LENGTH = 8 // 新建引脚符号默认长度

const XY_DEFAULT = { x: 0.5, y: 0.5 } // 盒内坐标默认落点

// 引脚方向显示文案
const DIR_LABELS: Readonly<Record<Twin2dPortDir, string>> = {
  in: '入线',
  out: '出线',
  both: '双向',
  passive: '无向',
}

// 出线朝向显示文案
const SIDE_LABELS: Readonly<Record<Twin2dPortSide, string>> = {
  top: '朝上',
  right: '朝右',
  bottom: '朝下',
  left: '朝左',
  auto: '自动（按落点解析）',
}

// 落点类型显示文案
const AT_LABELS: Readonly<Record<Twin2dPortAtKind, string>> = {
  perim: '沿周长',
  xy: '盒内坐标',
}

// 引脚方向下拉选项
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

/** 端口列表项视图数据。 */
interface Twin2dPortRow {
  port: Twin2dPort
  perim: number | null
  xy: { x: number; y: number } | null
  marker: Twin2dPinMarker | null
}

// 引脚 ID 校验失败提示
const ID_MESSAGES = {
  empty: '引脚 id 不能为空：没有 id 的引脚挂不上连线',
  taken: '引脚 ID 已被占用。若存在重复 ID，仅保留首个引脚。',
}

const focused = ref(false)

const drafts = useKeyDrafts(
  () => [
    ...props.modelValue.map((port) => port.id),
    ...(props.reservedIds ?? []),
  ],
  ID_MESSAGES,
)

const rows = computed<readonly Twin2dPortRow[]>(() =>
  props.modelValue.map((port) => ({
    port,
    perim: port.at.kind === 'perim' ? port.at.t : null,
    xy: port.at.kind === 'xy' ? { x: port.at.x, y: port.at.y } : null,
    marker: port.marker,
  })),
)

watch(
  () => props.modelValue,
  () => {
    if (!focused.value) drafts.reset()
  },
)

/** 标记控件进入聚焦编辑状态。 */
function onFocusIn(): void {
  focused.value = true
}

/** 结束聚焦编辑状态并触发失焦事件。 */
function onFocusOut(): void {
  focused.value = false
  emit('blur')
}

/**
 * 输出更新后的端口列表。
 * @param next 新端口列表
 */
function write(next: readonly Twin2dPort[]): void {
  emit('update:modelValue', next)
}

/**
 * 更新指定端口的字段。
 * @param id 端口 ID
 * @param patch 待更新的端口字段
 */
function patchPort(id: string, patch: Partial<Omit<Twin2dPort, 'id'>>): void {
  write(
    props.modelValue.map((port) =>
      port.id === id ? { ...port, ...patch } : port,
    ),
  )
}

/**
 * 获取修改端口 ID 的影响提示文案。
 * @param id 端口 ID
 */
function idHint(id: string): string {
  const count = props.usage?.[id]
  if (count === undefined) return '连线按 ID 引用引脚，请谨慎修改。'
  if (count === 0) return '当前引脚暂无连线引用。'
  return `修改 ID 后，现有 ${count} 条连线将失去该端点。`
}

/**
 * 提交指定端口的 ID 重命名。
 * @param id 原端口 ID
 */
function commitId(id: string): void {
  const next = drafts.commit(id)
  if (next === null) return
  write(
    props.modelValue.map((port) =>
      port.id === id ? { ...port, id: next } : port,
    ),
  )
}

/**
 * 更新指定端口的方向。
 * @param id 端口 ID
 * @param next 目标方向
 */
function writeDir(id: string, next: string): void {
  const dir = TWIN_2D_PORT_DIRS.find((item) => item === next)
  if (dir !== undefined) patchPort(id, { dir })
}

/**
 * 更新指定端口的出线朝向。
 * @param id 端口 ID
 * @param next 目标朝向
 */
function writeSide(id: string, next: string): void {
  const side = TWIN_2D_PORT_SIDES.find((item) => item === next)
  if (side !== undefined) patchPort(id, { side })
}

/**
 * 切换指定端口的落点类型。
 * @param id 端口 ID
 * @param next 目标落点类型
 */
function writeAtKind(id: string, next: string): void {
  if (next === 'xy') patchPort(id, { at: { kind: 'xy', ...XY_DEFAULT } })
  else if (next === 'perim') patchPort(id, { at: { kind: 'perim', t: 0 } })
}

/**
 * 更新盒内坐标落点的单轴取值。
 * @param id 端口 ID
 * @param at 当前盒内坐标
 * @param axis 目标坐标轴
 * @param value 新坐标值
 */
function writeXy(
  id: string,
  at: { x: number; y: number },
  axis: 'x' | 'y',
  value: number,
): void {
  patchPort(id, {
    at: {
      kind: 'xy',
      x: axis === 'x' ? value : at.x,
      y: axis === 'y' ? value : at.y,
    },
  })
}

/** 创建默认引脚符号配置。 */
function newMarker(): Twin2dPinMarker {
  const stroke: Twin2dStrokePass = {
    id: 'stroke-0',
    width: 2,
    color: INHERITED_COLOR,
    dash: [],
    cap: 'butt',
    join: 'miter',
    opacity: 1,
    nonScaling: false,
  }
  const shape: Twin2dShape = { kind: 'line', x1: 0, y1: 0.5, x2: 1, y2: 0.5 }
  return {
    shape,
    strokes: [stroke],
    fill: { kind: 'none' },
    length: PIN_LENGTH,
  }
}

/**
 * 开关指定端口的引脚符号。
 * @param id 端口 ID
 * @param on 是否启用引脚符号
 */
function toggleMarker(id: string, on: boolean): void {
  patchPort(id, { marker: on ? newMarker() : null })
}

/** 新增一个默认端口。 */
function addPort(): void {
  const taken = new Set(props.modelValue.map((port) => port.id))
  write([
    ...props.modelValue,
    {
      id: freshTwin2dId(PORT_PREFIX, taken),
      name: '',
      at: { kind: 'perim', t: 0 },
      dir: 'both',
      side: 'auto',
      showName: false,
      marker: null,
    },
  ])
}

/**
 * 删除指定端口。
 * @param id 端口 ID
 */
function removePort(id: string): void {
  write(props.modelValue.filter((port) => port.id !== id))
}
</script>

<template>
  <div
    class="flex flex-col gap-1.5"
    @focusin="onFocusIn"
    @focusout="onFocusOut"
  >
    <DtEmpty
      v-if="modelValue.length === 0"
      size="inline"
      title="暂无引脚"
      hint="引脚用于指定连线端点。未配置引脚时，连线连接到节点中心。"
      data-test="port-empty"
    />

    <div
      v-for="row in rows"
      :key="row.port.id"
      class="flex flex-col gap-1.5 rounded border border-border-subtle bg-surface-sunken p-2"
      :data-test="`port-row-${row.port.id}`"
    >
      <div class="flex items-end gap-1" @focusout="commitId(row.port.id)">
        <DtInput
          class="min-w-0 flex-1"
          :model-value="drafts.textOf(row.port.id)"
          label="引脚 ID"
          size="sm"
          :hint="idHint(row.port.id)"
          :error="drafts.errorOf(row.port.id)"
          :data-test="`port-id-${row.port.id}`"
          @update:model-value="drafts.edit(row.port.id, $event)"
        >
          <template #actions>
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
          </template>
        </DtInput>
      </div>

      <DtInput
        :model-value="row.port.name"
        label="引脚名"
        placeholder="1 / A / GND"
        size="sm"
        :data-test="`port-name-${row.port.id}`"
        @update:model-value="patchPort(row.port.id, { name: $event })"
      />

      <div class="grid grid-cols-2 gap-1.5">
        <DtSelect
          :model-value="row.port.dir"
          :options="DIR_OPTIONS"
          label="方向"
          size="sm"
          :data-test="`port-dir-${row.port.id}`"
          @update:model-value="writeDir(row.port.id, $event)"
        />
        <DtSelect
          :model-value="row.port.side"
          :options="SIDE_OPTIONS"
          label="出线朝向"
          size="sm"
          :data-test="`port-side-${row.port.id}`"
          @update:model-value="writeSide(row.port.id, $event)"
        />
      </div>

      <DtSelect
        :model-value="row.port.at.kind"
        :options="AT_OPTIONS"
        label="落点"
        size="sm"
        :data-test="`port-at-kind-${row.port.id}`"
        @update:model-value="writeAtKind(row.port.id, $event)"
      />

      <DtNumberInput
        v-if="row.perim !== null"
        :model-value="row.perim"
        :range="TWIN_2D_UNIT_RANGE"
        label="轮廓相对位置"
        size="sm"
        :steppers="false"
        :data-test="`port-t-${row.port.id}`"
        @update:model-value="
          patchPort(row.port.id, { at: { kind: 'perim', t: $event ?? 0 } })
        "
      >
        <template #label-extra
          ><DtHelpTip
            label="轮廓相对位置说明"
            text="按节点轮廓总长度的比例确定引脚位置。取值为 0 至 1，0.5 表示沿轮廓移动半个周长。"
        /></template>
      </DtNumberInput>

      <div v-if="row.xy !== null" class="grid grid-cols-2 gap-1.5">
        <DtNumberInput
          :model-value="row.xy.x"
          :range="TWIN_2D_UNIT_RANGE"
          label="横向"
          size="sm"
          :steppers="false"
          :data-test="`port-x-${row.port.id}`"
          @update:model-value="writeXy(row.port.id, row.xy, 'x', $event ?? 0)"
        />
        <DtNumberInput
          :model-value="row.xy.y"
          :range="TWIN_2D_UNIT_RANGE"
          label="纵向"
          size="sm"
          :steppers="false"
          :data-test="`port-y-${row.port.id}`"
          @update:model-value="writeXy(row.port.id, row.xy, 'y', $event ?? 0)"
        />
      </div>

      <DtCheckbox
        :model-value="row.port.showName"
        label="在图上显示引脚名"
        :data-test="`port-show-name-${row.port.id}`"
        @update:model-value="patchPort(row.port.id, { showName: $event })"
      />

      <DtCheckbox
        :model-value="row.marker !== null"
        label="画引脚符号（短横线 / 小圆点）"
        :data-test="`port-marker-${row.port.id}`"
        @update:model-value="toggleMarker(row.port.id, $event)"
      />

      <PinMarkerField
        v-if="row.marker !== null"
        :model-value="row.marker"
        @update:model-value="patchPort(row.port.id, { marker: $event })"
        @blur="emit('blur')"
      />
    </div>

    <DtButton
      v-if="hideAdd !== true"
      size="sm"
      variant="soft"
      intent="neutral"
      icon="plus"
      block
      data-test="port-add"
      @click="addPort"
    >
      新增一个引脚
    </DtButton>
  </div>
</template>
