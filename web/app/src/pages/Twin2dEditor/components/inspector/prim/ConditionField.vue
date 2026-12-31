<script setup lang="ts">
/**
 * @fileoverview 条件编辑字段，支持配置交互态、运行状态、节点标签、槽位读数、
 * 槽位非空、节点字段与取反七类命中条件，并支持递归编辑取反条件。
 */
import {
  TWIN_2D_CONDITION_KINDS,
  TWIN_2D_FIELD_TESTS,
  TWIN_2D_HAS_MODES,
  TWIN_2D_NODE_FIELDS,
  TWIN_2D_STATES,
  TWIN_2D_STATUSES,
  TWIN_2D_THRESHOLD_OPS,
} from '@dt/twin2d'
import type {
  Twin2dCondition,
  Twin2dConditionKind,
  Twin2dFieldTest,
  Twin2dHasMode,
  Twin2dNodeField,
  Twin2dSlot,
  Twin2dState,
  Twin2dStatus,
  Twin2dThresholdOp,
} from '@dt/twin2d'
import { DtButton, DtCheckbox, DtInput, DtNumberInput, DtSelect } from '@dt/ui'
import { computed } from 'vue'

import { enumOptions } from '../../../scripts/inspectorFields'
import StringListField from './StringListField.vue'

/** 节点标签条件分支类型。 */
type TagCond = Extract<Twin2dCondition, { kind: 'tag' }>
/** 槽位读数条件分支类型。 */
type SlotCond = Extract<Twin2dCondition, { kind: 'slot' }>
/** 槽位有值条件分支类型。 */
type HasCond = Extract<Twin2dCondition, { kind: 'has' }>
/** 节点字段条件分支类型。 */
type FieldCond = Extract<Twin2dCondition, { kind: 'field' }>

const props = defineProps<{
  modelValue: Twin2dCondition | null
  /** 当前条件嵌套深度，根层级为 0。 */
  depth?: number
  /** 是否必选条件且不允许清空。 */
  required?: boolean
  /** 当前样式已声明的数据槽列表。 */
  slots?: readonly Twin2dSlot[]
}>()

const emit = defineEmits<{
  'update:modelValue': [Twin2dCondition | null]
  blur: []
}>()

// 取反条件最大嵌套层级
const MAX_NOT_DEPTH = 3

// 槽键缺失错误提示
const NEED_SLOT = '必填：没有槽键的这一条会在存盘时被整条丢掉'
// 标签键缺失错误提示
const NEED_KEY = '必填：没有标签键的这一条会在存盘时被整条丢掉'
// 名单为空错误提示
const NEED_LIST = '至少填一项：空名单的这一条会在存盘时被整条丢掉'
// 数值界值为空错误提示
const NEED_BOUND = '留空不是「不限」而是「永不成立」：这条条件一次都不会命中'

// 条件类型标签映射
const KIND_LABELS: Readonly<Record<Twin2dConditionKind, string>> = {
  state: '交互态',
  status: '运行状态',
  tag: '节点标签',
  slot: '槽位读数',
  has: '槽位有没有值',
  field: '节点字段',
  not: '取反',
}

// 交互态标签映射
const STATE_LABELS: Readonly<Record<Twin2dState, string>> = {
  hover: '悬浮',
  selected: '选中',
  alarm: '报警',
  active: '活跃',
  flipped: '翻面',
}

// 运行状态标签映射
const STATUS_LABELS: Readonly<Record<Twin2dStatus, string>> = {
  online: '在线',
  offline: '离线',
  warning: '预警',
  alarm: '报警',
}

// 阈值比较算子标签映射
const OP_LABELS: Readonly<Record<Twin2dThresholdOp, string>> = {
  lt: '< 小于',
  lte: '≤ 小于等于',
  gt: '> 大于',
  gte: '≥ 大于等于',
  between: '区间内 [a,b]',
  outside: '区间外',
  eq: '= 等于',
  neq: '≠ 不等于',
}

// 节点字段标签映射
const FIELD_LABELS: Readonly<Record<Twin2dNodeField, string>> = {
  labelPos: '显示名位置',
  badge: '角标文字',
  badgeShape: '角标形状',
}

// 节点字段判据标签映射
const TEST_LABELS: Readonly<Record<Twin2dFieldTest, string>> = {
  in: '取值落在名单里',
  present: '只要有值',
}

// 多槽位判定模式标签映射
const MODE_LABELS: Readonly<Record<Twin2dHasMode, string>> = {
  any: '任意一个有值',
  all: '每一个都有值',
}

