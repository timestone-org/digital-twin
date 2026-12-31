<script setup lang="ts">
/** @fileoverview 模型与推理档位选择器；仅有一路模型时隐藏，未就绪模型以禁用项展示。 */
import { computed } from 'vue'
import type { AssistantModelProfile, DtSelectOption } from '@dt/contracts'
import { DtSelect } from '@dt/ui'

import type { ModelChoice } from '@/composables/useAiPanel'

const props = defineProps<{
  models: readonly AssistantModelProfile[]
  choice: ModelChoice
  disabled?: boolean | undefined
}>()

const emit = defineEmits<{ pick: [value: ModelChoice] }>()

const isShown = computed(() => props.models.length > 1)

const profileOptions = computed<DtSelectOption[]>(() =>
  props.models.map((one) => ({
    value: one.id,
    label: one.is_ready ? one.label : `${one.label}（未登录）`,
    disabled: !one.is_ready,
  })),
)

const current = computed(() =>
  props.models.find((one) => one.id === props.choice.profile),
)

const effortOptions = computed<DtSelectOption[]>(() =>
  (current.value?.efforts ?? []).map((one) => ({ value: one, label: one })),
)

/**
 * 切换选中的模型并重置推理档位。
 * @param value 目标模型标识
 */
function pickProfile(value: string): void {
  if (props.disabled) return
  emit('pick', { profile: value, effort: '' })
}

/**
 * 切换当前模型的推理档位。
 * @param value 目标推理档位
 */
function pickEffort(value: string): void {
  if (props.disabled) return
  emit('pick', { profile: props.choice.profile, effort: value })
}
</script>

<template>
  <div v-if="isShown" class="ai-model">
    <DtSelect
      :model-value="choice.profile"
      :options="profileOptions"
      :disabled="disabled"
      size="sm"
      aria-label="选模型"
      @update:model-value="pickProfile"
    />
    <DtSelect
      v-if="effortOptions.length > 0"
      :model-value="choice.effort"
      :options="effortOptions"
      :disabled="disabled"
      size="sm"
      aria-label="选推理档位"
      @update:model-value="pickEffort"
    />
  </div>
</template>

<style scoped lang="scss">
.ai-model {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  max-width: 14rem;
}
</style>
