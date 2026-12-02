<script setup lang="ts">
/** @fileoverview 关联字段标签、按需说明和实际输入，并在嵌套配置中沿用相同排版。 */
import { DtField } from '@dt/ui'
import { computed } from 'vue'
import { isWideConfigField, usesJsonConfigInput } from '../configForm'
import ConfigFieldControl from './ConfigFieldControl.vue'
import type { ConfigControlEmits, ConfigControlProps } from './controlProps'

const props = defineProps<ConfigControlProps>()
const emit = defineEmits<ConfigControlEmits>()

const isGroup = computed(() => {
  const { type, fields } = props.field
  return (
    type === 'font' ||
    type === 'style' ||
    (!usesJsonConfigInput(props.field, props.depth ?? 0) &&
      (type === 'array' || (type === 'object' && Boolean(fields?.length))))
  )
})
</script>

<template>
  <DtField
    :label="field.label"
    :help="field.help"
    :group="isGroup"
    :inline="field.type === 'boolean'"
    :class="{
      'dt-config-grid__wide': isWideConfigField(field),
      'dt-config-toggle': field.type === 'boolean',
    }"
    :data-config-key="field.key"
    :data-config-type="field.type"
    size="sm"
  >
    <template v-if="$slots['label-extra']" #label-extra
      ><slot name="label-extra"
    /></template>
    <template #default="{ id }">
      <ConfigFieldControl
        :field="field"
        :update-subkey="updateSubkey"
        :value="value"
        :depth="depth"
        :disabled="disabled"
        :control-id="id"
        @update="(next, live) => emit('update', next, live)"
      />
    </template>
  </DtField>
</template>