// 交互态下拉选项
const STATE_OPTIONS = enumOptions(TWIN_2D_STATES, STATE_LABELS)
// 阈值比较算子下拉选项
const OP_OPTIONS = enumOptions(TWIN_2D_THRESHOLD_OPS, OP_LABELS)
// 节点字段下拉选项
const FIELD_OPTIONS = enumOptions(TWIN_2D_NODE_FIELDS, FIELD_LABELS)
// 节点字段判据下拉选项
const TEST_OPTIONS = enumOptions(TWIN_2D_FIELD_TESTS, TEST_LABELS)
// 多槽位判定模式下拉选项
const MODE_OPTIONS = enumOptions(TWIN_2D_HAS_MODES, MODE_LABELS)

const level = computed(() => props.depth ?? 0)

const kindOptions = computed(() =>
  TWIN_2D_CONDITION_KINDS.map((value) => ({
    value,
    label: KIND_LABELS[value],
    disabled: value === 'not' && level.value >= MAX_NOT_DEPTH,
  })),
)

const state = computed<Twin2dState | null>(() => {
  const cond = props.modelValue
  return cond?.kind === 'state' ? cond.state : null
})

const statuses = computed<readonly Twin2dStatus[] | null>(() => {
  const cond = props.modelValue
  return cond?.kind === 'status' ? cond.in : null
})

const tag = computed<TagCond | null>(() => {
  const cond = props.modelValue
  return cond?.kind === 'tag' ? cond : null
})

const slot = computed<SlotCond | null>(() => {
  const cond = props.modelValue
  return cond?.kind === 'slot' ? cond : null
})

const has = computed<HasCond | null>(() => {
  const cond = props.modelValue
  return cond?.kind === 'has' ? cond : null
})

const field = computed<FieldCond | null>(() => {
  const cond = props.modelValue
  return cond?.kind === 'field' ? cond : null
})

const inner = computed<Twin2dCondition | null>(() => {
  const cond = props.modelValue
  return cond?.kind === 'not' ? cond.of : null
})

// 默认空字符串列表
const NO_LIST: readonly string[] = Object.freeze([])
// 未传入槽位时的默认空列表
const NO_SLOTS: readonly Twin2dSlot[] = Object.freeze([])
const availableSlots = computed<readonly Twin2dSlot[]>(
  () => props.slots ?? NO_SLOTS,
)

/** 当前条件类型对应的可编辑字符串名单。 */
const list = computed<readonly string[] | null>(() => {
  if (tag.value !== null) return tag.value.in
  if (has.value !== null) return has.value.slots
  return field.value?.test === 'in' ? field.value.in : null
})

const listValue = computed<readonly string[]>(() => list.value ?? NO_LIST)

const listLabel = computed(() => (has.value === null ? '名单' : '槽键'))

const listError = computed(() =>
  (list.value?.length ?? 1) === 0 ? NEED_LIST : '',
)

const needsSecond = computed(() => {
  const op = slot.value?.op
  return op === 'between' || op === 'outside'
})

/**
 * 向外发送更新后的条件配置。
 * @param next 新的条件配置
 */
function write(next: Twin2dCondition): void {
  emit('update:modelValue', next)
}

/**
 * 构造指定类型的默认条件。
 * @param kind 目标条件类型
 * @param from 当前条件，用于构造取反条件子项
 */
function blankCondition(
  kind: Twin2dConditionKind,
  from: Twin2dCondition | null,
): Twin2dCondition {
  switch (kind) {
    case 'status':
      return { kind, in: ['alarm'] }
    case 'tag':
      return { kind, key: '', in: [] }
    case 'slot':
      return { kind, slot: '', op: 'gte', value: null, value2: null }
    case 'has':
      return { kind, slots: [], mode: 'any' }
    case 'field':
      return { kind, field: 'labelPos', test: 'in', in: [] }
    case 'not':
      return { kind, of: from ?? { kind: 'state', state: 'hover' } }
    default:
      return { kind: 'state', state: 'hover' }
  }
}

/**
 * 切换条件类型。
 * @param next 目标条件类型取值
 */
function writeKind(next: string): void {
  const kind = TWIN_2D_CONDITION_KINDS.find((item) => item === next)
  if (kind === undefined || kind === props.modelValue?.kind) return
  if (kind === 'not' && level.value >= MAX_NOT_DEPTH) return
  write(blankCondition(kind, props.modelValue))
}

/**
 * 切换交互态条件取值。
 * @param next 目标交互态取值
 */
