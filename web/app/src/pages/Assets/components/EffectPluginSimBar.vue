<script setup lang="ts">
/**
 * @fileoverview 配置台共用的快捷预设按钮与实时参数模拟滑块面板。
 */
import type { EffectPluginPreset, ModelEffectVariable } from '@dt/contracts'
import { DtButton, DtSelect, DtSlider, DtSwitch } from '@dt/ui'

const props = defineProps<{
  presets?: readonly EffectPluginPreset[] | undefined
  variables: readonly ModelEffectVariable[]
  modelValue: Readonly<Record<string, number>>
}>()

const emit = defineEmits<{
  'update:modelValue': [next: Record<string, number>]
  applyPreset: [preset: EffectPluginPreset]
}>()

/**
 * 更新指定模拟参数的当前值。
 * @param key 参数键名
 * @param val 新的参数数值
 */
function setVar(key: string, val: number): void {
  emit('update:modelValue', { ...props.modelValue, [key]: val })
}

/**
 * 计算数值滑块的最小、最大值与步长。
 * @param variable 变量定义
 * @param current 当前数值
 */
function sliderRange(
  variable: ModelEffectVariable,
  current: number,
): { min: number; max: number; step: number } {
  const min = variable.min ?? Math.min(0, current)
  const max = variable.max ?? Math.max(100, current)
  const safeMax = max > min ? max : min + 100
  const span = safeMax - min
  const step = variable.step ?? (span <= 2 ? 0.05 : span <= 20 ? 0.5 : 1)
  return { min, max: safeMax, step }
}

/**
 * 将枚举变量选项转换为下拉框选项。
 * @param variable 变量定义
 */
function enumOptions(
  variable: ModelEffectVariable,
): { value: string; label: string }[] {
  return (variable.options ?? []).map((opt) => ({
    value: String(opt.value),
    label: opt.label,
  }))
}

/**
 * 处理枚举选项变更并写入对应数值。
 * @param key 变量键名
 * @param raw 选中的字符串值
 */
function onEnumSelect(key: string, raw: string): void {
  const num = Number(raw)
  setVar(key, Number.isFinite(num) ? num : 0)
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
        实时参数模拟（仅预览）
      </h3>
      <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <template v-for="v in variables" :key="v.key">
          <DtSwitch
            v-if="v.kind === 'boolean'"
            :model-value="(modelValue[v.key] ?? 0) >= 0.5"
            :label="v.label"
            size="sm"
            @update:model-value="setVar(v.key, $event ? 1 : 0)"
          />
          <DtSelect
            v-else-if="v.kind === 'enum' && (v.options?.length ?? 0) > 0"
            :model-value="String(modelValue[v.key] ?? v.defaultValue ?? 0)"
            :label="v.label"
            :options="enumOptions(v)"
            size="sm"
            @update:model-value="onEnumSelect(v.key, $event)"
          />
          <DtSlider
            v-else
            :model-value="modelValue[v.key] ?? 0"
            :label="v.label"
            :unit="v.unit || undefined"
            size="sm"
            :range="sliderRange(v, modelValue[v.key] ?? 0)"
            @update:model-value="setVar(v.key, $event)"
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
