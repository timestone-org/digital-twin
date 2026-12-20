<script setup lang="ts">
/**
 * @fileoverview 数据卡片状态徽标部件的渲染组件，展示状态指示及可选覆盖文案。
 */
import { computed } from 'vue'

import type { CardPartProps } from '../../../../cardParts/types'
import { readEnum, readText } from '../../../../shared/config'
import { cellState, reasonOf } from '../../../../shared/slotState'
import StatusBadge from '../../../../shared/StatusBadge.vue'
import { toDeviceStatus } from '../../../../shared/status'

const props = defineProps<CardPartProps>()

const STYLES = ['outline', 'solid', 'dot'] as const // 徽标样式

const status = computed(() => toDeviceStatus(props.cell.values.state))

const slotState = computed(() =>
  cellState(
    props.meta.slots.state,
    props.cell.values.state,
    props.meta.hasSlots,
  ),
)

const statusReason = computed(() =>
  props.meta.hasSlots && slotState.value !== 'ok'
    ? reasonOf(slotState.value, props.meta.slots.state)
    : '',
)

const look = computed(() => readEnum(props.part.style, STYLES, 'outline'))

/** 徽标覆盖文案属性。 */
const labelProp = computed<{ label?: string }>(() => {
  if (look.value === 'dot') return { label: '' }
  const text = readText(props.part.text)
  return text === '' ? {} : { label: text }
})
</script>

<template>
  <span class="dc-badge" :class="`dc-badge--${look}`">
    <span
      v-if="statusReason !== ''"
      class="dc-badge__status"
      :class="`dc-badge__status--${slotState}`"
      :title="statusReason"
      >{{ cell.format.emptyText }}</span
    >
    <StatusBadge v-else :status="status" v-bind="labelProp" />
  </span>
</template>

<style scoped lang="scss">
.dc-badge {
  display: inline-flex;
  min-width: 0;
}

.dc-badge__status {
  color: var(--text-disabled);
  font-size: 12px;
}

.dc-badge__status--pending {
  color: var(--text-secondary);
  opacity: 0.7;
}

.dc-badge__status--error {
  color: var(--state-danger);
}

.dc-badge--solid :deep(.dt-status-badge) {
  border-color: transparent;
  background: color-mix(in srgb, currentColor 18%, transparent);
}

.dc-badge--dot :deep(.dt-status-badge) {
  padding: 3px;
}

.dc-badge--dot :deep(.dt-status-badge__label) {
  display: none;
}
</style>
