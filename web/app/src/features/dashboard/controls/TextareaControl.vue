<script setup lang="ts">
/** @fileoverview `textarea` 类型配置控件，用于多行文本配置项编辑。 */
import { readText } from '@dt/modules'
import { DtTextarea } from '@dt/ui'
import { computed } from 'vue'

import type { ConfigControlEmits, ConfigControlProps } from './controlProps'

const props = defineProps<ConfigControlProps>()
const emit = defineEmits<ConfigControlEmits>()

const text = computed(() => readText(props.value))
</script>

<template>
  <DtTextarea
    :id="controlId"
    :model-value="text"
    size="sm"
    rows="3"
    :disabled="disabled === true"
    :placeholder="field.placeholder"
    @update:model-value="emit('update', $event, true)"
  />
</template>
