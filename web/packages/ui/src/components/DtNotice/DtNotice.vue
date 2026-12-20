<script setup lang="ts">
/**
 * @fileoverview 行内提示条组件，用于展示操作反馈与错误原因并按语义自动选择无障碍角色。
 */
import { computed } from 'vue'
import type { DtIntent } from '@dt/contracts'
import DtIcon from '../DtIcon/DtIcon.vue'
import { INTENT_COLORS } from '../../shared/intentColors'

const props = withDefaults(
  defineProps<{ intent?: DtIntent | undefined; icon?: string | undefined }>(),
  { intent: 'info' },
)

const role = computed(() => (props.intent === 'danger' ? 'alert' : 'status'))

const foreground = computed(() => INTENT_COLORS[props.intent].foreground)
</script>

<template>
  <p class="dt-notice" :style="{ '--_foreground': foreground }" :role="role">
    <DtIcon v-if="icon" :name="icon" :size="14" />
    <span><slot /></span>
  </p>
</template>

<style scoped lang="scss">
.dt-notice {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  min-width: 0;

  > .dt-icon {
    margin-block-start: calc((1lh - 14px) / 2);
  }

  > span {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  margin: 0;
  font-size: var(--font-size-compact);
  line-height: 1.6;
  color: var(--_foreground);
}
</style>
