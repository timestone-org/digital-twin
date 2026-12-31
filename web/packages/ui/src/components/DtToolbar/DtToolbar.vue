<script setup lang="ts">
/**
 * @fileoverview DtToolbar 优先级自适应工具栏组件，按可用宽度收纳低优先级操作项。
 */
import type {
  DtIntent,
  DtSize,
  DtToolbarAlign,
  DtToolbarItem,
} from '@dt/contracts'
import { DT_CONTROL_DEFAULT_SIZE, DT_CONTROL_ICON_PX } from '@dt/contracts'
import { computed, ref, useSlots } from 'vue'
import DtButton from '../DtButton/DtButton.vue'
import DtIconButton from '../DtIconButton/DtIconButton.vue'
import type { IconName } from '../DtIcon/registry'
import { isIconName } from '../DtIcon/registry'
import DtPopover from '../DtPopover/DtPopover.vue'
import DtTooltip from '../DtTooltip/DtTooltip.vue'
import DtToolbarOverflowPanel from './DtToolbarOverflowPanel.vue'
import {
  DEFAULT_TOOLBAR_GAP,
  formatOverflowTooltip,
  groupOverflowItems,
  needsToolbarSeparator,
  resolveOverflowAttention,
} from './overflow'
import { useToolbarOverflow } from './useToolbarOverflow'

const props = withDefaults(
  defineProps<{
    items?: readonly DtToolbarItem[] | undefined
    label?: string | undefined
    align?: DtToolbarAlign | undefined
    moreLabel?: string | undefined
    size?: DtSize | undefined
    gap?: number | undefined
    /** 显式限定的工具栏最大可用宽度（px）。 */
    maxWidth?: number | undefined
  }>(),
  {
    items: () => [],
    label: '工具条',
    align: 'end',
    moreLabel: '更多工具',
    size: DT_CONTROL_DEFAULT_SIZE,
    gap: DEFAULT_TOOLBAR_GAP,
    maxWidth: undefined,
  },
)

const emit = defineEmits<{ select: [item: DtToolbarItem] }>()

const slots = useSlots()
const rootEl = ref<HTMLElement | null>(null)
const startEl = ref<HTMLElement | null>(null)
const endEl = ref<HTMLElement | null>(null)
const triggerEl = ref<HTMLElement | null>(null)

const hasStart = computed(() => Boolean(slots.start))
const hasEnd = computed(() => Boolean(slots.end))

const { plan, visibleItems, overflowItems, bindItemRef, measureNow } =
  useToolbarOverflow({
    rootEl,
    startEl,
    endEl,
    triggerEl,
    items: () => props.items,
    hasStart: () => hasStart.value,
    hasEnd: () => hasEnd.value,
    gap: () => props.gap,
    maxWidth: () => props.maxWidth,
  })

const hasOverflow = computed(() => overflowItems.value.length > 0)
const hasMiddle = computed(
  () => visibleItems.value.length > 0 || hasOverflow.value,
)
const overflowSections = computed(() => groupOverflowItems(overflowItems.value))
const overflowAttention = computed(() =>
  resolveOverflowAttention(overflowItems.value),
)
const overflowIntent = computed<DtIntent>(
  () => overflowAttention.value ?? 'neutral',
)
const overflowTooltip = computed(() =>
  formatOverflowTooltip(props.moreLabel, overflowItems.value),
)
const badgeCount = computed(() => plan.value.dynamicOverflowCount)
const controlSize = computed<DtSize>(() => props.size)
const iconPx = computed(() => DT_CONTROL_ICON_PX[controlSize.value])
const overflowSlotNames = computed(() =>
  Object.keys(slots).filter(
    (name) => name === 'overflow' || name.startsWith('overflow-'),
  ),
)

/**
 * 校验并返回已注册的图标名称。
 * @param name 候选图标名称
 */
function toRegisteredIcon(name: string | undefined): IconName | undefined {
  return name !== undefined && isIconName(name) ? name : undefined
}

/**
 * 判断指定工具项是否存在自定义插槽渲染。
 * @param id 工具项标识
 */
function hasCustomItemSlot(id: string): boolean {
  return Boolean(slots[`item-${id}`] || slots.item)
}

defineExpose({ measureNow })
</script>

