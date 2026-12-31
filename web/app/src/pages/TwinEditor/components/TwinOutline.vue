<script setup lang="ts">
/** @fileoverview 左栏大纲树，管理场景入口、实体分组、文件夹与排序操作事件。 */
import type { BindingPayload } from '@dt/contracts'
import {
  scopeOutline,
  type OutlineKind,
  type OutlineStatus,
} from '../scripts/outlineScope'
import type { TwinConfig } from '@dt/twin-config'
import { DtButton, DtEmpty } from '@dt/ui'
import { computed, ref, watch } from 'vue'

import { filterTwinOutline } from '../scripts/outlineFilter'
import type {
  TwinOutlineFolderRowView,
  TwinOutlineSectionView,
} from '../scripts/outlineFilter'
import type { OutlinePlacement } from '../scripts/outlinePlacement'
import type { OutlineRowAction } from '../scripts/outlineMenus'
import {
  TWIN_SCENE_ENTRIES,
  buildTwinOutline,
  twinRemoveImpactText,
} from '../scripts/outlineNodes'
import type { TwinOutlineRow } from '../scripts/outlineNodes'
import { isSameSelection } from '../scripts/types'
import type { TwinEntityKind, TwinSelection } from '../scripts/types'
import { useOutlineDrag } from '../scripts/useOutlineDrag'
import OutlineFolderRow from './OutlineFolderRow.vue'
import OutlineRow from './OutlineRow.vue'
import OutlineSceneList from './OutlineSceneList.vue'
import OutlineSearchBox from './OutlineSearchBox.vue'
import OutlineSectionHeader from './OutlineSectionHeader.vue'

const props = withDefaults(
  defineProps<{
    config: TwinConfig
    kind?: OutlineKind
    status?: OutlineStatus
    bindings?: readonly BindingPayload[]
    selection: TwinSelection | null
    /** 有诊断问题的实体 id 集合。 */
    flaggedIds: ReadonlySet<string>
    /** 待进入就地重命名状态的文件夹 id。 */
    renamingFolderId?: string | null | undefined
  }>(),
  { renamingFolderId: null, kind: 'all', status: 'all', bindings: () => [] },
)

const emit = defineEmits<{
  select: [TwinSelection]
  resetFilters: []
  add: [TwinEntityKind]
  addInFolder: [{ kind: TwinEntityKind; folderId: string }]
  place: [OutlinePlacement]
  /** 从模型节点批量创建部件。 */
  bulkAdd: []
  remove: [{ kind: TwinEntityKind; id: string }]
  duplicate: [{ kind: TwinEntityKind; id: string }]
  move: [{ kind: TwinEntityKind; id: string; delta: number }]
  /** 切换实体在编辑视口中的显隐状态。 */
  toggleEditorVisible: [{ kind: TwinEntityKind; id: string }]
  addFolder: [TwinEntityKind]
  renameFolder: [{ id: string; name: string }]
  removeFolder: [string]
  moveIntoFolder: [{ folderId: string; id: string }]
  removeFromFolder: [string]
  /** 新建文件夹并将当前项移入其中。 */
  createFolderWithItem: [{ kind: TwinEntityKind; id: string }]
}>()

const root = ref<HTMLElement | null>(null)
const scrollPositions = new Map<string, number>()
const revealCount = ref(0)
const query = ref('')
const collapsed = ref<ReadonlySet<string>>(new Set())
/** 等待二次确认删除的行键。 */
const pendingRemoveKey = ref<string | null>(null)
/** 正在就地重命名的文件夹 id。 */
const renamingId = ref<string | null>(null)

const view = computed(() =>
  scopeOutline(
    filterTwinOutline(
      buildTwinOutline(props.config, props.flaggedIds),
      TWIN_SCENE_ENTRIES,
      query.value,
    ),
    props.config,
    props.bindings,
    props.kind,
    props.status,
    props.flaggedIds,
  ),
)

/**
 * 记录指定滚动区域的纵向位置。
 * @param key 滚动区域键
 * @param event 滚动事件
 */
