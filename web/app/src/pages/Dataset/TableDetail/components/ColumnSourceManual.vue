<script setup lang="ts">
/** @fileoverview 人工录入来源配置区块，维护默认值与必填开关。 */
import type { DatasetColumnType } from '@dt/contracts'
import { computed } from 'vue'
import { DtInput, DtSwitch } from '@dt/ui'

const props = defineProps<{ dataType: DatasetColumnType }>()

const defaultValue = defineModel<string>('defaultValue', { required: true })
const isRequired = defineModel<boolean>('isRequired', { required: true })

// 各数据类型的默认值输入提示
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
