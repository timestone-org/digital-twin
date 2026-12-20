<script setup lang="ts">
/**
 * @fileoverview 大纲类别标题、计数与常驻的新增和菜单入口，固定在搜索框下沿。
 */
import type { DtMenuItem } from '@dt/contracts'
import { DtButton, DtDropdownMenu, DtIcon } from '@dt/ui'
import { computed } from 'vue'

import { outlineSectionMenu } from '../scripts/outlineMenus'
import type { TwinTextSlices } from '../scripts/outlineFilter'
import type { TwinEntityKind } from '../scripts/types'

const props = defineProps<{
  kind: TwinEntityKind
  title: string
  /** 标题的高亮匹配切片。 */
  slices: TwinTextSlices | null
  /** 类别计数展示文案。 */
  countText: string
  collapsed: boolean
}>()

const emit = defineEmits<{
  toggle: []
  add: []
  bulkAdd: []
  folderNew: []
}>()

const menu = computed(() => outlineSectionMenu(props.kind, props.title))

/**
 * 分发类别段更多操作菜单选择。
 * @param item 选中的菜单项
 */
function onMenu(item: DtMenuItem): void {
  if (item.value === 'add') emit('add')
  else if (item.value === 'bulk-add') emit('bulkAdd')
  else if (item.value === 'folder-new') emit('folderNew')
}
</script>

<template>
  <div
    class="group sticky top-10 z-10 flex items-center gap-1 bg-surface-base px-1"
    data-test="outline-section"
    :data-key="kind"
  >
    <button
      type="button"
      class="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left text-2xs font-medium tracking-wider text-text-disabled hover:text-text-secondary"
      :aria-expanded="!collapsed"
      :aria-label="`展开或折叠${title}`"
      @click="emit('toggle')"
    >
      <DtIcon
        :name="collapsed ? 'chevron-right' : 'chevron-down'"
        :size="12"
        class="shrink-0"
      />
      <span class="truncate">
        <template v-if="slices !== null"
          >{{ slices.before
          }}<mark class="rounded-[2px] bg-accent-primary/25 text-inherit">{{
            slices.match
          }}</mark
          >{{ slices.after }}</template
        >
        <template v-else>{{ title }}</template>
      </span>
      <span class="text-3xs" data-test="section-count">{{ countText }}</span>
    </button>
    <DtButton
      size="xs"
      variant="ghost"
      intent="neutral"
      icon="plus"
      :aria-label="`新增${title}`"
      data-test="section-add"
      @click="emit('add')"
    />
    <DtDropdownMenu :items="menu" :label="`${title}的段操作`" @select="onMenu">
      <template #trigger="{ toggle, isOpen }">
        <DtButton
          size="xs"
          variant="ghost"
          intent="neutral"
          icon="more-horizontal"
          :aria-label="`${title}的段操作`"
          aria-haspopup="menu"
          :aria-expanded="isOpen"
          data-test="section-menu"
          @click="toggle"
        />
      </template>
    </DtDropdownMenu>
  </div>
</template>