function rememberScroll(key: string, event: Event): void {
  if (query.value !== '' || !(event.target instanceof HTMLElement)) return
  scrollPositions.set(key, event.target.scrollTop)
}
/** 恢复各分组与文件夹已记录的滚动位置。 */
function restoreScroll(): void {
  if (query.value !== '') return
  for (const element of root.value?.querySelectorAll<HTMLElement>(
    '[data-scroll-key]',
  ) ?? [])
    element.scrollTop =
      scrollPositions.get(element.dataset.scrollKey ?? '') ?? 0
}
watch([() => props.kind, query], restoreScroll, { flush: 'post' })
/**
 * 展开选中对象所在的分组与文件夹。
 * @param selection 当前选中对象
 */
function expandSelection(selection: TwinSelection | null): void {
  if (selection === null || !('id' in selection)) return
  const section = buildTwinOutline(props.config, props.flaggedIds).find(
    (item) => item.kind === selection.kind,
  )
  if (section === undefined) return
  const next = new Set(collapsed.value)
  next.delete(section.key)
  for (const folder of section.folders)
    if (folder.rows.some((row) => row.id === selection.id))
      next.delete(folder.key)
  collapsed.value = next
}
watch(
  () => props.selection,
  (selection) => {
    expandSelection(selection)
    if (selection === null || !('id' in selection)) return
    const visible = view.value.sections.some(
      (item) =>
        item.rows.some((row) => row.row.id === selection.id) ||
        item.folders.some((folder) =>
          folder.rows.some((row) => row.row.id === selection.id),
        ),
    )
    if (!visible) {
      query.value = ''
      emit('resetFilters')
    }
  },
)
watch(
  [() => props.selection, revealCount],
  () => {
    const selection = props.selection
    if (selection === null || !('id' in selection)) return
    const element = [
      ...(root.value?.querySelectorAll<HTMLElement>('[data-id][data-kind]') ??
        []),
    ].find(
      (item) =>
        item.dataset.id === selection.id &&
        item.dataset.kind === selection.kind,
    )
    element?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  },
  { flush: 'post' },
)
/** 清空搜索词并通知外层重置筛选。 */
function clearFilters(): void {
  query.value = ''
  emit('resetFilters')
}
/** 清空筛选、展开所属分组并定位当前选中项。 */
function revealSelected(): void {
  query.value = ''
  emit('resetFilters')
  expandSelection(props.selection)
  revealCount.value += 1
}
defineExpose({ revealSelected })

const drag = useOutlineDrag(
  (folderId, id) => emit('moveIntoFolder', { folderId, id }),
  (placement) => emit('place', placement),
)

watch(
  () => props.renamingFolderId,
  (id) => {
    if (id !== null) renamingId.value = id
  },
)

/**
 * 判断分组或文件夹当前是否处于折叠状态。
 * @param key 分组或文件夹键
 */
function isCollapsed(key: string): boolean {
  return view.value.active ? false : collapsed.value.has(key)
}

/**
 * 切换指定分组或文件夹的折叠状态。
 * @param key 分组或文件夹键
 */
function toggleCollapse(key: string): void {
  const next = new Set(collapsed.value)
  if (!next.delete(key)) next.add(key)
  collapsed.value = next
}

/**
 * 判断大纲行是否为当前选中项。
 * @param row 大纲行数据
 */
function isRowSelected(row: TwinOutlineRow): boolean {
  return isSameSelection(props.selection, { kind: row.kind, id: row.id })
}

/**
 * 格式化分组标题上的数量文本。
 * @param sectionView 分组视图数据
 */
function sectionCount(sectionView: TwinOutlineSectionView): string {
  const total = sectionView.section.count
  return view.value.active ? `${sectionView.hitCount}/${total}` : `${total}`
}

/**
 * 格式化文件夹标题上的数量文本。
 * @param folderView 文件夹视图数据
 */
function folderCount(folderView: TwinOutlineFolderRowView): string {
  const total = folderView.folder.rows.length
  if (view.value.active) return `${folderView.rows.length}/${total}`
  return total === 0 ? '空' : `${total}`
}

/**
 * 获取删除该行时产生的影响提示文本。
 * @param row 大纲行数据
 */
function removeImpact(row: TwinOutlineRow): string {
  return twinRemoveImpactText(props.config, row.kind, row.id)
}

/**
 * 获取行级二次删除确认文案。
 * @param row 大纲行数据
 */
