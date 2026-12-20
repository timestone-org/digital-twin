<script setup lang="ts">
/** @fileoverview 文本类型配置项控件，支持连续文本输入。 */
import { readText } from '@dt/modules'
import { DtInput } from '@dt/ui'
import { computed } from 'vue'

import type { ConfigControlEmits, ConfigControlProps } from './controlProps'

const props = defineProps<ConfigControlProps>()
const emit = defineEmits<ConfigControlEmits>()

const text = computed(() => readText(props.value))
</script>

<template>
  <DtInput
    :id="controlId"
    :model-value="text"
    size="sm"
    :disabled="disabled"
    :placeholder="field.placeholder"
    @update:model-value="emit('update', $event, true)"
  />
</template>
