<script setup lang="ts">
/** @fileoverview 颜色类型配置项控件，支持主题色板与连续取色输入。 */
import { readText } from '@dt/modules'
import { DtColorInput } from '@dt/ui'
import { computed } from 'vue'

import type { ConfigControlEmits, ConfigControlProps } from './controlProps'

const props = defineProps<ConfigControlProps>()
const emit = defineEmits<ConfigControlEmits>()

// 主题令牌色板
const THEME_SWATCHES: readonly string[] = [
  '--accent-primary',
  '--accent-secondary',
  '--state-success',
  '--state-warning',
  '--state-danger',
  '--state-info',
  '--text-primary',
  '--text-secondary',
]

const color = computed(() => readText(props.value))
</script>

<template>
  <DtColorInput
    :control-id="controlId"
    :aria-label="field.label"
    :model-value="color"
    size="sm"
    :disabled="disabled"
    :placeholder="field.placeholder"
    :swatches="THEME_SWATCHES"
    @update:model-value="emit('update', $event, true)"
  />
</template>
