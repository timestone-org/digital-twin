<script setup lang="ts">
/**
 * @fileoverview 单个模块加载或渲染失败时的隔离占位提示组件。
 */
import { DtIcon } from '@dt/ui'

defineProps<{
  /** 失败标题文案。 */
  title: string
  /** 失败原因详情文案；空串表示不展示详情。 */
  detail: string
}>()
</script>

<template>
  <div class="dt-module-fallback" role="alert">
    <DtIcon name="alert-triangle" :size="22" :stroke-width="1.5" />
    <p class="dt-module-fallback__title">{{ title }}</p>
    <p v-if="detail" class="dt-module-fallback__detail" :title="detail">
      {{ detail }}
    </p>
  </div>
</template>

<style scoped lang="scss">
.dt-module-fallback {
  display: flex;
  width: 100%;
  height: 100%;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 8px 12px;
  border: 1px dashed var(--state-danger);
  border-radius: var(--radius-md);
  background: color-mix(in srgb, var(--state-danger) 6%, transparent);
  color: var(--state-danger);
  gap: 4px;
  overflow: hidden;
  text-align: center;

  &__title {
    font-size: 12px;
    font-weight: 600;
  }

  &__detail {
    max-width: 90%;
    color: var(--text-secondary);
    font-size: 11px;
    text-overflow: ellipsis;
    white-space: nowrap;
    overflow: hidden;
  }
}
</style>
