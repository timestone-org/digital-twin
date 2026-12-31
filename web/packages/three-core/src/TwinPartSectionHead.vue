<script setup lang="ts">
/** @fileoverview 部件详情的分区标题与辅助说明。 */
defineProps<{ title: string; hint: string; tableLayout?: boolean }>()
</script>

<template>
  <header v-if="tableLayout" class="module-title-bar">
    <span class="panel-bar" aria-hidden="true" />
    <h3 class="module-title-bar__text">{{ title }}</h3>
    <span class="module-title-bar__rule" aria-hidden="true" />
    <span class="module-title-bar__extra section-hint">{{ hint }}</span>
  </header>
  <header v-else class="twin-part-section-head">
    <h3>{{ title }}</h3>
    <span v-if="hint">{{ hint }}</span>
  </header>
</template>

<style scoped lang="scss">
@use '@dt/ui/mixins/dashboard-dialog' as dashboard;
@include dashboard.section-title;
.section-hint {
  font-size: 12px;
  color: var(--text-secondary);
}

.twin-part-section-head {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 12px;
  min-height: 44px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border-subtle);
  background: color-mix(in srgb, var(--tp-accent) 5%, var(--surface-panel));

  h3 {
    margin: 0;
    color: var(--text-title);
    font-size: var(--font-size-body);
    font-weight: 600;
    letter-spacing: 0.04em;
    display: flex;
    align-items: center;
    gap: 9px;
    &::before {
      content: '';
      width: 3px;
      height: 1em;
      border-radius: 2px;
      background: var(--tp-accent);
    }
  }

  span {
    color: var(--text-secondary);
    font-size: var(--font-size-caption);
  }
}
</style>
