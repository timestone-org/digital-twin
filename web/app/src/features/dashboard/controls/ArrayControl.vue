<script setup lang="ts">
/**
 * @fileoverview `type: 'array'` 的控件：按 `itemSchema` 递归摊出每一行。
 * ⚠ 行内字段的 `when` 判的是**这一行自己**的取值：条件字段与被控字段同在一行，
 * 拿整块配置去判的话，「只有开关量指标才有真值文案」这类声明会永远不成立。
 * ⚠ 增删、移动行是**结构性**改动，各成一笔撤销；行内字段的输入才按连续输入合并。
 * ⚠ 行的 key 用「行内容 + 序号」拼不出稳定值，所以由 `useRowKeys` 给每行发本地
 * uid：删行、换位都要连着动那把 uid，模板只读不写；外部整包替换 value
 * （撤销 / 重做 / 应用预设）时 key 按位置续用。
 */
import type { ConfigField } from '@dt/contracts'
import { configDefaults, readRecord } from '@dt/modules'
import { DtNotice, DtIconButton } from '@dt/ui'
import { computed, inject } from 'vue'

import { CONFIG_FORM_ROOT, formGroups } from '@/features/dashboard/configForm'
import { useRowKeys } from '@/features/dashboard/rowKeys'
import ConfigFormField from './ConfigFormField.vue'
import ConfigArrayRow from './ConfigArrayRow.vue'
import { asRows, rowLabel } from './coerce'
import type { ConfigControlEmits, ConfigControlProps } from './controlProps'

const props = defineProps<ConfigControlProps>()
const emit = defineEmits<ConfigControlEmits>()

const rows = computed(() => asRows(props.value))
const itemSchema = computed(() => props.field.itemSchema ?? [])
const depth = computed(() => (props.depth ?? 0) + 1)
const root = inject(CONFIG_FORM_ROOT, null)
const canAdd = computed(
  () => rows.value.length < (props.field.maxItems ?? Number.MAX_SAFE_INTEGER),
)
const canRemove = computed(
  () => rows.value.length > (props.field.minItems ?? 0),
)

// 行的稳定本地 key：只活在本组件里，不落库
const rowKeys = useRowKeys(() => rows.value.length)
const initiallyCollapsed = new Set(
  rows.value.length > 2 ? rowKeys.keys.value.slice(1) : [],
)

const rowEntries = computed(() =>
  rows.value.map((row, at) => ({
    key: rowKeys.keys.value[at] ?? `row-${at}`,
    row,
  })),
)

// 行内 `when` 判的是**本行**的取值：条件字段与被控字段是同一行里的同级
const rowDefaults = computed(() => configDefaults(itemSchema.value))

/** 这一行现在该摆哪几个字段。 */
function cellGroups(row: unknown) {
  return formGroups(
    itemSchema.value,
    {
      ...rowDefaults.value,
      ...readRecord(row),
    },
    root?.value,
  )
}

/** 读行内当前值；键缺席时只回显声明缺省，不提前写入配置。 */
function readCell(row: unknown, field: ConfigField): unknown {
  if (typeof row !== 'object' || row === null || Array.isArray(row)) {
    return field.default
  }
  const record: Record<string, unknown> = { ...row }
  return Object.hasOwn(record, field.key) ? record[field.key] : field.default
}

function writeCell(
  at: number,
  key: string,
  next: unknown,
  isContinuous: boolean,
): void {
  const current = rows.value[at]
  const base =
    typeof current === 'object' && current !== null && !Array.isArray(current)
      ? { ...current }
      : {}
  const updated = rows.value.map((row, index) =>
    index === at ? { ...base, [key]: next } : row,
  )
  emit('update', updated, isContinuous)
}

function addRow(): void {
  emit('update', [...rows.value, {}], false)
}

function removeRow(at: number): void {
  rowKeys.removeAt(at)
  emit(
    'update',
    rows.value.filter((_row, index) => index !== at),
    false,
  )
}

/** 与相邻行交换数据，本地 key 跟着一起换位。 */
function moveRow(at: number, delta: -1 | 1): void {
  const to = at + delta
  if (to < 0 || to >= rows.value.length) return
  const next = [...rows.value]
  const moved = next[at]
  next[at] = next[to]
  next[to] = moved
  rowKeys.swapAt(at, to)
  emit('update', next, false)
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <DtNotice v-if="itemSchema.length === 0" intent="info" icon="alert-circle">
      「{{ field.label }}」未定义行内字段，暂不支持编辑。
    </DtNotice>
    <ConfigArrayRow
      v-for="(entry, at) in rowEntries"
      :key="entry.key"
      :label="rowLabel(field, entry.row, at)"
      :default-open="!initiallyCollapsed.has(entry.key)"
    >
      <template #actions>
        <DtIconButton
          size="sm"
          variant="ghost"
          icon="arrow-up"
          label="上移数据行"
          :disabled="disabled || at === 0"
          @click="moveRow(at, -1)"
        />
        <DtIconButton
          size="sm"
          variant="ghost"
          icon="arrow-down"
          label="下移数据行"
          :disabled="disabled || at === rowEntries.length - 1"
          @click="moveRow(at, 1)"
        />
        <DtIconButton
          size="sm"
          variant="ghost"
          intent="danger"
          icon="trash"
          label="删除数据行"
          :disabled="disabled || !canRemove"
          @click="removeRow(at)"
        />
      </template>

      <template v-for="group in cellGroups(entry.row)" :key="group.title">
        <h4
          v-if="group.fields.some((sub) => sub.group)"
          class="dt-config-subgroup dt-config-grid__wide"
        >
          {{ group.title }}
        </h4>
        <ConfigFormField
          v-for="sub in group.fields"
          :key="sub.key"
          :field="sub"
          :value="readCell(entry.row, sub)"
          :depth="depth"
          :disabled="disabled"
          @update="(next, live) => writeCell(at, sub.key, next, live)"
        />
      </template>
    </ConfigArrayRow>
    <DtIconButton
      size="sm"
      variant="outline"
      :disabled="disabled || !canAdd || itemSchema.length === 0"
      intent="primary"
      icon="plus"
      label="新增一行"
      @click="addRow"
    />
  </div>
</template>
