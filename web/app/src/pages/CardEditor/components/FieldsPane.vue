<script setup lang="ts">
/** @fileoverview 自定义卡片编辑器的字段表单栏，用于展示并编辑当前选中部件或数据格的属性。 */
import type { ConfigField } from '@dt/contracts'
import { DtEmpty, DtHelpTip } from '@dt/ui'
import { configDefaults } from '@dt/modules'
import { computed, inject } from 'vue'

import { CONFIG_FORM_ROOT, formGroups } from '@/features/dashboard/configForm'
import ConfigFormField from '@/features/dashboard/controls/ConfigFormField.vue'

const props = defineProps<{
  /** 当前选中项的字段声明列表，未选中时为空。 */
  schema: readonly ConfigField[]
  /** 当前选中项的字段取值。 */
  row: Record<string, unknown>
  title: string
  help: string
}>()

const emit = defineEmits<{ update: [key: string, value: unknown] }>()

const values = computed(() => ({
  ...configDefaults(props.schema),
  ...props.row,
}))
const root = inject(CONFIG_FORM_ROOT, null)
const groups = computed(() =>
  formGroups(props.schema, values.value, root?.value),
)
</script>

<template>
  <div
    class="ce-fields flex h-full min-h-0 flex-col gap-3 overflow-y-auto pr-1"
  >
    <DtEmpty
      v-if="schema.length === 0"
      icon="settings"
      title="选择配置项"
      hint="请从左侧选择部件或数据格。"
    />
    <template v-else>
      <div class="flex items-center gap-1.5">
        <h3 class="ce-fields__head">{{ title }}</h3>
        <DtHelpTip v-if="help !== ''" :text="help" :label="`${title}说明`" />
      </div>
      <div v-for="group in groups" :key="group.title" class="dt-config-grid">
        <h4
          v-if="groups.length > 1"
          class="dt-config-subgroup dt-config-grid__wide"
        >
          {{ group.title }}
        </h4>
        <ConfigFormField
          v-for="field in group.fields"
          :key="field.key"
          :field="field"
          :value="values[field.key]"
          :depth="0"
          @update="(value) => emit('update', field.key, value)"
        />
      </div>
    </template>
  </div>
</template>

<style scoped lang="scss">
.ce-fields {
  container-type: inline-size;
}

.ce-fields__head {
  margin: 0;
  color: var(--text-disabled);
  font-size: var(--font-size-caption);
  letter-spacing: 0.06em;
}
</style>