function confirmTextFor(row: TwinOutlineRow): string | null {
  return pendingRemoveKey.value === row.key ? removeImpact(row) : null
}

/**
 * 发起删除请求，存在连带影响时进入确认态。
 * @param row 大纲行数据
 */
function requestRemove(row: TwinOutlineRow): void {
  if (removeImpact(row) === '') {
    emit('remove', { kind: row.kind, id: row.id })
    return
  }
  pendingRemoveKey.value = row.key
}

/**
 * 分发大纲行的各类交互操作。
 * @param row 大纲行数据
 * @param action 行操作指令
 */
function onRowAct(row: TwinOutlineRow, action: OutlineRowAction): void {
  const target = { kind: row.kind, id: row.id }
  if (action.type === 'select') emit('select', target)
  else if (action.type === 'toggle-visible') emit('toggleEditorVisible', target)
  else if (action.type === 'duplicate') emit('duplicate', target)
  else if (action.type === 'move')
    emit('move', { ...target, delta: action.delta })
  else onRowRemoveOrFolder(row, action)
}

/**
 * 处理大纲行的删除与文件夹归属操作。
 * @param row 大纲行数据
 * @param action 删除或文件夹操作指令
 */
function onRowRemoveOrFolder(
  row: TwinOutlineRow,
  action: OutlineRowAction,
): void {
  if (action.type === 'remove-request') requestRemove(row)
  else if (action.type === 'remove-cancel') pendingRemoveKey.value = null
  else if (action.type === 'remove-confirm') {
    pendingRemoveKey.value = null
    emit('remove', { kind: row.kind, id: row.id })
  } else if (action.type === 'folder-into')
    emit('moveIntoFolder', { folderId: action.folderId, id: row.id })
  else if (action.type === 'folder-out') emit('removeFromFolder', row.id)
  else if (action.type === 'folder-new')
    emit('createFolderWithItem', { kind: row.kind, id: row.id })
}

/**
 * 展开目标文件夹并触发在其中新增对象。
 * @param folder 目标文件夹视图
 */
function addInFolder(folder: TwinOutlineFolderRowView): void {
  const next = new Set(collapsed.value)
  next.delete(folder.folder.key)
  collapsed.value = next
  query.value = ''
  emit('addInFolder', { kind: folder.folder.kind, folderId: folder.folder.id })
}

/**
 * 计算拖拽悬停时的插入指示样式。
 * @param row 大纲行数据
 */
function rowDropStyle(row: TwinOutlineRow): Record<string, string> {
  const target = drag.rowTarget.value
  if (target?.id !== row.id) return {}
  return {
    boxShadow: `inset 0 ${target.position === 'before' ? '2px' : '-2px'} 0 var(--accent-primary)`,
  }
}

/**
 * 提交文件夹重命名并退出编辑态。
 * @param id 文件夹 id
 * @param name 新文件夹名称
 */
function commitRename(id: string, name: string): void {
  renamingId.value = null
  emit('renameFolder', { id, name })
}
</script>

