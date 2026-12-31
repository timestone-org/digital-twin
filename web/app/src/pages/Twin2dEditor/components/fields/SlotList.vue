<script setup lang="ts">
/** @fileoverview 槽位列表编辑表单，支持槽位增删、标识编辑、来源与格式设置、取值映射及主读数标记。 */
import {
  TWIN_2D_SLOT_KINDS,
  TWIN_2D_VALUE_FORMATS,
  normalizeExpr,
} from '@dt/twin2d'
import type { Twin2dSlot, Twin2dSlotKind, Twin2dValueFormat } from '@dt/twin2d'
import { BINDING_DATA_TYPES } from '@dt/contracts'
import type { BindingDataType } from '@dt/contracts'
import {
  DtButton,
  DtCheckbox,
  DtEmpty,
  DtInput,
  DtNumberInput,
  DtSelect,
  DtTextarea,
} from '@dt/ui'
import { computed, ref, watch } from 'vue'

import { useKeyDrafts } from '../../scripts/useKeyDrafts'
import ExprEditor from './ExprEditor.vue'

const props = defineProps<{
  modelValue: readonly Twin2dSlot[]
  /** 各槽位标识当前被引用的次数。 */
  usage?: Readonly<Record<string, number>>
  /** 其它已占用的槽位标识，用于重名校验。 */
  reservedKeys?: readonly string[]
  /** 是否隐藏底部新增按钮。 */
  hideAdd?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [readonly Twin2dSlot[]]
  blur: []
}>()

const SLOT_PREFIX = 'slot' // 新建槽位标识前缀

const DEFAULT_PLACEHOLDER = '—' // 槽位默认占位符

const PRECISION_RANGE = { min: 0, max: 6, step: 1 } // 小数位取值范围

const EXPR_DROP_HINT = '这条算式存不下去，落盘时这个槽会降级成实时槽' // 无效派生算式提示

// 槽位标识校验失败提示
const KEY_MESSAGES = {
  empty: '槽键不能为空：没有键的槽位会被整条丢掉',
  taken: '槽位标识已被占用。若存在重复标识，仅保留首个槽位。',
}

const ENUM_LINE = /\r?\n/ // 取值映射换行分隔符

// 槽位来源显示文案
const KIND_LABELS: Readonly<Record<Twin2dSlotKind, string>> = {
  live: '实时（成一行绑定）',
  derived: '派生（由算式得出）',
}

// 槽位数据类型显示文案
const TYPE_LABELS: Readonly<Record<BindingDataType, string>> = {
  number: '数值',
  boolean: '布尔',
  string: '文本',
  enum: '枚举',
}

// 数值显示格式文案
const FORMAT_LABELS: Readonly<Record<Twin2dValueFormat, string>> = {
  auto: '自动（按精度）',
  kwhShort: '压缩（12k）',
  grouped: '千分位',
  trim2: '去尾随零',
}

// 槽位来源下拉选项
const KIND_OPTIONS = TWIN_2D_SLOT_KINDS.map((value) => ({
  value,
  label: KIND_LABELS[value],
}))

// 数据类型下拉选项
const TYPE_OPTIONS = BINDING_DATA_TYPES.map((value) => ({
  value,
  label: TYPE_LABELS[value],
}))

// 显示格式下拉选项
const FORMAT_OPTIONS = TWIN_2D_VALUE_FORMATS.map((value) => ({
  value,
  label: FORMAT_LABELS[value],
}))

/** 槽位列表项视图数据。 */
interface Twin2dSlotRow {
  slot: Twin2dSlot
  expr: Twin2dSlot['expr']
  exprError: string
}

const enumDrafts = ref<Record<string, string>>({})

const focused = ref(false)

const drafts = useKeyDrafts(
  () => [
    ...props.modelValue.map((slot) => slot.key),
    ...(props.reservedKeys ?? []),
  ],
  KEY_MESSAGES,
)

const rows = computed<readonly Twin2dSlotRow[]>(() =>
  props.modelValue.map((slot) => {
    const expr = slot.kind === 'derived' ? slot.expr : null
    return {
      slot,
      expr,
      exprError:
        slot.kind === 'derived' && normalizeExpr(slot.expr) === null
          ? EXPR_DROP_HINT
          : '',
    }
  }),
)

watch(
  () => props.modelValue,
  () => {
    if (!focused.value) {
      drafts.reset()
      enumDrafts.value = {}
    }
  },
)

/** 标记控件进入聚焦编辑状态。 */
function onFocusIn(): void {
  focused.value = true
}

/** 结束聚焦编辑状态并触发失焦事件。 */
function onFocusOut(): void {
  focused.value = false
  enumDrafts.value = {}
  emit('blur')
}

/**
 * 输出更新后的槽位列表。
 * @param next 新槽位列表
 */
