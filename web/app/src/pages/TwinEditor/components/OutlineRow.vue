<script setup lang="ts">
/**
 * @fileoverview 大纲条目行，展示序号、名称、问题标记及显隐、更多操作与就地删除确认。
 */
import type { DtMenuItem } from '@dt/contracts'
import { DtButton, DtDropdownMenu } from '@dt/ui'
import { computed } from 'vue'

import { ROW_MENU_INTO_PREFIX, outlineRowMenu } from '../scripts/outlineMenus'
import type { OutlineRowAction } from '../scripts/outlineMenus'
import { OUTLINE_ACT_HIDDEN } from '../scripts/outlineStyles'
import type { TwinTextSlices } from '../scripts/outlineFilter'
import type { TwinOutlineRow } from '../scripts/outlineNodes'

const props = defineProps<{
  row: TwinOutlineRow
  selected: boolean
  /** 是否处于搜索状态。 */
  searching: boolean
  /** 名称的高亮匹配切片。 */
  slices: TwinTextSlices | null
  /** 同类别下的全部文件夹选项。 */
  folders: readonly { id: string; label: string }[]
  /** 条目所属文件夹标识。 */
  folderId: string | null
  /** 删除二次确认提示文案。 */
  confirmText: string | null
}>()

const emit = defineEmits<{
  act: [action: OutlineRowAction]
}>()

const tooltip = computed(() =>
  props.row.meta === ''
    ? props.row.label
    : `${props.row.label}\n${props.row.meta}`,
)

const menu = computed(() =>
  outlineRowMenu({
    searching: props.searching,
    canMoveUp: props.row.canMoveUp,
    canMoveDown: props.row.canMoveDown,
    folders: props.folders,
    folderId: props.folderId,
  }),
)

/** 当前条目行的左侧缩进值。 */
const indentPx = computed(() => (props.folderId === null ? '12px' : '24px'))

/** 未选中条目行操作按钮的显隐样式。 */
const hiddenClass = computed(() => (props.selected ? '' : OUTLINE_ACT_HIDDEN))

/**
 * 分发条目更多操作菜单选择。
 * @param item 选中的菜单项
 */
function onMenu(item: DtMenuItem): void {
  const value = item.value
  if (value === 'move-up') emit('act', { type: 'move', delta: -1 })
  else if (value === 'move-down') emit('act', { type: 'move', delta: 1 })
  else if (value === 'duplicate') emit('act', { type: 'duplicate' })
  else if (value === 'remove') emit('act', { type: 'remove-request' })
  else if (value === 'folder-out') emit('act', { type: 'folder-out' })
  else if (value === 'folder-new') emit('act', { type: 'folder-new' })
  else if (value.startsWith(ROW_MENU_INTO_PREFIX))
    emit('act', {
      type: 'folder-into',
      folderId: value.slice(ROW_MENU_INTO_PREFIX.length),
    })
}
</script>

<template>
  <div
    class="group flex items-center gap-0.5 rounded-[var(--radius-sm)] pr-1 text-xs"
    :class="
      selected
        ? 'bg-surface-raised text-accent-on-surface'
        : 'text-text-secondary hover:bg-surface-raised'
    "
    :style="{ paddingLeft: indentPx }"
    data-test="outline-row"
    :data-id="row.id"
    :data-kind="row.kind"
  >
    <button
      type="button"
      class="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left"
      :title="tooltip"
      data-test="row-select"
      @click="emit('act', { type: 'select' })"
    >
      <span
        class="w-4 shrink-0 text-right text-3xs tabular-nums text-text-disabled"
        title="文档序号，数组绑定按它对齐"
      >
        {{ row.index }}
      </span>
      <span class="min-w-0 flex-1 truncate">
        <template v-if="slices !== null"
          >{{ slices.before
          }}<mark class="rounded-[2px] bg-accent-primary/25 text-inherit">{{
            slices.match
          }}</mark
          >{{ slices.after }}</template
        >
        <template v-else>{{ row.label }}</template>
      </span>
      <span
        v-if="row.flagged"
        class="h-1.5 w-1.5 shrink-0 rounded-full bg-state-danger"
        title="当前配置存在问题"
        data-test="row-flag"
      />
    </button>
    <DtButton
      v-if="row.visible !== null"
      size="xs"
      variant="ghost"
      :intent="row.visible ? 'neutral' : 'warning'"
      :class="row.visible ? hiddenClass : ''"
      :icon="row.visible ? 'eye' : 'eye-off'"
      :aria-label="`在编辑视口${row.visible ? '隐藏' : '显示'}${row.label}`"
      title="仅控制编辑视口，初始可见请在右侧设置"
      data-test="row-visible"
      @click="emit('act', { type: 'toggle-visible' })"
    />
    <DtDropdownMenu
      :items="menu"
      :label="`${row.label}的更多操作`"
      @select="onMenu"
    >
      <template #trigger="{ toggle, isOpen }">
        <DtButton
          size="xs"
          variant="ghost"
          intent="neutral"
          icon="more-horizontal"
          :class="isOpen ? '' : hiddenClass"
          :aria-label="`${row.label}的更多操作`"
          aria-haspopup="menu"
          :aria-expanded="isOpen"
          data-test="row-menu"
          @click="toggle"
        />
      </template>
    </DtDropdownMenu>
  </div>
  <div
    v-if="confirmText !== null"
    class="flex flex-wrap items-center gap-1 rounded-[var(--radius-sm)] bg-surface-raised px-2 py-1 text-3xs text-text-secondary"
    data-test="row-remove-confirm"
  >
    <span>删除「{{ row.label }}」？</span>
    <span class="text-state-danger">{{ confirmText }}</span>
    <button
      type="button"
      class="rounded-[var(--radius-sm)] px-1.5 py-0.5 text-state-danger hover:bg-state-danger/10"
      data-test="row-remove-yes"
      @click="emit('act', { type: 'remove-confirm' })"
    >
      确认删除
    </button>
    <button
      type="button"
      class="rounded-[var(--radius-sm)] px-1.5 py-0.5 hover:text-text-primary"
      data-test="row-remove-no"
      @click="emit('act', { type: 'remove-cancel' })"
    >
      取消
    </button>
  </div>
</template>
