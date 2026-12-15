<script setup lang="ts">
/** @fileoverview 右侧当前参数分组的标题、自定义统计与生效说明。 */
import { DtIcon, DtTag } from '@dt/ui'

import type { RuntimeGroup } from '@/config/runtimeGroups'

defineProps<{
  group: RuntimeGroup
  totalCount: number
  customCount: number
  loading: boolean
  hasError: boolean
}>()
</script>

<template>
  <header class="group-header">
    <span class="group-header__icon">
      <DtIcon :name="group.icon" :size="20" />
    </span>
    <div class="min-w-0 flex-1">
      <div class="flex flex-wrap items-center gap-2">
        <h2 class="group-header__title">{{ group.label }}</h2>
        <DtTag v-if="!loading && !hasError" size="sm" intent="neutral">
          共 {{ totalCount }} 项
        </DtTag>
        <DtTag v-if="customCount > 0" size="sm" intent="info">
          {{ customCount }} 项已自定义
        </DtTag>
        <DtTag
          v-else-if="!loading && !hasError && totalCount > 0"
          size="sm"
          intent="success"
        >
          全部跟随环境默认
        </DtTag>
      </div>
      <p class="m-0 mt-1.5 text-xs leading-relaxed text-text-secondary">
        {{ group.intro }}
      </p>
    </div>
  </header>
</template>

<style scoped lang="scss">
.group-header {
  display: flex;
  flex: none;
  align-items: flex-start;
  gap: 0.75rem;
  padding: 1rem 1.25rem;
  border-block-end: 1px solid var(--border-subtle);
}

.group-header__icon {
  display: grid;
  flex: none;
  width: 2.5rem;
  height: 2.5rem;
  place-items: center;
  border-radius: var(--radius-md);
  background: var(--surface-raised);
  color: var(--accent-on-surface);
}

.group-header__title {
  margin: 0;
  color: var(--text-title);
  font-family: var(--font-display);
  font-size: var(--font-size-dialog);
  font-weight: 600;
  line-height: var(--line-height-heading);
}
</style>