function writeState(next: string): void {
  const found = TWIN_2D_STATES.find((item) => item === next)
  if (found !== undefined) write({ kind: 'state', state: found })
}

/**
 * 切换运行状态条件中的指定状态项。
 * @param one 运行状态项
 * @param on 是否选中
 */
function toggleStatus(one: Twin2dStatus, on: boolean): void {
  const at = statuses.value
  if (at === null) return
  write({
    kind: 'status',
    in: TWIN_2D_STATUSES.filter((item) =>
      item === one ? on : at.includes(item),
    ),
  })
}

/**
 * 更新节点标签条件的键名。
 * @param key 标签键名
 */
function writeTagKey(key: string): void {
  const at = tag.value
  if (at !== null) write({ ...at, key })
}

/**
 * 更新槽位读数条件的字段。
 * @param patch 要更新的条件字段
 */
function writeSlot(patch: Partial<Omit<SlotCond, 'kind'>>): void {
  const at = slot.value
  if (at !== null) write({ ...at, ...patch })
}

/**
 * 切换槽位读数比较算子。
 * @param next 目标算子取值
 */
function writeOp(next: string): void {
  const op = TWIN_2D_THRESHOLD_OPS.find((item) => item === next)
  if (op !== undefined) writeSlot({ op })
}

/**
 * 切换多槽位判定模式。
 * @param next 目标模式取值
 */
function writeMode(next: string): void {
  const at = has.value
  const mode = TWIN_2D_HAS_MODES.find((item) => item === next)
  if (at !== null && mode !== undefined) write({ ...at, mode })
}

/**
 * 切换节点字段条件的目标字段。
 * @param next 目标字段取值
 */
function writeFieldName(next: string): void {
  const at = field.value
  const found = TWIN_2D_NODE_FIELDS.find((item) => item === next)
  if (at !== null && found !== undefined) write({ ...at, field: found })
}

/**
 * 切换节点字段条件的判据类型。
 * @param next 目标判据取值
 */
function writeTest(next: string): void {
  const at = field.value
  const found = TWIN_2D_FIELD_TESTS.find((item) => item === next)
  if (at !== null && found !== undefined) write({ ...at, test: found })
}

/**
 * 更新取反条件的内层条件。
 * @param next 新的内层条件
 */
function writeInner(next: Twin2dCondition | null): void {
  const at = inner.value
  if (at !== null) write({ kind: 'not', of: next ?? at })
}

/**
 * 更新当前条件对应的字符串名单。
 * @param next 新的字符串名单
 */
function writeList(next: readonly string[]): void {
  const tagAt = tag.value
  const hasAt = has.value
  const fieldAt = field.value
  if (tagAt !== null) write({ ...tagAt, in: next })
  else if (hasAt !== null) write({ ...hasAt, slots: next })
  else if (fieldAt !== null) write({ ...fieldAt, in: next })
}

/**
 * 在槽位有值条件名单中切换指定槽键。
 * @param key 槽位键名
 */
function toggleHasSlot(key: string): void {
  const at = has.value
  if (at === null) return
  const next = at.slots.includes(key)
    ? at.slots.filter((item) => item !== key)
    : [...at.slots, key]
  write({ ...at, slots: next })
}
</script>

