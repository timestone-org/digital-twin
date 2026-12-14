<script setup lang="ts">
/**
 * @fileoverview 列表单里「人工录入」那一档的子块：默认值与必填。
 *
 * ⚠ 默认值按这一列的数据类型解析后落库（存原值保类型），故提示语要跟着
 * 类型变：数值列里填「是」会静默变成空值，而界面上什么都不会说。
 */
import type { DatasetColumnType } from '@dt/contracts'
import { computed } from 'vue'
import { DtInput, DtSwitch } from '@dt/ui'

const props = defineProps<{ dataType: DatasetColumnType }>()

const defaultValue = defineModel<string>('defaultValue', { required: true })
const isRequired = defineModel<boolean>('isRequired', { required: true })

const HINTS: Record<DatasetColumnType, string> = {
  number: '表单默认值按数值解析。无法转换为数值时，默认值留空。',
  string: '录入时预填的默认文本，按原样保存。',
  bool: '输入 true、1、是或 on 时取真值，其他输入取假值。',
}

const hint = computed(() => HINTS[props.dataType])
</script>

<template>
  <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
    <DtInput v-model="defaultValue" label="默认值" :hint="hint" />
    <DtSwitch v-model="isRequired" label="必填" aria-label="录入时这一列必填" />
  </div>
</template>
