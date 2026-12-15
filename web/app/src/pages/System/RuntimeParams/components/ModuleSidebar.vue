<script setup lang="ts">
/** @fileoverview 左侧业务模块列表，沿用系统配置页主从目录交互。 */
import type { RuntimeParamSection } from '@dt/contracts'
import { DtButton } from '@dt/ui'

import type { RuntimeGroup } from '@/config/runtimeGroups'

defineProps<{
  groups: readonly RuntimeGroup[]
  activeSection: RuntimeParamSection
}>()

const emit = defineEmits<{ select: [section: RuntimeParamSection] }>()
</script>

<template>
  <aside class="module-picker" aria-label="业务模块">
    <div class="module-picker__header">
      <h2>业务模块</h2>
      <span class="tabular-nums">{{ groups.length }} 组</span>
    </div>
    <nav class="module-picker__list" aria-label="参数分组">
      <DtButton
        v-for="group in groups"
        :key="group.section"
        :pressed="activeSection === group.section"
        :icon="group.icon"
        :title="group.label"
        :aria-label="group.label"
        :aria-current="activeSection === group.section ? 'page' : undefined"
        class="module-picker__item"
        block
        @click="emit('select', group.section)"
      >
        <span class="module-picker__name">{{ group.label }}</span>
        <span class="module-picker__meta">{{ group.summary }}</span>
      </DtButton>
    </nav>
  </aside>
</template>

<style scoped lang="scss">
.module-picker {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--surface-sunken);
}

.module-picker__header {
  display: flex;
  flex: none;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 1rem 1rem 0.75rem;
  border-block-end: 1px solid var(--border-subtle);
  color: var(--text-secondary);
  font-size: var(--font-size-caption);

  h2 {
    margin: 0;
    color: var(--text-title);
    font-size: var(--font-size-section);
  }
}

.module-picker__list {
  display: grid;
  flex: 1;
  min-height: 0;
  align-content: start;
  gap: 0.25rem;
  padding: 0.5rem;
  overflow-y: auto;
}

.module-picker__item {
  justify-content: flex-start;
  min-height: 3.375rem;
  text-align: start;
}

.module-picker__name,
.module-picker__meta {
  display: block;
  overflow: hidden;
  line-height: var(--line-height-body);
  text-overflow: ellipsis;
}

.module-picker__name {
  font-size: var(--font-size-body);
}

.module-picker__meta {
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
  font-weight: 400;
}
</style>