function write(next: readonly Twin2dSlot[]): void {
  emit('update:modelValue', next)
}

/**
 * 更新指定槽位的字段。
 * @param key 槽位标识
 * @param patch 待更新的槽位字段
 */
function patchSlot(key: string, patch: Partial<Omit<Twin2dSlot, 'key'>>): void {
  write(
    props.modelValue.map((slot) =>
      slot.key === key ? { ...slot, ...patch } : slot,
    ),
  )
}

/**
 * 提交指定槽位的标识重命名。
 * @param key 原槽位标识
 */
function commitKey(key: string): void {
  const next = drafts.commit(key)
  if (next === null) return
  write(
    props.modelValue.map((slot) =>
      slot.key === key ? { ...slot, key: next } : slot,
    ),
  )
}

/**
 * 获取修改槽位标识的影响提示文案。
 * @param key 槽位标识
 */
function keyHint(key: string): string {
  const count = props.usage?.[key]
  if (count === undefined) return '图元、条件与算式都按这个键取值'
  if (count === 0) return '当前槽位暂无引用。'
  return `修改标识后，现有 ${count} 处引用将失效。`
}

/**
 * 切换指定槽位的数据来源。
 * @param key 槽位标识
 * @param next 目标来源类型
 */
function writeKind(key: string, next: string): void {
  const kind = TWIN_2D_SLOT_KINDS.find((item) => item === next)
  if (kind === undefined) return
  if (kind === 'derived') {
    patchSlot(key, { kind, expr: { kind: 'lit', value: 0 } })
  } else patchSlot(key, { kind, expr: null })
}

/**
 * 更新指定槽位的数据类型。
 * @param key 槽位标识
 * @param next 目标数据类型
 */
function writeType(key: string, next: string): void {
  const dataType = BINDING_DATA_TYPES.find((item) => item === next)
  if (dataType !== undefined) patchSlot(key, { dataType })
}

/**
 * 更新指定槽位的数值显示格式。
 * @param key 槽位标识
 * @param next 目标显示格式
 */
function writeFormat(key: string, next: string): void {
  const format = TWIN_2D_VALUE_FORMATS.find((item) => item === next)
  if (format !== undefined) patchSlot(key, { format })
}

/**
 * 将取值映射表格式化为多行文本。
 * @param map 取值映射表
 */
function enumLines(map: Readonly<Record<string, string>>): string {
  return Object.entries(map)
    .map(([key, text]) => `${key} = ${text}`)
    .join('\n')
}

/**
 * 解析多行取值映射文本为映射表。
 * @param raw 原始映射文本
 */
function parseEnumLines(raw: string): Record<string, string> {
  const kept = new Map<string, string>()
  for (const line of raw.split(ENUM_LINE)) {
    const at = line.indexOf('=')
    if (at < 0) continue
    const key = line.slice(0, at).trim()
    const text = line.slice(at + 1).trim()
    if (key === '' || text === '' || kept.has(key)) continue
    kept.set(key, text)
  }
  return Object.fromEntries(kept)
}

/**
 * 获取槽位当前显示的取值映射文本。
 * @param slot 槽位配置
 */
function enumTextOf(slot: Twin2dSlot): string {
  return enumDrafts.value[slot.key] ?? enumLines(slot.enumMap)
}

/**
 * 更新指定槽位的取值映射。
 * @param key 槽位标识
 * @param raw 原始映射文本
 */
function onEnumMap(key: string, raw: string): void {
  enumDrafts.value = { ...enumDrafts.value, [key]: raw }
  patchSlot(key, { enumMap: parseEnumLines(raw) })
}

/** 生成不与现有槽位冲突的新标识。 */
function freshKey(): string {
  const taken = new Set(props.modelValue.map((slot) => slot.key))
  let order = taken.size + 1
  while (taken.has(`${SLOT_PREFIX}${order}`)) order += 1
  return `${SLOT_PREFIX}${order}`
}

/** 新增一个默认槽位。 */
function addSlot(): void {
  write([
    ...props.modelValue,
    {
      key: freshKey(),
      label: '',
      kind: 'live',
      dataType: 'number',
      unit: '',
      precision: null,
      format: 'auto',
      enumMap: {},
      placeholder: DEFAULT_PLACEHOLDER,
      primary: false,
      expr: null,
    },
  ])
}

/**
 * 删除指定槽位。
 * @param key 槽位标识
 */
