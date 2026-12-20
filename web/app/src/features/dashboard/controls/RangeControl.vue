<script setup lang="ts">
/** @fileoverview 范围数值配置项控件，通过滑杆进行连续数值调节。 */
import { readNumber } from '@dt/modules'
import { DtSlider } from '@dt/ui'
import { computed } from 'vue'

import { rangeOf } from './coerce'
import type { ConfigControlEmits, ConfigControlProps } from './controlProps'

const props = defineProps<ConfigControlProps>()
const emit = defineEmits<ConfigControlEmits>()

const range = computed(() => rangeOf(props.field))
const current = computed(() => readNumber(props.value, range.value.min ?? 0))
</script>

<template>
  <DtSlider
    :id="controlId"
    :model-value="current"
    :range="range"
    size="sm"
    :disabled="disabled === true"
    show-value
    @update:model-value="emit('update', $event, true)"
  />
</template>
