<script setup lang="ts">
/** @fileoverview 根据插件配置定义动态生成分组参数表单，支持条件显隐与实时更新。 */
import type {
  EffectPluginConfigField,
  EffectPluginConfigSchema,
  ModelEffectVariable,
} from '@dt/contracts'
import { computed } from 'vue'

import { isFieldVisible } from '../scripts/effectPluginHelpers'
import EffectConfigFieldItem from './EffectConfigFieldItem.vue'

const props = defineProps<{
  schema: EffectPluginConfigSchema | undefined
  modelValue: Readonly<Record<string, unknown>>
  variables?: readonly ModelEffectVariable[] | undefined
  nodeNames?: readonly string[] | undefined
  materialNames?: readonly string[] | undefined
}>()

const emit = defineEmits<{
  'update:modelValue': [next: Record<string, unknown>]
}>()

/** 表单分组结构。 */
interface FieldSection {
  key: string
  label: string
  description: string
  fields: readonly EffectPluginConfigField[]
}

const variableOptions = computed(() =>
  (props.variables ?? []).map((v) => ({
    value: v.key,
    label: v.unit ? `${v.label}（${v.unit}）` : v.label,
  })),
)

/**
 * 按配置分组筛选可见字段并生成表单分区。
 * @param schema 插件配置定义
 * @param model 当前参数值
 */
function buildSections(
  schema: EffectPluginConfigSchema | undefined,
  model: Readonly<Record<string, unknown>>,
): readonly FieldSection[] {
  const visible = (schema?.fields ?? []).filter((f) =>
    isFieldVisible(f, model, model),
  )
  const groups = schema?.groups ?? []
  const used = new Set<string>()
  const out = groups
    .map((g) => {
      const matched = visible.filter((f) => f.group === g.key)
      matched.forEach((f) => used.add(f.key))
      return {
        key: g.key,
        label: g.label,
        description: g.description ?? '',
        fields: matched,
      }
    })
    .filter((sec) => sec.fields.length > 0)
  const rest = visible.filter((f) => !used.has(f.key))
  if (rest.length > 0) {
    out.push({
      key: '__default__',
      label: groups.length > 0 ? '其他参数' : '特效参数',
      description: '',
      fields: rest,
    })
  }
  return out
}

const sections = computed<readonly FieldSection[]>(() =>
  buildSections(props.schema, props.modelValue),
)

/**
 * 更新指定字段的配置值并向外派发。
 * @param key 字段键名
 * @param value 新的字段值
 */
function updateField(key: string, value: unknown): void {
  emit('update:modelValue', { ...props.modelValue, [key]: value })
}
</script>

<template>
  <div class="dt-effect-form">
    <p
      v-if="sections.length === 0"
      class="m-0 py-2 text-xs text-text-secondary"
    >
      该特效无需额外配置参数。
    </p>
    <section
      v-for="sec in sections"
      :key="sec.key"
      class="dt-effect-form__section"
    >
      <header class="dt-effect-form__head">
        <h3 class="m-0 text-xs font-semibold text-text-primary">
          {{ sec.label }}
        </h3>
        <p v-if="sec.description" class="m-0 text-xs text-text-secondary">
          {{ sec.description }}
        </p>
      </header>
      <div class="flex flex-col gap-2.5">
        <EffectConfigFieldItem
          v-for="field in sec.fields"
          :key="field.key"
          :field="field"
          :model-value="modelValue[field.key]"
          :root-config="modelValue"
          :node-names="nodeNames ?? []"
          :material-names="materialNames ?? []"
          :variable-options="variableOptions"
          @update:model-value="updateField(field.key, $event)"
        />
      </div>
    </section>
  </div>
</template>

<style scoped lang="scss">
.dt-effect-form {
  display: flex;
  flex-direction: column;
  gap: 12px;

  &__section {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 10px 12px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-md);
    background: var(--surface-base);
  }

  &__head {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
}
</style>
