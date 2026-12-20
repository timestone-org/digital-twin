<script setup lang="ts">
/** @fileoverview 对象类型配置项控件，按字段定义渲染子表单，未定义子字段时提供 JSON 编辑。 */
import type { ConfigField } from '@dt/contracts'
import { configDefaults, readRecord } from '@dt/modules'
import { computed, inject } from 'vue'

import { CONFIG_FORM_ROOT, formGroups } from '@/features/dashboard/configForm'
import ConfigFormField from './ConfigFormField.vue'
import JsonControl from './JsonControl.vue'
import type { ConfigControlEmits, ConfigControlProps } from './controlProps'

const props = defineProps<ConfigControlProps>()
const emit = defineEmits<ConfigControlEmits>()

const record = computed(() => readRecord(props.value))
const fields = computed(() => props.field.fields ?? [])
const depth = computed(() => (props.depth ?? 0) + 1)
const root = inject(CONFIG_FORM_ROOT, null)

const visibleFields = computed(() => {
  const values = { ...configDefaults(fields.value), ...record.value }
  return formGroups(fields.value, values, root?.value)
})

/**
 * 更新对象配置中的单个子键。
 * @param key 子键名称
 * @param next 新的子键值
 * @param isContinuous 是否为连续输入
 */
function writeKey(key: string, next: unknown, isContinuous: boolean): void {
  emit('update', { ...record.value, [key]: next }, isContinuous)
}

/**
 * 读取子字段当前值或默认显示值。
 * @param field 子字段定义
 */
function readField(field: ConfigField): unknown {
  return Object.hasOwn(record.value, field.key)
    ? record.value[field.key]
    : field.default
}
</script>

<template>
  <JsonControl
    v-if="fields.length === 0"
    :control-id="controlId"
    :field="field"
    :value="value"
    :depth="depth"
    :disabled="disabled"
    @update="(next: unknown, live: boolean) => emit('update', next, live)"
  />
  <div v-else class="min-w-0 rounded border border-border-subtle p-2">
    <div class="dt-config-grid">
      <template v-for="group in visibleFields" :key="group.title">
        <h4
          v-if="visibleFields.length > 1"
          class="dt-config-subgroup dt-config-grid__wide"
        >
          {{ group.title }}
        </h4>
        <ConfigFormField
          v-for="sub in group.fields"
          :key="sub.key"
          :field="sub"
          :value="readField(sub)"
          :depth="depth"
          :disabled="disabled"
          @update="(next, live) => writeKey(sub.key, next, live)"
        />
      </template>
    </div>
  </div>
</template>
