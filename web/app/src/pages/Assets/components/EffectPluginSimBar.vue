<script setup lang="ts">
/**
 * @fileoverview 试演台共用的快捷预设按钮与实时变量模拟滑块面板。
 */
import type { EffectPluginPreset, ModelEffectVariable } from '@dt/contracts'
import { DtButton, DtNumberInput, DtSwitch } from '@dt/ui'

const props = defineProps<{
  presets?: readonly EffectPluginPreset[] | undefined
  variables: readonly ModelEffectVariable[]
  modelValue: Readonly<Record<string, number>>
}>()

const emit = defineEmits<{
  'update:modelValue': [next: Record<string, number>]
  applyPreset: [preset: EffectPluginPreset]
}>()

function setVar(key: string, val: number): void {
  emit('update:modelValue', { ...props.modelValue, [key]: val })
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <div
      v-if="(presets?.length ?? 0) > 0"
      class="flex flex-wrap items-center gap-1.5"
    >
      <span class="text-xs text-text-secondary">快捷预设：</span>
      <DtButton
        v-for="preset in presets ?? []"
        :key="preset.key"
        size="sm"
        variant="soft"
        @click="emit('applyPreset', preset)"
      >
        {{ preset.label }}
      </DtButton>
    </div>

    <section v-if="variables.length > 0" class="dt-sim-bar">
      <h3 class="m-0 text-xs font-semibold text-text-primary">
        实时变量模拟（预览不落库）
      </h3>
      <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <template v-for="v in variables" :key="v.key">
          <DtSwitch
            v-if="v.kind === 'boolean'"
            :model-value="(modelValue[v.key] ?? 0) >= 0.5"
            :label="v.label"
            size="sm"
            @update:model-value="setVar(v.key, $event ? 1 : 0)"
          />
          <DtNumberInput
            v-else
            :model-value="modelValue[v.key] ?? 0"
            :label="v.unit ? `${v.label}（${v.unit}）` : v.label"
            size="sm"
            :range="{ min: v.min ?? 0, max: v.max ?? 100, step: v.step ?? 1 }"
            @update:model-value="setVar(v.key, $event ?? 0)"
          />
        </template>
      </div>
    </section>
  </div>
</template>

<style scoped lang="scss">
.dt-sim-bar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-sunken);
}
</style>
