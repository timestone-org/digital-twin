<script setup lang="ts">
/** @fileoverview 展开态二级导航组，支持就地展开和收起子菜单链接。 */
import { computed, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { DtButton, DtIcon } from '@dt/ui'

import { useNavGroupOpen } from '@/composables/useNavGroupOpen'
import type { NavItem } from './navItems'
import { activeChildKey, isGroupActive } from './navTree'

const props = defineProps<{ item: NavItem; currentPath: string }>()

const groupActive = computed(() => isGroupActive(props.currentPath, props.item))
const isOpen = useNavGroupOpen(() => props.item.key, groupActive.value)

watch(groupActive, (active) => {
  if (active) isOpen.value = true
})

const activeKey = computed(() => activeChildKey(props.currentPath, props.item))
</script>

<template>
  <div class="nav-tree">
    <DtButton
      class="nav-tree__trigger"
      :pressed="groupActive"
      size="md"
      block
      :icon="item.icon"
      :icon-right="isOpen ? 'chevron-up' : 'chevron-down'"
      :aria-expanded="isOpen"
      :aria-controls="`nav-group-${item.key}`"
      @click="isOpen = !isOpen"
    >
      {{ item.label }}
    </DtButton>

    <Transition name="nav-sub">
      <div v-if="isOpen" :id="`nav-group-${item.key}`" class="nav-tree__panel">
        <div class="nav-tree__children">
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
            <span class="truncate">{{ child.label }}</span>
          </RouterLink>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/tokens-bridge' as t;

.nav-tree {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.nav-tree__trigger {
  justify-content: flex-start;
  padding-inline: 10px;
  font-size: 13px;

  :deep(.dt-btn__label) {
    flex: 1;
    text-align: left;
    font-weight: 500;
  }
}

.nav-tree__panel {
  display: grid;
  grid-template-rows: 1fr;
  transition:
    grid-template-rows 180ms ease,
    opacity 180ms ease;
}

.nav-tree__children {
  display: flex;
  flex-direction: column;
  gap: 4px;
  overflow: hidden;
  margin-left: 18px;
  padding-left: 8px;
  padding-block: 2px;
  border-left: 1px solid var(--border-subtle);
}

.nav-sub-enter-from,
.nav-sub-leave-to {
  grid-template-rows: 0fr;
  opacity: 0;
}

@include t.reduced-motion {
  .nav-tree__panel {
    transition: none;
  }
}
</style>
