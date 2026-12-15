<script setup lang="ts">
/** @fileoverview 运行参数取值展示：开关走语义标签，数值与文本走等宽数字对比。 */
import { computed } from 'vue'
import type { RuntimeParamItem } from '@dt/contracts'
import { DtTag } from '@dt/ui'

import { formatRuntimeParamValue } from '../scripts/runtimeParamsMeta'

const props = defineProps<{
  item: RuntimeParamItem
  mode: 'current' | 'default'
}>()

const raw = computed(() =>
  props.mode === 'current' ? props.item.value : props.item.defaultValue,
)
const text = computed(() => formatRuntimeParamValue(raw.value))
const isSwitch = computed(() => props.item.kind === 'switch')
const isHighlighted = computed(
  () => props.mode === 'current' && props.item.overridden,
)
const switchIntent = computed(() => {
  if (props.mode === 'default') return 'neutral'
  return raw.value ? 'success' : 'neutral'
})
</script>

<template>
  <DtTag v-if="isSwitch" size="sm" :intent="switchIntent">{{ text }}</DtTag>
  <span
    v-else
    class="inline-flex flex-wrap items-baseline gap-1 break-all whitespace-normal font-mono tabular-nums"
    :class="
      mode === 'default'
        ? 'text-text-secondary'
        : isHighlighted
          ? 'font-semibold text-accent-on-surface'
          : 'text-text-primary'
    "
  >
    <span>{{ text }}</span>
    <span v-if="item.unit" class="font-sans text-2xs text-text-secondary">{{
      item.unit
    }}</span>
  </span>
</template>
