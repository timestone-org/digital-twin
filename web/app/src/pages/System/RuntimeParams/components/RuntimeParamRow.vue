<script setup lang="ts">
/** @fileoverview 运行参数编辑表单项，展示参数元信息、输入控件及默认值操作。 */
import { computed } from 'vue'
import type { RuntimeParamItem } from '@dt/contracts'
import { DtButton, DtInput, DtNumberInput, DtSwitch, DtTag } from '@dt/ui'

import {
  formatParamAudit,
  formatRuntimeParamValue,
} from '../scripts/runtimeParamsMeta'
import ParamTierTag from './ParamTierTag.vue'

const props = defineProps<{
  item: RuntimeParamItem
  draft: string | number | boolean | undefined
  disabled: boolean
}>()

const emit = defineEmits<{ change: [value: number | boolean | string] }>()

const range = computed(() => ({
  min: props.item.minimum,
  max: props.item.maximum,
  step: props.item.step,
}))
const auditText = computed(() => formatParamAudit(props.item))

/**
 * 处理数值输入变更并忽略空值。
 * @param value 新输入的数值
 */
function onNumber(value: number | undefined): void {
  if (value === undefined) return
  emit('change', value)
}
</script>

<template>
  <div
    class="flex min-w-0 flex-col gap-2 rounded-md border border-border-subtle bg-surface-raised px-3.5 py-3"
  >
    <div class="flex flex-wrap items-center gap-2">
      <span class="text-sm font-semibold text-text-title">{{
        item.label
      }}</span>
      <ParamTierTag :tier="item.tier" :data-test="`tier-${item.key}`" />
      <DtTag
        v-if="item.overridden"
        size="sm"
        intent="info"
        data-test="overridden-flag"
      >
        已覆盖
      </DtTag>
    </div>

    <div class="flex items-center gap-2">
      <DtSwitch
        v-if="item.kind === 'switch'"
        :model-value="Boolean(draft)"
        :disabled="disabled"
        :aria-label="item.label"
        :data-test="`field-${item.key}`"
        @update:model-value="emit('change', $event)"
      />
      <DtInput
        v-else-if="item.kind === 'text'"
        :model-value="String(draft ?? '')"
        :disabled="disabled"
        :aria-label="item.label"
        :data-test="`field-${item.key}`"
        @update:model-value="emit('change', $event)"
      />
      <DtNumberInput
        v-else
        :model-value="Number(draft ?? 0)"
        :range="range"
        :unit="item.unit"
        :disabled="disabled"
        :aria-label="item.label"
        :data-test="`field-${item.key}`"
        @update:model-value="onNumber"
      />
    </div>

    <p class="m-0 text-xs leading-relaxed text-text-secondary">
      {{ item.hint }}
    </p>
    <div
      class="mt-auto flex flex-wrap items-center gap-2 border-t border-border-subtle pt-2 text-2xs text-text-disabled"
    >
      <DtTag size="sm" class="max-w-full break-all" mono>{{
        item.envName
      }}</DtTag>
      <span class="break-all font-mono tabular-nums"
        >默认 {{ formatRuntimeParamValue(item.defaultValue) }}</span
      >
      <DtButton
        v-if="draft !== item.defaultValue && !disabled"
        size="sm"
        variant="ghost"
        intent="neutral"
        @click="emit('change', item.defaultValue)"
        >使用默认值</DtButton
      >
      <span v-if="auditText">{{ auditText }}</span>
    </div>
  </div>
</template>