function removeSlot(key: string): void {
  write(props.modelValue.filter((slot) => slot.key !== key))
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
      title="暂无槽位"
      hint="槽位用于显示读数，每个实时槽位可单独绑定数据。"
      data-test="slot-empty"
    />

    <div
      v-for="row in rows"
      :key="row.slot.key"
      class="flex flex-col gap-1.5 rounded border border-border-subtle bg-surface-sunken p-2"
      :data-test="`slot-row-${row.slot.key}`"
    >
      <div class="flex items-end gap-1" @focusout="commitKey(row.slot.key)">
        <DtInput
          class="min-w-0 flex-1"
          :model-value="drafts.textOf(row.slot.key)"
          label="槽位标识"
          help="图元通过此标识引用槽位。修改前请检查引用关系，并同步更新相关配置。"
          size="sm"
          :hint="keyHint(row.slot.key)"
          :error="drafts.errorOf(row.slot.key)"
          :data-test="`slot-key-${row.slot.key}`"
          @update:model-value="drafts.edit(row.slot.key, $event)"
        >
          <template #actions
            ><DtButton
              size="xs"
              variant="ghost"
              intent="danger"
              icon="trash"
              aria-label="删除槽位"
              title="删除槽位"
              :data-test="`slot-remove-${row.slot.key}`"
              @click="removeSlot(row.slot.key)"
          /></template>
        </DtInput>
      </div>

      <div class="grid grid-cols-2 gap-1.5">
        <DtInput
          :model-value="row.slot.label"
          label="显示名"
          placeholder="供热量"
          size="sm"
          :data-test="`slot-label-${row.slot.key}`"
          @update:model-value="patchSlot(row.slot.key, { label: $event })"
        />
        <DtSelect
          :model-value="row.slot.kind"
          :options="KIND_OPTIONS"
          label="来源"
          size="sm"
          :data-test="`slot-kind-${row.slot.key}`"
          @update:model-value="writeKind(row.slot.key, $event)"
        />
      </div>

      <div class="grid grid-cols-2 gap-1.5">
        <DtSelect
          :model-value="row.slot.dataType"
          :options="TYPE_OPTIONS"
          label="数据类型"
          size="sm"
          :data-test="`slot-type-${row.slot.key}`"
          @update:model-value="writeType(row.slot.key, $event)"
        />
        <DtSelect
          :model-value="row.slot.format"
          :options="FORMAT_OPTIONS"
          label="显示格式"
          size="sm"
          :data-test="`slot-format-${row.slot.key}`"
          @update:model-value="writeFormat(row.slot.key, $event)"
        />
      </div>

      <div class="grid grid-cols-2 gap-1.5">
        <DtInput
          :model-value="row.slot.unit"
          label="单位"
          placeholder="kWh"
          size="sm"
          :data-test="`slot-unit-${row.slot.key}`"
          @update:model-value="patchSlot(row.slot.key, { unit: $event })"
        />
        <DtNumberInput
          :model-value="row.slot.precision ?? undefined"
          :range="PRECISION_RANGE"
          label="小数位"
          size="sm"
          :steppers="false"
          hint="留空时整数保持原值，小数保留一位。"
          :data-test="`slot-precision-${row.slot.key}`"
          @update:model-value="
            patchSlot(row.slot.key, { precision: $event ?? null })
          "
        />
      </div>

      <DtInput
        :model-value="row.slot.placeholder"
        label="占位符"
        :placeholder="DEFAULT_PLACEHOLDER"
        size="sm"
        :data-test="`slot-placeholder-${row.slot.key}`"
        @update:model-value="patchSlot(row.slot.key, { placeholder: $event })"
      />

      <DtTextarea
        :model-value="enumTextOf(row.slot)"
        label="取值映射"
        placeholder="1 = 运行"
        hint="每行填写一条映射。匹配后显示对应文字，不附加单位或小数位。"
        size="sm"
        mono
        :rows="2"
        :data-test="`slot-enum-${row.slot.key}`"
        @update:model-value="onEnumMap(row.slot.key, $event)"
      />

      <DtCheckbox
        :model-value="row.slot.primary"
        label="主读数"
        :data-test="`slot-primary-${row.slot.key}`"
        @update:model-value="patchSlot(row.slot.key, { primary: $event })"
      />

      <div v-if="row.expr !== null" class="flex flex-col gap-1">
        <p
          v-if="row.exprError !== ''"
          class="text-xs text-state-danger"
          :data-test="`slot-expr-error-${row.slot.key}`"
        >
          {{ row.exprError }}
        </p>
        <ExprEditor
          :model-value="row.expr"
          :data-test="`slot-expr-${row.slot.key}`"
          @update:model-value="patchSlot(row.slot.key, { expr: $event })"
          @blur="emit('blur')"
        />
      </div>
    </div>

    <DtButton
      v-if="hideAdd !== true"
      size="sm"
      variant="soft"
      intent="neutral"
      icon="plus"
      block
      data-test="slot-add"
      @click="addSlot"
    >
      新增一个槽位
    </DtButton>
  </div>
</template>
