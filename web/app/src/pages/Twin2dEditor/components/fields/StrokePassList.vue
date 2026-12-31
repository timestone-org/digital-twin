<script setup lang="ts">
/** @fileoverview 多遍描边编辑表单，支持描边层的增删、排序以及线宽、颜色、虚线与端点样式设置。 */
import { TWIN_2D_STROKE_CAPS, TWIN_2D_STROKE_JOINS } from '@dt/twin2d'
import type {
  Twin2dStrokeCap,
  Twin2dStrokeJoin,
  Twin2dStrokePass,
} from '@dt/twin2d'
import { DtButton, DtCheckbox, DtInput, DtNumberInput, DtSelect } from '@dt/ui'
import { ref, watch } from 'vue'

import { TWIN_2D_UNIT_RANGE } from '../../scripts/inspectorFields'
import { freshTwin2dId, orderList } from '../../scripts/nodeOps'
import ColorField from './ColorField.vue'

const props = defineProps<{
  modelValue: readonly Twin2dStrokePass[]
  /** 空列表时的提示说明。 */
  hint?: string
}>()

const emit = defineEmits<{
  'update:modelValue': [readonly Twin2dStrokePass[]]
  blur: []
}>()

const ROW_PREFIX = 'stroke' // 新建描边层 ID 前缀

const INHERITED_COLOR = 'currentColor' // 默认继承当前前景色

const DASH_SEP = /[\s,]+/ // 虚线段分隔符

const WIDTH_RANGE = { min: 0.1, step: 0.5 } // 线宽最小值与步长

// 新建描边层默认配置
const NEW_STROKE: Omit<Twin2dStrokePass, 'id'> = Object.freeze({
  width: 2,
  color: INHERITED_COLOR,
  dash: Object.freeze([]),
  cap: 'butt',
  join: 'miter',
  opacity: 1,
  nonScaling: false,
})

// 线端样式显示文案
const CAP_LABELS: Readonly<Record<Twin2dStrokeCap, string>> = {
  butt: '平头',
  round: '圆头',
  square: '方头',
}

// 折角样式显示文案
const JOIN_LABELS: Readonly<Record<Twin2dStrokeJoin, string>> = {
  miter: '尖角',
  round: '圆角',
  bevel: '斜切',
}

// 线端样式下拉选项
const CAP_OPTIONS = TWIN_2D_STROKE_CAPS.map((value) => ({
  value,
  label: CAP_LABELS[value],
}))

// 折角样式下拉选项
const JOIN_OPTIONS = TWIN_2D_STROKE_JOINS.map((value) => ({
  value,
  label: JOIN_LABELS[value],
}))

const drafts = ref<Record<string, string>>({})

const focused = ref(false)

/**
 * 将虚线数组格式化为文本。
 * @param dash 虚线段长度数组
 */
function dashText(dash: readonly number[]): string {
  return dash.join(' ')
}

/** 按当前描边列表同步虚线输入草稿。 */
function seed(): void {
  drafts.value = Object.fromEntries(
    props.modelValue.map((row) => [row.id, dashText(row.dash)]),
  )
}

watch(
  () => props.modelValue,
  () => {
    if (!focused.value) seed()
  },
  { immediate: true },
)

/** 标记控件进入聚焦编辑状态。 */
function onFocusIn(): void {
  focused.value = true
}

/** 结束聚焦编辑状态并触发失焦事件。 */
function onFocusOut(): void {
  focused.value = false
  seed()
  emit('blur')
}

/**
 * 输出更新后的描边层列表。
 * @param next 新描边层列表
 */
function write(next: readonly Twin2dStrokePass[]): void {
  emit('update:modelValue', next)
}

/**
 * 更新指定描边层的字段。
 * @param id 描边层 ID
 * @param patch 待更新的字段
 */
function patchRow(id: string, patch: Partial<Twin2dStrokePass>): void {
  write(
    props.modelValue.map((row) => (row.id === id ? { ...row, ...patch } : row)),
  )
}

/** 新增一层默认描边。 */
function addRow(): void {
  const taken = new Set(props.modelValue.map((row) => row.id))
  write([
    ...props.modelValue,
    { ...NEW_STROKE, id: freshTwin2dId(ROW_PREFIX, taken) },
  ])
}

/**
 * 删除指定描边层。
 * @param id 描边层 ID
 */
function removeRow(id: string): void {
  write(props.modelValue.filter((row) => row.id !== id))
}

/**
 * 调整指定描边层的顺序。
 * @param id 描边层 ID
 * @param up 是否向前移动
 */
function moveRow(id: string, up: boolean): void {
  write(orderList(props.modelValue, [id], up ? 'backward' : 'forward'))
}

/**
 * 解析虚线输入文本为长度数组。
 * @param raw 原始虚线文本
 */
