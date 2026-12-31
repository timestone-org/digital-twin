<script setup lang="ts">
/** @fileoverview 折叠态二级导航组，通过图标触发浮层子菜单。 */
import { computed, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { DtButton, DtIcon } from '@dt/ui'

import type { NavItem } from './navItems'
import { activeChildKey, isGroupActive } from './navTree'

const props = defineProps<{ item: NavItem; currentPath: string }>()

const hovered = ref(false)
const focused = ref(false)
const dismissed = ref(false)

const isOpen = computed(
  () => (hovered.value || focused.value) && !dismissed.value,
)
const groupActive = computed(() => isGroupActive(props.currentPath, props.item))

const activeKey = computed(() => activeChildKey(props.currentPath, props.item))

/** 指针与焦点均离开分组时恢复浮层可展开状态。 */
function releaseIfIdle(): void {
  if (!hovered.value && !focused.value) dismissed.value = false
}

/** 处理鼠标移出导航组并按需恢复浮层展开状态。 */
function onMouseLeave(): void {
  hovered.value = false
  releaseIfIdle()
}

/**
 * 处理焦点移出导航组并按需恢复浮层展开状态。
 * @param event 失焦事件
 */
function onFocusOut(event: FocusEvent): void {
  const next = event.relatedTarget
  const group = event.currentTarget
  if (
    next instanceof Node &&
    group instanceof HTMLElement &&
    group.contains(next)
  ) {
    return
  }
  focused.value = false
  releaseIfIdle()
}

/**
 * 按 Esc 关闭浮层并将焦点退回触发按钮。
 * @param event 键盘事件
 */
function onEsc(event: KeyboardEvent): void {
  if (!isOpen.value) return
  event.preventDefault()
  const trigger = (
    event.currentTarget as HTMLElement
  ).querySelector<HTMLElement>('.nav-trigger button')
  trigger?.focus()
  dismissed.value = true
}
</script>

<template>
  <div
    class="nav-group relative"
    @mouseenter="hovered = true"
    @mouseleave="onMouseLeave"
    @focusin="focused = true"
    @focusout="onFocusOut"
    @keydown.esc="onEsc"
  >
    <span class="nav-trigger">
      <DtButton
        :pressed="groupActive"
        :icon="item.icon"
        :aria-label="item.label"
        :aria-expanded="isOpen"
        :title="item.label"
        @click="dismissed = isOpen"
      />
    </span>
    <span
      v-if="groupActive"
      class="pointer-events-none absolute -left-2 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r bg-accent-primary"
    />

    <div
      class="nav-flyout"
      :class="{ 'is-open': isOpen }"
      :aria-hidden="!isOpen"
    >
      <div
        class="min-w-[168px] rounded-md border border-border-default bg-surface-overlay p-1 shadow-2xl"
        role="group"
        :aria-label="item.label"
      >
        <p class="m-0 px-2 py-1 text-3xs text-text-disabled">
          {{ item.label }}
        </p>
        <RouterLink
          v-for="child in item.children"
          :key="child.key"
          :to="child.to ?? '/'"
          class="flex items-center gap-2 rounded-sm px-2 py-1.5 text-xs transition-colors"
          :class="
            child.key === activeKey
              ? 'bg-accent-primary/10 text-accent-on-surface'
              : 'text-text-secondary hover:bg-accent-primary/10 hover:text-text-primary'
          "
          :aria-current="child.key === activeKey ? 'page' : undefined"
        >
          <DtIcon :name="child.icon" :size="15" />
          <span class="whitespace-nowrap">{{ child.label }}</span>
        </RouterLink>
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
.nav-flyout {
  position: absolute;
  left: 100%;
  top: 0;
  z-index: var(--z-dropdown);
  padding-left: 10px;
  opacity: 0;
  visibility: hidden;
  transition: opacity 0.12s ease;

  &.is-open {
    opacity: 1;
    visibility: visible;
  }
}
</style>
