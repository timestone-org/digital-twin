<script setup lang="ts">
/** @fileoverview 配置字段控件分发器，按字段类型渲染对应编辑控件，未注册时显示提示。 */
import { getConfigControl } from '@dt/modules'
import { DtNotice } from '@dt/ui'
import { computed, type Component } from 'vue'

import { usesJsonConfigInput } from '../configForm'
import JsonControl from './JsonControl.vue'
import type { ConfigControlEmits, ConfigControlProps } from './controlProps'

const props = defineProps<ConfigControlProps>()
const emit = defineEmits<ConfigControlEmits>()

const depth = computed(() => props.depth ?? 0)

const control = computed<Component | undefined>(() => {
  if (usesJsonConfigInput(props.field, depth.value)) return JsonControl
  return getConfigControl(props.field.type)
})
</script>

<template>
  <component
    :is="control"
    v-if="control"
    :field="field"
    :update-subkey="updateSubkey"
    :control-id="controlId"
    :value="value"
    :depth="depth"
    :disabled="disabled"
    @update="
      (next: unknown, isContinuous: boolean) =>
        emit('update', next, isContinuous)
    "
  />
  <DtNotice v-else intent="warning" icon="alert-triangle">
    「{{ field.label }}」对应的控件类型（{{
      field.type
    }}）未注册，暂不支持编辑。
  </DtNotice>
</template>
