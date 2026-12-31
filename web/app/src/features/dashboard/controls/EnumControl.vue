<script setup lang="ts">
/** @fileoverview 枚举类型配置项控件，以下拉选项形式编辑枚举值。 */
import { DtSelect } from '@dt/ui'
import { computed } from 'vue'

import { optionKey, optionValueOf, optionsOf } from './coerce'
import type { ConfigControlEmits, ConfigControlProps } from './controlProps'

const props = defineProps<ConfigControlProps>()
const emit = defineEmits<ConfigControlEmits>()

const options = computed(() => optionsOf(props.field))
const current = computed(() => optionKey(props.value))

/**
 * 提交选中的枚举选项值。
 * @param raw 选项键值文本
 */
function pick(raw: string): void {
  emit('update', optionValueOf(props.field, raw), false)
}
</script>

<template>
  <DtSelect
    :control-id="controlId"
    :model-value="current"
    :options="options"
    size="sm"
    :disabled="disabled"
    :aria-label="field.label"
    @update:model-value="pick"
  />
</template>
