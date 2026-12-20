<script setup lang="ts">
/**
 * @fileoverview 大纲文件夹标题行，提供展开折叠、成员计数、行内重命名及新建与更多操作入口。
 */
import type { DtMenuItem } from '@dt/contracts'
import { DtButton, DtDropdownMenu, DtIcon, DtInput } from '@dt/ui'
import { ref, watch } from 'vue'

import { OUTLINE_FOLDER_MENU } from '../scripts/outlineMenus'
import { OUTLINE_ACT_HIDDEN } from '../scripts/outlineStyles'
import type { TwinTextSlices } from '../scripts/outlineFilter'
import type { TwinOutlineFolderView } from '../scripts/outlineNodes'

const props = defineProps<{
  folder: TwinOutlineFolderView
  collapsed: boolean
  /** 是否处于行内重命名状态。 */
  renaming: boolean
  /** 文件夹名称的高亮匹配切片。 */
  slices: TwinTextSlices | null
  /** 成员计数展示文案。 */
  countText: string
}>()

const emit = defineEmits<{
  add: []
  toggle: []
  renameStart: []
  renameCommit: [name: string]
  renameCancel: []
  remove: []
}>()

const draft = ref('')
let isComposing = false

watch(
  () => props.renaming,
  (on) => {
    if (on) draft.value = props.folder.label
  },
)

/**
 * 更新输入法组合输入状态。
 * @param value 是否正在进行组合输入
 */
function setComposing(value: boolean): void {
  isComposing = value
}

/** 提交当前文件夹重命名草稿。 */
function commit(): void {
  if (!props.renaming || isComposing) return
  emit('renameCommit', draft.value)
}

/**
 * 处理重命名输入框的键盘取消事件。
 * @param event 键盘事件对象
 */
function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.isComposing || isComposing) return
  event.preventDefault()
  emit('renameCancel')
}

/**
 * 分发文件夹更多操作菜单选择。
 * @param item 选中的菜单项
 */
function onMenu(item: DtMenuItem): void {
  if (item.value === 'rename') emit('renameStart')
  else if (item.value === 'remove') emit('remove')
}
</script>

<template>
  <div
    class="group flex items-center gap-0.5 rounded-[var(--radius-sm)] pl-3 pr-1 text-xs text-text-secondary hover:bg-surface-raised"
    data-test="outline-folder"
    :data-id="folder.id"
  >
    <button
      type="button"
      class="flex h-5 w-5 shrink-0 items-center justify-center text-text-disabled hover:text-accent-primary"
      :aria-expanded="!collapsed"
      :aria-label="`展开或折叠${folder.label}`"
      data-test="folder-toggle"
      @click="emit('toggle')"
    >
      <DtIcon :name="collapsed ? 'chevron-right' : 'chevron-down'" :size="12" />
    </button>
    <DtIcon
      :name="collapsed ? 'folder' : 'folder-open'"
      :size="12"
      class="shrink-0 text-text-disabled"
    />
    <DtInput
      v-if="renaming"
      size="sm"
      class="min-w-0 flex-1"
      aria-label="重命名文件夹"
      autofocus
      :model-value="draft"
      data-test="folder-rename"
      @update:model-value="draft = $event"
      @enter="commit"
      @blur="commit"
      @keydown="onKeydown"
      @compositionstart="setComposing(true)"
      @compositionend="setComposing(false)"
    />
    <span
      v-else
      class="min-w-0 flex-1 truncate py-1"
      title="双击重命名"
      data-test="folder-name"
      @dblclick="emit('renameStart')"
    >
      <template v-if="slices !== null"
        >{{ slices.before
        }}<mark class="rounded-[2px] bg-accent-primary/25 text-inherit">{{
          slices.match
        }}</mark
        >{{ slices.after }}</template
      >
      <template v-else>{{ folder.label }}</template>
    </span>
    <span class="shrink-0 text-3xs text-text-disabled" data-test="folder-count">
      {{ countText }}
    </span>
    <DtButton
      size="xs"
      variant="ghost"
      intent="neutral"
      icon="plus"
      :aria-label="`在${folder.label}内新建`"
      title="在此文件夹内新建"
      data-test="folder-add"
      @click="emit('add')"
    />
    <DtDropdownMenu
      :items="OUTLINE_FOLDER_MENU"
      :label="`${folder.label}的文件夹操作`"
      @select="onMenu"
    >
      <template #trigger="{ toggle, isOpen }">
        <DtButton
          size="xs"
          variant="ghost"
          intent="neutral"
          icon="more-horizontal"
          :class="isOpen ? '' : OUTLINE_ACT_HIDDEN"
          :aria-label="`${folder.label}的文件夹操作`"
          aria-haspopup="menu"
          :aria-expanded="isOpen"
          data-test="folder-menu"
          @click="toggle"
        />
      </template>
    </DtDropdownMenu>
  </div>
</template>
