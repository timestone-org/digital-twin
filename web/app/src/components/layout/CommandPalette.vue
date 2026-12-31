<script setup lang="ts">
/** @fileoverview 全局命令面板，用于检索并跳转到有权限的页面与已打开页签。 */
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtIcon, DtInput, DtModal, DtTag } from '@dt/ui'

import { useHierarchyAvailability } from '@/composables/useHierarchyAvailability'
import { useWorkspace } from '@/features/workspace/context'
import { useAuthStore } from '@/stores/auth'
import {
  buildCommandEntries,
  filterCommandEntries,
  stepCommandIndex,
  type CommandEntry,
} from './commandPalette'
import { NAV_ITEMS } from './navItems'
import { visibleNavItems } from './navTree'

const open = defineModel<boolean>({ required: true })

const router = useRouter()
const auth = useAuthStore()
const workspace = useWorkspace()
const query = ref('')
const activeIndex = ref(0)
const inputHost = useTemplateRef<HTMLElement>('inputHost')

const hierarchyAvailable = useHierarchyAvailability(() =>
  auth.can([PERMISSION_CODES.hierarchyView]),
)

const navItems = computed(() =>
  visibleNavItems(
    NAV_ITEMS.map((item) =>
      item.children
        ? {
            ...item,
            children: item.children.filter(
              (child) => child.key !== 'hierarchy' || hierarchyAvailable.value,
            ),
          }
        : item,
    ),
    (codes) => auth.can(codes, 'any'),
  ),
)

const allEntries = computed(() =>
  buildCommandEntries(navItems.value, workspace?.tabs.value ?? []),
)

const matches = computed(() =>
  filterCommandEntries(allEntries.value, query.value),
)

watch(
  open,
  async (isOpen) => {
    if (!isOpen) return
    query.value = ''
    activeIndex.value = 0
    await nextTick()
    inputHost.value?.querySelector<HTMLInputElement>('input')?.focus()
  },
  { immediate: true },
)

watch(matches, (list) => {
  activeIndex.value = list.length > 0 ? 0 : -1
})

/**
 * 关闭面板并跳转到选中的命令目标。
 * @param entry 选中的命令条目
 */
function selectEntry(entry: CommandEntry): void {
  open.value = false
  void router.push(entry.to)
}

/**
 * 处理面板内的上下方向键选择与回车跳转。
 * @param event 键盘事件
 */
function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    activeIndex.value = stepCommandIndex(
      activeIndex.value,
      1,
      matches.value.length,
    )
    return
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    activeIndex.value = stepCommandIndex(
      activeIndex.value,
      -1,
      matches.value.length,
    )
    return
  }
  if (event.key === 'Enter') {
    const picked = matches.value[activeIndex.value]
    if (!picked) return
    event.preventDefault()
    selectEntry(picked)
  }
}
</script>

<template>
  <DtModal
    v-model="open"
    title="快速跳转"
    description="输入页面名称、模块或路径，按回车立即前往"
    width="36rem"
  >
    <div
      class="flex flex-col gap-3"
      data-test="command-palette"
      @keydown="onKeydown"
    >
      <div ref="inputHost">
        <DtInput
          v-model="query"
          size="md"
          type="search"
          aria-label="搜索页面或页签"
          placeholder="搜索页面名称、功能分组或路由路径…"
          data-test="command-palette-input"
        >
          <template #leading><DtIcon name="search" :size="15" /></template>
        </DtInput>
      </div>

      <p
        v-if="matches.length === 0"
        class="m-0 py-6 text-center text-sm text-text-disabled"
        data-test="command-palette-empty"
      >
        没有找到匹配的页面或页签
      </p>

      <ul
        v-else
        role="listbox"
        aria-label="可跳转目标"
        class="m-0 flex max-h-80 list-none flex-col gap-1 overflow-y-auto p-0"
      >
        <li
          v-for="(entry, index) in matches"
          :key="entry.id"
          role="option"
          :aria-selected="index === activeIndex"
          :class="{
            'mt-1 border-t border-border-subtle pt-1':
              index > 0 &&
              entry.kind === 'nav' &&
              matches[index - 1]?.kind === 'tab',
          }"
        >
          <button
            type="button"
            class="flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm transition-colors"
            :class="
              index === activeIndex
                ? 'bg-accent-primary/15 text-accent-on-surface'
                : 'text-text-primary hover:bg-accent-primary/10'
            "
            data-test="command-palette-item"
            @mouseenter="activeIndex = index"
            @click="selectEntry(entry)"
          >
            <DtIcon
              :name="entry.icon"
              :size="15"
              class="shrink-0 text-text-secondary"
            />
            <span class="min-w-0 flex-1 truncate font-medium">{{
              entry.label
            }}</span>
            <DtTag
              size="sm"
              :intent="entry.kind === 'tab' ? 'info' : 'neutral'"
              class="shrink-0"
            >
              {{ entry.group }}
            </DtTag>
            <span
              class="hidden max-w-36 truncate font-mono text-2xs text-text-disabled sm:inline"
            >
              {{ entry.to }}
            </span>
          </button>
        </li>
      </ul>

      <div
        class="flex items-center justify-between border-t border-border-subtle pt-2 text-2xs text-text-disabled"
      >
        <span>↑↓ 选择 · Enter 跳转 · Esc 关闭</span>
        <span>快捷键 ⌘K / Ctrl+K</span>
      </div>
    </div>
  </DtModal>
</template>
