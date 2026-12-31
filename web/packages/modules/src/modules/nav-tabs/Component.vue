<script setup lang="ts">
/** @fileoverview nav-tabs 互斥页签栏组件，负责渲染页签并上抛选择联动事件。 */
import type { InteractionEvent, ModuleMeta } from '@dt/contracts'
import { DtIcon } from '@dt/ui'
import { computed, ref, watch } from 'vue'

import { boundTabIndex, readTabsSpec } from './look'

const props = defineProps<{
  config: Record<string, unknown>
  values: Record<string, unknown>
  meta?: ModuleMeta
}>()

const emit = defineEmits<{ interaction: [event: InteractionEvent] }>()

const spec = computed(() => readTabsSpec(props.config))

const picked = ref<number | null>(null)

const boundAt = computed(() =>
  boundTabIndex(spec.value.items, props.meta?.activeValue ?? ''),
)

watch(
  () =>
    [spec.value.activeAt, boundAt.value, props.meta?.holdActiveValue] as const,
  () => {
    picked.value = null
  },
)

const activeAt = computed(() => {
  const at = picked.value
  if (at !== null && at < spec.value.items.length) return at
  return boundAt.value >= 0 ? boundAt.value : spec.value.activeAt
})

/**
 * 处理页签点击，更新本地选中状态并上抛联动事件。
 * @param at 被点击页签的 0 基下标
 */
function onPick(at: number): void {
  const tab = spec.value.items[at]
  if (tab === undefined || tab.isDisabled) return
  if (!props.meta?.holdActiveValue) picked.value = at
  if (tab.emitValue === '') return
  emit('interaction', { event: 'select', value: tab.emitValue })
}
</script>

<template>
  <div class="dt-tabs-host" :style="spec.hostStyle">
    <div
      class="dt-tabs"
      :class="spec.classes"
      :style="spec.vars"
      role="group"
      aria-label="页签栏"
    >
      <button
        v-for="(tab, at) in spec.items"
        :key="tab.key"
        type="button"
        class="dt-tabs__item"
        :class="{ 'is-active': at === activeAt }"
        :aria-pressed="at === activeAt"
        :disabled="tab.isDisabled"
        @click.stop="onPick(at)"
      >
        <DtIcon
          v-if="tab.icon !== ''"
          :name="tab.icon"
          :size="spec.iconSize"
          class="dt-tabs__icon"
        />
        <span class="dt-tabs__label">{{ tab.label }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped lang="scss">
@use './variants';

.dt-tabs-host {
  display: flex;
  width: 100%;
  height: 100%;
  min-height: 0;
}

.dt-tabs {
  display: inline-flex;
  max-width: 100%;
  max-height: 100%;
  box-sizing: border-box;
  padding: var(--tab-pad);
  border: var(--tab-border-w) solid transparent;
  border-radius: var(--tab-radius);
  gap: var(--tab-gap);
}

.dt-tabs--fill {
  width: 100%;
  height: 100%;
}

.dt-tabs--row {
  flex-direction: row;
  align-items: stretch;
}

.dt-tabs--column {
  flex-direction: column;
  align-items: stretch;
}

.dt-tabs--stretch .dt-tabs__item {
  flex: 1 1 0;
  min-width: 0;
}

.dt-tabs__item {
  position: relative;
  display: inline-flex;
  min-width: 0;
  box-sizing: border-box;
  align-items: center;
  justify-content: center;
  padding: var(--tab-py) var(--tab-px);
  border: var(--tab-border-w) solid transparent;
  border-radius: var(--tab-item-radius);
  background: transparent;
  color: var(--tab-text, var(--text-secondary));
  cursor: pointer;
  font-family: inherit;
  font-size: var(--tab-font-size);
  font-weight: var(--tab-weight);
  gap: 6px;
  letter-spacing: var(--tab-tracking);
  line-height: 1.2;
  transition:
    background-color 0.18s ease,
    border-color 0.18s ease,
    color 0.18s ease,
    box-shadow 0.18s ease,
    filter 0.18s ease,
    transform 0.12s ease;
  user-select: none;
}

.dt-tabs__item:focus-visible {
  outline: 2px solid var(--tab-accent);
  outline-offset: 2px;
}

.dt-tabs__item:disabled {
  cursor: not-allowed;
  filter: grayscale(0.4);
  opacity: 0.45;
}

.dt-tabs__item.is-active {
  font-weight: var(--tab-active-weight, var(--tab-weight));
}

.dt-tabs__icon {
  flex: none;
}

.dt-tabs__label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