<template>
  <div
    ref="rootEl"
    class="dt-toolbar-bar"
    :class="`dt-toolbar-bar--${align}`"
    :style="{ '--dt-toolbar-gap': `${gap}px` }"
    role="toolbar"
    :aria-label="label"
  >
    <div v-if="hasStart" ref="startEl" class="dt-toolbar-bar__pinned">
      <slot name="start" />
    </div>

    <span
      v-if="hasStart && hasMiddle"
      class="dt-toolbar-bar__sep"
      aria-hidden="true"
    />

    <template v-for="(item, index) in visibleItems" :key="item.id">
      <span
        v-if="index > 0 && needsToolbarSeparator(visibleItems[index - 1], item)"
        class="dt-toolbar-bar__sep"
        aria-hidden="true"
      />
      <span
        :ref="(el) => bindItemRef(item.id, el)"
        class="dt-toolbar-bar__item"
        :data-toolbar-item="item.id"
      >
        <slot
          v-if="slots[`item-${item.id}`]"
          :name="`item-${item.id}`"
          :item="item"
        />
        <slot v-else-if="slots.item" name="item" :item="item" />
        <DtIconButton
          v-else-if="!hasCustomItemSlot(item.id) && toRegisteredIcon(item.icon)"
          :size="controlSize"
          :variant="item.attention ? 'soft' : 'ghost'"
          :intent="item.danger ? 'danger' : (item.attention ?? 'neutral')"
          :icon="toRegisteredIcon(item.icon) ?? 'more-horizontal'"
          :label="item.label"
          :tooltip="item.description ?? item.label"
          :disabled="item.disabled"
          @click="emit('select', item)"
        />
        <DtButton
          v-else
          :size="controlSize"
          :variant="item.attention ? 'soft' : 'ghost'"
          :intent="item.danger ? 'danger' : (item.attention ?? 'neutral')"
          :disabled="item.disabled"
          @click="emit('select', item)"
        >
          {{ item.label }}
        </DtButton>
      </span>
    </template>

    <span
      v-if="hasOverflow"
      ref="triggerEl"
      class="dt-toolbar-bar__overflow"
      data-toolbar-overflow
    >
      <DtPopover side="bottom" align="end" :panel-label="moreLabel">
        <template #default="{ toggle, isOpen, panelId }">
          <DtTooltip :content="overflowTooltip">
            <span class="dt-toolbar-bar__trigger-wrap">
              <DtButton
                :size="controlSize"
                :variant="isOpen || overflowAttention ? 'soft' : 'ghost'"
                :intent="isOpen ? 'primary' : overflowIntent"
                icon="more-horizontal"
                :aria-label="moreLabel"
                aria-haspopup="dialog"
                :aria-expanded="isOpen"
                :aria-controls="panelId"
                data-test="toolbar-overflow-trigger"
                @click="toggle"
              />
              <span
                v-if="badgeCount > 0"
                class="dt-toolbar-bar__badge"
                :class="
                  overflowAttention
                    ? `dt-toolbar-bar__badge--${overflowAttention}`
                    : undefined
                "
                aria-hidden="true"
                data-test="toolbar-overflow-badge"
              >
                {{ badgeCount }}
              </span>
            </span>
          </DtTooltip>
        </template>

        <template #content="{ close }">
          <DtToolbarOverflowPanel
            :sections="overflowSections"
            :icon-px="iconPx"
            :close="close"
            @select="emit('select', $event)"
          >
            <template
              v-for="name in overflowSlotNames"
              :key="name"
              #[name]="slotProps"
            >
              <slot :name="name" v-bind="slotProps" />
            </template>
          </DtToolbarOverflowPanel>
        </template>
      </DtPopover>
    </span>

    <span
      v-if="hasEnd && (hasStart || hasMiddle)"
      class="dt-toolbar-bar__sep"
      :class="{ 'dt-toolbar-bar__sep--push': align === 'between' }"
      aria-hidden="true"
    />

    <div
      v-if="hasEnd"
      ref="endEl"
      class="dt-toolbar-bar__pinned"
      :class="{
        'dt-toolbar-bar__pinned--push':
          align === 'between' && !(hasStart || hasMiddle),
      }"
    >
      <slot name="end" />
    </div>
  </div>
</template>

<style scoped lang="scss">
.dt-toolbar-bar {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  width: 100%;
  min-width: 0;
  gap: var(--dt-toolbar-gap, 4px);

  &--start {
    justify-content: flex-start;
  }

  &--end {
    justify-content: flex-end;
  }

  &--between {
    justify-content: flex-start;
  }

  &__pinned {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: var(--dt-toolbar-gap, 4px);

    &--push {
      margin-inline-start: auto;
    }
  }

  &__item,
  &__overflow {
    display: inline-flex;
    flex: none;
    align-items: center;
  }

  &__sep {
    flex: none;
    width: 1px;
    height: 16px;
    margin: 0 4px;
    background: var(--border-subtle);

    &--push {
      margin-inline-start: auto;
    }
  }

  &__trigger-wrap {
    position: relative;
    display: inline-flex;
    align-items: center;
  }

  &__badge {
    position: absolute;
    top: -4px;
    right: -4px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 16px;
    height: 16px;
    padding: 0 4px;
    border-radius: var(--radius-pill);
    background: var(--surface-raised);
    border: 1px solid var(--border-default);
    color: var(--text-primary);
    font-size: 10px;
    font-weight: 600;
    line-height: 1;
    font-variant-numeric: tabular-nums;
    pointer-events: none;

    &--primary {
      background: var(--accent-primary);
      border-color: var(--accent-primary);
      color: var(--text-on-emphasis);
    }

    &--warning {
      background: var(--state-warning);
      border-color: var(--state-warning);
      color: var(--text-on-emphasis);
    }

    &--danger {
      background: var(--state-danger);
      border-color: var(--state-danger);
      color: var(--text-on-emphasis);
    }
  }
}
</style>
