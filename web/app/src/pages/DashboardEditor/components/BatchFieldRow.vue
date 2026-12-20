<script setup lang="ts">
/**
 * @fileoverview 批量配置表单单行字段，渲染配置控件并在值不一致时标记混合状态。
 */
import { DtField, DtTag } from '@dt/ui'
import { computed } from 'vue'

import type { BatchFieldState } from '@/features/dashboard/batchConfig'
import type { ConfigPath } from '@/features/dashboard/configPath'
import ConfigFormField from '@/features/dashboard/controls/ConfigFormField.vue'

const props = defineProps<{ state: BatchFieldState; parentPath?: ConfigPath }>()
const path = computed(() => [
  ...(props.parentPath ?? []),
  props.state.field.key,
])

const emit = defineEmits<{
  config: [path: ConfigPath, value: unknown, isContinuous: boolean]
}>()

const controlValue = computed(() => {
  if (!props.state.isMixed) return props.state.value
  const type = props.state.field.type
  return ['boolean', 'enum', 'font', 'style'].includes(type)
    ? props.state.value
    : undefined
})

/**
 * 向上发送当前字段的配置变更。
 * @param value 新的字段值
 * @param isContinuous 是否为连续调整中的中间值
 */
function onUpdate(value: unknown, isContinuous: boolean): void {
  emit('config', path.value, value, isContinuous)
}
/**
 * 向上发送复合字段子项的配置变更。
 * @param key 子配置项键名
 * @param value 新的子项值
 * @param isContinuous 是否为连续调整中的中间值
 */
function updateSubkey(
  key: string,
  value: unknown,
  isContinuous: boolean,
): void {
  emit('config', [...path.value, key], value, isContinuous)
}
</script>

<template>
  <DtField
    v-if="state.children"
    group
    size="sm"
    class="dt-config-grid__wide"
    :label="state.field.label"
    :help="state.field.help"
    :data-config-key="state.field.key"
    data-config-type="object"
  >
    <div class="dt-config-grid min-w-0 rounded border border-border-subtle p-2">
      <template v-for="group in state.children" :key="group.title">
        <h4
          v-if="state.children.length > 1"
          class="dt-config-subgroup dt-config-grid__wide"
        >
          {{ group.title }}
        </h4>
        <BatchFieldRow
          v-for="child in group.fields"
          :key="child.field.key"
          :state="child"
          :parent-path="path"
          @config="
            (childPath, next, live) => emit('config', childPath, next, live)
          "
        />
      </template>
    </div>
  </DtField>
  <ConfigFormField
    v-else
    :update-subkey="updateSubkey"
    :field="state.field"
    :value="controlValue"
    :depth="path.length - 1"
    @update="onUpdate"
  >
    <template v-if="state.isMixed" #label-extra>
      <DtTag size="sm" intent="warning" data-test="batch-mixed">混合</DtTag>
    </template>
  </ConfigFormField>
</template>
