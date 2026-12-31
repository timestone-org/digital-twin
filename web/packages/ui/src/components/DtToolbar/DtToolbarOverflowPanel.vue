<script setup lang="ts">
/**
 * @fileoverview DtToolbarOverflowPanel 工具栏溢出菜单面板组件，按分组展示收纳项并处理选择。
 */
import type { DtToolbarItem } from '@dt/contracts'
import { useSlots } from 'vue'
import DtIcon from '../DtIcon/DtIcon.vue'
import type { OverflowSection } from './overflow'

const props = defineProps<{
  sections: readonly OverflowSection[]
  iconPx: number
  close: () => void
}>()

const emit = defineEmits<{ select: [item: DtToolbarItem] }>()

const slots = useSlots()

/**
 * 判断指定溢出项是否存在自定义插槽。
 * @param id 工具项标识
 */
function hasCustomSlot(id: string): boolean {
  return Boolean(slots[`overflow-${id}`] || slots.overflow)
}

/**
 * 触发溢出项选中事件并在非保持展开时关闭面板。
 * @param item 被选中的工具项
 */
function pickItem(item: DtToolbarItem): void {
  if (item.disabled === true) return
  emit('select', item)
  if (item.keepOpen !== true) props.close()
}
</script>

<template>
  <div class="dt-toolbar-panel" data-test="toolbar-overflow-panel">
    <template
      v-for="(section, secIndex) in sections"
      :key="section.title || `section-${secIndex}`"
    >
      <div
        v-if="secIndex > 0"
        class="dt-toolbar-panel__divider"
        aria-hidden="true"
      />
      <p v-if="section.title" class="dt-toolbar-panel__heading">
        {{ section.title }}
      </p>
      <div class="dt-toolbar-panel__list">
        <template v-for="item in section.items" :key="item.id">
          <div
            v-if="hasCustomSlot(item.id)"
            class="dt-toolbar-panel__custom"
            :data-toolbar-overflow-item="item.id"
          >
            <slot
              v-if="slots[`overflow-${item.id}`]"
              :name="`overflow-${item.id}`"
              :item="item"
              :close="close"
            />
            <slot v-else name="overflow" :item="item" :close="close" />
          </div>
          <button
            v-else
            type="button"
            class="dt-toolbar-panel__row"
            :class="[
              { 'dt-toolbar-panel__row--danger': item.danger === true },
              item.attention && !item.danger
                ? `dt-toolbar-panel__row--${item.attention}`
                : undefined,
            ]"
            :disabled="item.disabled === true"
            :title="item.description ?? item.label"
            :data-toolbar-overflow-item="item.id"
            @click="pickItem(item)"
          >
            <DtIcon
              v-if="item.icon"
              :name="item.icon"
              :size="iconPx"
              class="dt-toolbar-panel__icon"
            />
            <span class="dt-toolbar-panel__body">
              <span class="dt-toolbar-panel__label">{{ item.label }}</span>
              <span v-if="item.description" class="dt-toolbar-panel__desc">
                {{ item.description }}
              </span>
            </span>
            <kbd v-if="item.shortcut" class="dt-toolbar-panel__kbd">
              {{ item.shortcut }}
            </kbd>
          </button>
        </template>
      </div>
    </template>
  </div>
</template>

<style scoped lang="scss">
@use '../../styles/control' as ctl;

.dt-toolbar-panel {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 13.5rem;
  max-width: min(20rem, calc(100vw - 24px));

  &__divider {
    height: 1px;
    margin: 2px 0;
    background: var(--border-subtle);
  }

  &__heading {
    margin: 0;
    padding: 0 6px;
    color: var(--text-disabled);
    font-size: var(--ctl-hint-fs-md);
    font-weight: 600;
    letter-spacing: 0.02em;
  }

  &__list {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  &__custom {
    padding: 4px 6px;
  }

  &__row {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-height: var(--ctl-h-sm);
    padding: 6px 8px;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-secondary);
    font: inherit;
    font-size: var(--ctl-fs-sm);
    text-align: left;
    cursor: pointer;
    transition:
      background-color 0.14s ease,
      color 0.14s ease;

    &:hover:not(:disabled),
    &:focus-visible {
      background: rgba(var(--accent-primary-rgb), 0.14);
      color: var(--text-primary);
      outline: none;
    }

    &:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }

    &--primary {
      color: var(--accent-on-surface);
    }

    &--warning {
      color: var(--state-warning-on-surface);

      &:hover:not(:disabled),
      &:focus-visible {
        background: rgba(var(--state-warning-rgb), 0.16);
      }
    }

    &--danger {
      color: var(--state-danger-on-surface);

      &:hover:not(:disabled),
      &:focus-visible {
        background: rgba(var(--state-danger-rgb), 0.16);
        color: var(--state-danger-on-surface);
      }
    }
  }

  &__icon {
    flex: none;
  }

  &__body {
    display: flex;
    min-width: 0;
    flex: 1;
    flex-direction: column;
    gap: 2px;
  }

  &__label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__desc {
    color: var(--text-disabled);
    font-size: var(--ctl-hint-fs-md);
    line-height: 1.35;
    white-space: normal;
  }

  &__kbd {
    flex: none;
    padding: 1px 5px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-sm);
    background: var(--surface-sunken);
    color: var(--text-disabled);
    font-family: var(--font-mono);
    font-size: var(--ctl-hint-fs-md);
    line-height: 1.3;
  }
}

@include ctl.reduced-motion {
  .dt-toolbar-panel__row {
    transition: none;
  }
}
</style>
