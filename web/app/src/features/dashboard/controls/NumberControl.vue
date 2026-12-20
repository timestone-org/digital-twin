<script setup lang="ts">
/** @fileoverview 数值类型配置项控件，留空时提交未配置状态。 */
import { DtNumberInput } from '@dt/ui'
import { computed } from 'vue'

import { rangeOf } from './coerce'
import type { ConfigControlEmits, ConfigControlProps } from './controlProps'

const props = defineProps<ConfigControlProps>()
const emit = defineEmits<ConfigControlEmits>()

const current = computed<number | undefined>(() =>
  typeof props.value === 'number' && Number.isFinite(props.value)
    ? props.value
    : undefined,
)
const range = computed(() => rangeOf(props.field))
</script>

<template>
  <DtNumberInput
    :id="controlId"
    :model-value="current"
    :range="range"
    size="sm"
    :disabled="disabled"
    @update:model-value="emit('update', $event, true)"
  />
</template>