<template>
  <div class="flex flex-col gap-1.5" @focusout="emit('blur')">
    <DtButton
      v-if="modelValue === null"
      size="sm"
      variant="soft"
      intent="neutral"
      icon="plus"
      block
      data-test="cond-add"
      @click="write({ kind: 'state', state: 'hover' })"
    >
      加一条条件
    </DtButton>

    <template v-else>
      <div class="flex items-end gap-1">
        <DtSelect
          class="min-w-0 flex-1"
          :model-value="modelValue.kind"
          :options="kindOptions"
          label="条件"
          size="sm"
          data-test="cond-kind"
          @update:model-value="writeKind"
        />
        <DtButton
          v-if="required !== true"
          size="xs"
          variant="ghost"
          intent="danger"
          icon="trash"
          aria-label="不判条件"
          title="不判条件"
          data-test="cond-clear"
          @click="emit('update:modelValue', null)"
        />
      </div>

      <DtSelect
        v-if="state !== null"
        :model-value="state"
        :options="STATE_OPTIONS"
        label="交互态"
        size="sm"
        data-test="cond-state"
        @update:model-value="writeState"
      />

      <div v-if="statuses !== null" class="grid grid-cols-2 gap-1">
        <DtCheckbox
          v-for="one in TWIN_2D_STATUSES"
          :key="one"
          :model-value="statuses.includes(one)"
          :label="STATUS_LABELS[one]"
          :data-test="`cond-status-${one}`"
          @update:model-value="toggleStatus(one, $event)"
        />
      </div>

      <p
        v-if="statuses !== null && statuses.length === 0"
        class="text-xs text-state-danger"
        data-test="cond-status-empty"
      >
        {{ NEED_LIST }}
      </p>

      <DtInput
        v-if="tag !== null"
        :model-value="tag.key"
        label="标签键"
        placeholder="subtype"
        size="sm"
        :error="tag.key.trim() === '' ? NEED_KEY : ''"
        data-test="cond-tag-key"
        @update:model-value="writeTagKey"
      />

      <template v-if="slot !== null">
        <DtInput
          :model-value="slot.slot"
          label="槽键"
          placeholder="heat"
          size="sm"
          :error="slot.slot.trim() === '' ? NEED_SLOT : ''"
          data-test="cond-slot-key"
          @update:model-value="writeSlot({ slot: $event })"
        />
        <div
          v-if="availableSlots.length > 0"
          class="flex flex-wrap gap-1"
          role="group"
          aria-label="已有数据槽快选"
          data-test="cond-slot-chips"
        >
          <DtButton
            v-for="item in availableSlots"
            :key="item.key"
            size="xs"
            :variant="slot.slot === item.key ? 'soft' : 'outline'"
            :intent="slot.slot === item.key ? 'primary' : 'neutral'"
            :title="item.key"
            :data-test="`cond-slot-chip-${item.key}`"
            @click="writeSlot({ slot: item.key })"
          >
            {{ item.label ? `${item.label} (${item.key})` : item.key }}
          </DtButton>
        </div>
        <DtSelect
          :model-value="slot.op"
          :options="OP_OPTIONS"
          label="算子"
          size="sm"
          data-test="cond-op"
          @update:model-value="writeOp"
        />
        <div class="grid grid-cols-2 gap-1.5">
          <DtNumberInput
            :model-value="slot.value ?? undefined"
            label="界值"
            size="sm"
            :steppers="false"
            :error="slot.value === null ? NEED_BOUND : ''"
            data-test="cond-value"
            @update:model-value="writeSlot({ value: $event ?? null })"
          />
          <DtNumberInput
            v-if="needsSecond"
            :model-value="slot.value2 ?? undefined"
            label="另一界"
            size="sm"
            :steppers="false"
            :error="slot.value2 === null ? NEED_BOUND : ''"
            data-test="cond-value2"
            @update:model-value="writeSlot({ value2: $event ?? null })"
          />
        </div>
      </template>

      <DtSelect
        v-if="has !== null"
        :model-value="has.mode"
        :options="MODE_OPTIONS"
        label="判定"
        size="sm"
        data-test="cond-mode"
        @update:model-value="writeMode"
      />

      <template v-if="field !== null">
        <DtSelect
          :model-value="field.field"
          :options="FIELD_OPTIONS"
          label="字段"
          size="sm"
          data-test="cond-field"
          @update:model-value="writeFieldName"
        />
        <DtSelect
          :model-value="field.test"
          :options="TEST_OPTIONS"
          label="判据"
          size="sm"
          data-test="cond-test"
          @update:model-value="writeTest"
        />
      </template>

      <StringListField
        v-if="list !== null"
        :model-value="listValue"
        :label="listLabel"
        :error="listError"
        data-test="cond-list"
        @update:model-value="writeList"
      />

      <div
        v-if="has !== null && availableSlots.length > 0"
        class="flex flex-wrap gap-1"
        role="group"
        aria-label="勾选已有数据槽"
        data-test="cond-has-chips"
      >
        <DtButton
          v-for="item in availableSlots"
          :key="item.key"
          size="xs"
          :variant="has.slots.includes(item.key) ? 'soft' : 'outline'"
          :intent="has.slots.includes(item.key) ? 'primary' : 'neutral'"
          :title="item.key"
          :data-test="`cond-has-chip-${item.key}`"
          @click="toggleHasSlot(item.key)"
        >
          {{ item.label ? `${item.label} (${item.key})` : item.key }}
        </DtButton>
      </div>

      <ConditionField
        v-if="inner !== null"
        :model-value="inner"
        :depth="level + 1"
        :slots="availableSlots"
        required
        data-test="cond-inner"
        @update:model-value="writeInner"
      />
    </template>
  </div>
</template>
