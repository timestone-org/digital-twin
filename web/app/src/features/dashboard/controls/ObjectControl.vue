<script setup lang="ts">
/**
 * @fileoverview `type: 'object'` 的控件：按 `fields` 递归摊出子表单。
 * ⚠ 没声明 `fields` 的对象字段降级成 JSON 编辑，绝不静默画成空白——
 * 孪生场景那种 `Vec3` + `Record<string,string>` 混着的形状，两列通用表单表达不了，
 * 但「表达不了」不等于「不给改」。
 */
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

// 子字段的 `when` 判的是**这一块子对象**里的同级取值，不是整块配置
const visibleFields = computed(() => {
  const values = { ...configDefaults(fields.value), ...record.value }
  return formGroups(fields.value, values, root?.value)
})

function writeKey(key: string, next: unknown, isContinuous: boolean): void {
  emit('update', { ...record.value, [key]: next }, isContinuous)
}

/** 读子字段当前值；键缺席时只回显声明缺省，不提前写入配置。 */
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
