<script setup lang="ts">
/**
 * @fileoverview 批量表单的一行：注册表派发的通用控件 + 「混合」徽标。
 * 用户一改即「统一为此值」，由上层写到全部选中节点。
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

// 混合的开关、选项与多属性控件显示主选中的值。
const controlValue = computed(() => {
  if (!props.state.isMixed) return props.state.value
  const type = props.state.field.type
  return ['boolean', 'enum', 'font', 'style'].includes(type)
    ? props.state.value
    : undefined
})

function onUpdate(value: unknown, isContinuous: boolean): void {
  emit('config', path.value, value, isContinuous)
}
/** 字体和样式控件包含多个独立覆盖项，清空子键即恢复继承。 */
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