function parseDash(raw: string): number[] {
  const kept: number[] = []
  for (const piece of raw.trim().split(DASH_SEP)) {
    const length = Number(piece)
    if (piece === '' || !Number.isFinite(length) || length < 0) continue
    kept.push(length)
  }
  return kept
}

/**
 * 更新指定描边层的虚线配置。
 * @param id 描边层 ID
 * @param raw 原始虚线文本
 */
function onDash(id: string, raw: string): void {
  drafts.value = { ...drafts.value, [id]: raw }
  patchRow(id, { dash: parseDash(raw) })
}

/**
 * 更新指定描边层的线端样式。
 * @param id 描边层 ID
 * @param next 目标线端样式
 */
function writeCap(id: string, next: string): void {
  const cap = TWIN_2D_STROKE_CAPS.find((item) => item === next)
  if (cap !== undefined) patchRow(id, { cap })
}

/**
 * 更新指定描边层的折角样式。
 * @param id 描边层 ID
 * @param next 目标折角样式
 */
function writeJoin(id: string, next: string): void {
  const join = TWIN_2D_STROKE_JOINS.find((item) => item === next)
  if (join !== undefined) patchRow(id, { join })
}
</script>

<template>
  <div
    class="flex flex-col gap-1.5"
    @focusin="onFocusIn"
    @focusout="onFocusOut"
  >
    <p
      v-if="modelValue.length === 0 && hint"
      class="text-xs text-text-disabled"
    >
      {{ hint }}
    </p>

    <div
      v-for="(row, index) in modelValue"
      :key="row.id"
      class="flex flex-col gap-1.5 rounded border border-border-subtle bg-surface-sunken p-2"
      :data-test="`stroke-row-${row.id}`"
    >
      <div class="flex items-center gap-1">
        <span class="min-w-0 flex-1 truncate text-xs text-text-secondary">
          第 {{ index + 1 }} 遍
        </span>
        <DtButton
          size="xs"
          variant="ghost"
          intent="neutral"
          icon="arrow-up"
          :disabled="index === 0"
          aria-label="上移描边层"
          title="上移描边层"
          :data-test="`stroke-up-${row.id}`"
          @click="moveRow(row.id, true)"
        />
        <DtButton
          size="xs"
          variant="ghost"
          intent="neutral"
          icon="arrow-down"
          :disabled="index === modelValue.length - 1"
          aria-label="下移描边层"
          title="下移描边层"
          :data-test="`stroke-down-${row.id}`"
          @click="moveRow(row.id, false)"
        />
        <DtButton
          size="xs"
          variant="ghost"
          intent="danger"
          icon="trash"
          aria-label="删除描边层"
          title="删除描边层"
          :data-test="`stroke-remove-${row.id}`"
          @click="removeRow(row.id)"
        />
      </div>

      <div class="grid grid-cols-2 gap-1.5">
        <DtNumberInput
          :model-value="row.width"
          :range="WIDTH_RANGE"
          label="线宽"
          unit="px"
          size="sm"
          :steppers="false"
          :data-test="`stroke-width-${row.id}`"
          @update:model-value="patchRow(row.id, { width: $event ?? 1 })"
        />
        <DtNumberInput
          :model-value="row.opacity"
          :range="TWIN_2D_UNIT_RANGE"
          label="不透明度"
          size="sm"
          :steppers="false"
          :data-test="`stroke-opacity-${row.id}`"
          @update:model-value="patchRow(row.id, { opacity: $event ?? 1 })"
        />
        <DtSelect
          :model-value="row.cap"
          :options="CAP_OPTIONS"
          label="线端"
          size="sm"
          :data-test="`stroke-cap-${row.id}`"
          @update:model-value="writeCap(row.id, $event)"
        />
        <DtSelect
          :model-value="row.join"
          :options="JOIN_OPTIONS"
          label="折角"
          size="sm"
          :data-test="`stroke-join-${row.id}`"
          @update:model-value="writeJoin(row.id, $event)"
        />
      </div>

      <DtInput
        :model-value="drafts[row.id] ?? ''"
        label="虚线"
        placeholder="留空显示实线，4 4 表示等长虚线"
        size="sm"
        :data-test="`stroke-dash-${row.id}`"
        @update:model-value="onDash(row.id, $event)"
      />

      <ColorField
        :model-value="row.color"
        :fallback="INHERITED_COLOR"
        label="颜色"
        @update:model-value="patchRow(row.id, { color: $event })"
      />

      <DtCheckbox
        :model-value="row.nonScaling"
        label="线宽不随舞台缩放"
        :data-test="`stroke-nonscaling-${row.id}`"
        @update:model-value="patchRow(row.id, { nonScaling: $event })"
      />
    </div>

    <DtButton
      size="sm"
      variant="soft"
      intent="neutral"
      icon="plus"
      block
      data-test="stroke-add"
      @click="addRow"
    >
      添加描边层
    </DtButton>
  </div>
</template>
