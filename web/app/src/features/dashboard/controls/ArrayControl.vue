<script setup lang="ts">
/** @fileoverview 数组型配置字段的编辑控件，支持按行声明渲染及增删、排序行项。 */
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

const rowDefaults = computed(() => configDefaults(itemSchema.value))

/**
 * 计算指定数据行当前可见的字段分组。
 * @param row 当前行数据
 */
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

/**
 * 读取行内指定字段的显示值，键缺失时回显声明默认值。
 * @param row 当前行数据
 * @param field 行内字段声明
 */
function readCell(row: unknown, field: ConfigField): unknown {
  if (typeof row !== 'object' || row === null || Array.isArray(row)) {
    return field.default
  }
  const record: Record<string, unknown> = { ...row }
  return Object.hasOwn(record, field.key) ? record[field.key] : field.default
}

/**
 * 更新指定行内字段的值并向外抛出更新事件。
 * @param at 目标行下标
 * @param key 字段键名
 * @param next 新值
 * @param isContinuous 是否属于连续输入编辑
 */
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

/** 在列表末尾新增一行空记录。 */
function addRow(): void {
  emit('update', [...rows.value, {}], false)
}

/**
 * 删除指定下标的数据行。
 * @param at 目标行下标
 */
function removeRow(at: number): void {
  rowKeys.removeAt(at)
  emit(
    'update',
    rows.value.filter((_row, index) => index !== at),
    false,
  )
}

/**
 * 将指定行与相邻行交换位置。
 * @param at 目标行下标
 * @param delta 移动方向，-1 上移、1 下移
 */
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
