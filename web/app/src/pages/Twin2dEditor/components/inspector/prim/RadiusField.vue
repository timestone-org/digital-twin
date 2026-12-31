<script setup lang="ts">
/**
 * @fileoverview 圆角属性编辑控件，支持统一圆角、胶囊形与四角独立半径三种形式。
 */
import type { Twin2dRadius } from '@dt/twin2d'
import { DtNumberInput, DtSelect } from '@dt/ui'
import { computed } from 'vue'

const props = defineProps<{ modelValue: Twin2dRadius; label?: string }>()

const emit = defineEmits<{ 'update:modelValue': [Twin2dRadius]; blur: [] }>()

/** 圆角编辑形态类型。 */
type RadiusForm = 'one' | 'pill' | 'corners'

const RANGE = { min: 0, step: 1 } // 圆角半径输入范围

// 圆角形态下拉选项
const FORM_OPTIONS = [
  { value: 'one', label: '统一圆角' },
  { value: 'pill', label: '胶囊形（按高度自适应）' },
  { value: 'corners', label: '分别设置四角' },
]

// 四角圆角字段配置
const CORNER_CELLS = [
  { key: 0, label: '左上' },
  { key: 1, label: '右上' },
  { key: 2, label: '右下' },
  { key: 3, label: '左下' },
] as const

const corners = computed<readonly number[] | null>(() =>
  Array.isArray(props.modelValue) ? props.modelValue : null,
)

const form = computed<RadiusForm>(() => {
  if (props.modelValue === 'pill') return 'pill'
  return corners.value === null ? 'one' : 'corners'
})

const one = computed(() => {
  if (typeof props.modelValue === 'number') return props.modelValue
  return corners.value?.[0] ?? 0
})

/**
 * 切换圆角形态并保留当前半径值。
 * @param next 目标圆角形态值
 */
function writeForm(next: string): void {
  if (next === form.value) return
  const carried = one.value
  if (next === 'pill') emit('update:modelValue', 'pill')
  else if (next === 'one') emit('update:modelValue', carried)
  else if (next === 'corners') {
    emit('update:modelValue', [carried, carried, carried, carried])
  }
}

/**
 * 更新指定角的圆角半径。
 * @param seat 角索引，顺序为左上、右上、右下、左下
 * @param value 新的圆角半径
 */
function writeCorner(seat: number, value: number): void {
  const at = corners.value
  if (at === null) return
  emit('update:modelValue', [
    seat === 0 ? value : (at[0] ?? 0),
    seat === 1 ? value : (at[1] ?? 0),
    seat === 2 ? value : (at[2] ?? 0),
    seat === 3 ? value : (at[3] ?? 0),
  ])
}
</script>

<template>
  <div class="flex flex-col gap-1.5" @focusout="emit('blur')">
    <DtSelect
      :model-value="form"
      :options="FORM_OPTIONS"
      :label="label ?? '圆角'"
      size="sm"
      data-test="radius-form"
      @update:model-value="writeForm"
    />

    <DtNumberInput
      v-if="form === 'one'"
      :model-value="one"
      :range="RANGE"
      label="半径"
      unit="px"
      size="sm"
      :steppers="false"
      data-test="radius-one"
      @update:model-value="emit('update:modelValue', $event ?? 0)"
    />

    <div v-if="corners !== null" class="grid grid-cols-2 gap-1.5">
      <DtNumberInput
        v-for="cell in CORNER_CELLS"
        :key="cell.key"
        :model-value="corners[cell.key] ?? 0"
        :range="RANGE"
        :label="cell.label"
        unit="px"
        size="sm"
        :steppers="false"
        :data-test="`radius-corner-${cell.key}`"
        @update:model-value="writeCorner(cell.key, $event ?? 0)"
      />
    </div>
  </div>
</template>