<template>
  <div ref="root" class="flex flex-col gap-1 pb-1" data-test="twin-outline">
    <OutlineSearchBox v-model="query" />

    <OutlineSceneList
      v-if="view.scene.length > 0"
      :entries="view.scene"
      :selection="selection"
      @select="emit('select', $event)"
    />

    <template
      v-for="sectionView in view.sections"
      :key="sectionView.section.key"
    >
      <OutlineSectionHeader
        :kind="sectionView.section.kind"
        :title="sectionView.section.title"
        :slices="sectionView.slices"
        :count-text="sectionCount(sectionView)"
        :collapsed="isCollapsed(sectionView.section.key)"
        @toggle="toggleCollapse(sectionView.section.key)"
        @add="emit('add', sectionView.section.kind)"
        @bulk-add="emit('bulkAdd')"
        @folder-new="emit('addFolder', sectionView.section.kind)"
      />
      <template v-if="!isCollapsed(sectionView.section.key)">
        <DtEmpty
          v-if="!view.active && sectionView.section.count === 0"
          size="inline"
          class="px-4 py-0.5"
          :title="`还没有${sectionView.section.title}`"
          data-test="section-empty"
        >
          <button
            type="button"
            class="shrink-0 text-2xs text-accent-primary hover:underline"
            data-test="section-empty-add"
            @click="emit('add', sectionView.section.kind)"
          >
            新建
          </button>
        </DtEmpty>
        <div
          v-for="folderView in sectionView.folders"
          :key="folderView.folder.key"
          :class="
            drag.dropFolderId.value === folderView.folder.id
              ? 'rounded-[var(--radius-sm)] ring-1 ring-inset ring-accent-primary'
              : ''
          "
          @dragover.stop="drag.over(folderView.folder, $event)"
          @drop.stop.prevent="drag.drop(folderView.folder)"
        >
          <OutlineFolderRow
            :folder="folderView.folder"
            :collapsed="isCollapsed(folderView.folder.key)"
            :renaming="renamingId === folderView.folder.id"
            :slices="folderView.slices"
            :count-text="folderCount(folderView)"
            @add="addInFolder(folderView)"
            @toggle="toggleCollapse(folderView.folder.key)"
            @rename-start="renamingId = folderView.folder.id"
            @rename-commit="commitRename(folderView.folder.id, $event)"
            @rename-cancel="renamingId = null"
            @remove="emit('removeFolder', folderView.folder.id)"
          />
          <div
            v-if="!isCollapsed(folderView.folder.key)"
            class="overflow-y-auto overscroll-contain"
            :class="kind === 'all' ? 'max-h-[min(25dvh,200px)]' : ''"
            data-test="outline-folder-scroll"
            :data-folder-id="folderView.folder.id"
            :data-scroll-key="folderView.folder.key"
            @scroll="rememberScroll(folderView.folder.key, $event)"
          >
            <div
              v-for="rowView in folderView.rows"
              :key="rowView.row.key"
              draggable="true"
              :style="rowDropStyle(rowView.row)"
              @dragover.stop="drag.overRow(rowView.row, $event)"
              @drop.stop.prevent="drag.dropRow(rowView.row)"
              @dragstart="drag.start(rowView.row, folderView.folder.id)"
              @dragend="drag.end()"
            >
              <OutlineRow
                :row="rowView.row"
                :selected="isRowSelected(rowView.row)"
                :searching="view.active"
                :slices="rowView.slices"
                :folders="sectionView.section.folders"
                :folder-id="folderView.folder.id"
                :confirm-text="confirmTextFor(rowView.row)"
                @act="onRowAct(rowView.row, $event)"
              />
            </div>
          </div>
        </div>
        <div
          v-if="sectionView.rows.length > 0"
          class="shrink-0 overflow-y-auto overscroll-contain"
          :class="kind === 'all' ? 'max-h-[min(40dvh,320px)]' : ''"
          data-test="outline-section-scroll"
          :data-kind="sectionView.section.kind"
          :data-scroll-key="sectionView.section.key"
          @scroll="rememberScroll(sectionView.section.key, $event)"
        >
          <div
            v-for="rowView in sectionView.rows"
            :key="rowView.row.key"
            draggable="true"
            :style="rowDropStyle(rowView.row)"
            @dragover.stop="drag.overRow(rowView.row, $event)"
            @drop.stop.prevent="drag.dropRow(rowView.row)"
            @dragstart="drag.start(rowView.row, null)"
            @dragend="drag.end()"
          >
            <OutlineRow
              :row="rowView.row"
              :selected="isRowSelected(rowView.row)"
              :searching="view.active"
              :slices="rowView.slices"
              :folders="sectionView.section.folders"
              :folder-id="null"
              :confirm-text="confirmTextFor(rowView.row)"
              @act="onRowAct(rowView.row, $event)"
            />
          </div>
        </div>
      </template>
    </template>

    <DtEmpty
      v-if="
        view.active && view.scene.length === 0 && view.sections.length === 0
      "
      icon="search"
      title="没有匹配的内容"
      :hint="
        query.trim() ? `没有找到「${query.trim()}」` : '当前筛选下没有对象'
      "
      data-test="outline-search-empty"
    >
      <DtButton variant="soft" size="sm" @click="clearFilters">{{
        status === 'all' ? '清除搜索' : '清除筛选'
      }}</DtButton>
    </DtEmpty>
  </div>
</template>
