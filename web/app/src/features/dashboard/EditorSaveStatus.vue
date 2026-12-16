<script setup lang="ts">
/**
 * @fileoverview 编辑器顶栏的定宽保存状态槽：在「已保存 / 未保存 / 版本已过期」之间
 * 原地切换，避免状态标签动态插入/移除引起工具栏按钮横向漂移。
 */
import { DtTag } from '@dt/ui'
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    isDirty: boolean
    hasConflict?: boolean
    /** 含「版本已过期」状态时按 5 字固定槽宽；仅两态的工具栏按 3 字留宽。 */
    allowConflict?: boolean
  }>(),
  { hasConflict: false, allowConflict: false },
)

const statusKind = computed<'conflict' | 'dirty' | 'saved'>(() => {
  if (props.hasConflict) return 'conflict'
  if (props.isDirty) return 'dirty'
  return 'saved'
})
</script>

<template>
  <span
    class="dt-save-status"
    :class="{ 'dt-save-status--wide': allowConflict }"
    role="status"
    aria-live="polite"
    data-test="save-status"
  >
    <DtTag v-if="statusKind === 'conflict'" size="sm" intent="danger">
      版本已过期
    </DtTag>
    <DtTag v-else-if="statusKind === 'dirty'" size="sm" intent="warning">
      <span
        class="dt-save-status__dot dt-save-status__dot--warning"
        aria-hidden="true"
      />
      未保存
    </DtTag>
    <span v-else class="dt-save-status__saved">
      <span
        class="dt-save-status__dot dt-save-status__dot--saved"
        aria-hidden="true"
      />
      已保存
    </span>
  </span>
</template>

<style scoped lang="scss">
// ⚠ 必须定宽且不可收缩：工具栏右对齐，状态宽度一变，其左侧整排按钮都会横向跳动。
.dt-save-status {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 4.375rem;
  height: 20px;

  &--wide {
    width: 5.25rem;
  }

  &__saved {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 20px;
    padding: 0 8px;
    border: 1px solid transparent;
    border-radius: var(--radius-pill);
    color: var(--text-secondary);
    font-size: var(--font-size-caption);
    line-height: 1.4;
    white-space: nowrap;
  }

  &__dot {
    flex: none;
    width: 6px;
    height: 6px;
    border-radius: var(--radius-pill);

    &--saved {
      background: rgba(var(--state-success-rgb), 0.75);
    }

    &--warning {
      background: var(--state-warning);
    }
  }
}
</style>
