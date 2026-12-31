<script setup lang="ts">
/** @fileoverview 孪生编辑器左栏，提供对象筛选、大纲树与动画列表入口。 */
import type { BindingPayload } from '@dt/contracts'
import type { ModelAnimationEntry } from '@dt/three-core'
import { DtSelect, DtIconButton } from '@dt/ui'
import { computed, ref, watch, nextTick } from 'vue'
import {
  OUTLINE_KINDS,
  type OutlineKind,
  type OutlineStatus,
} from '../scripts/outlineScope'
import { TWIN_ENTITY_LABELS } from '../scripts/types'
import TwinAnimationList from './TwinAnimationList.vue'
import type { TwinConfig } from '@dt/twin-config'

import type { OutlinePlacement } from '../scripts/outlinePlacement'
import type { TwinEntityKind, TwinSelection } from '../scripts/types'
import TwinOutline from './TwinOutline.vue'

const props = withDefaults(
  defineProps<{
    config: TwinConfig
    bindings?: readonly BindingPayload[]
    animations?: {
      clips: readonly ModelAnimationEntry[]
      selected: string | null
      status: string
    }
    selection: TwinSelection | null
    /** 有诊断问题的实体 id 集合。 */
    flaggedIds: ReadonlySet<string>
    /** 待进入重命名状态的文件夹 id。 */
    renamingFolderId?: string | null
  }>(),
  { renamingFolderId: null, bindings: () => [] },
)

const emit = defineEmits<{
  focus: [TwinSelection]
  select: [TwinSelection]
  selectAnimation: [string]
  add: [TwinEntityKind]
  addInFolder: [{ kind: TwinEntityKind; folderId: string }]
  place: [OutlinePlacement]
  bulkAdd: []
  remove: [{ kind: TwinEntityKind; id: string }]
  duplicate: [{ kind: TwinEntityKind; id: string }]
  move: [{ kind: TwinEntityKind; id: string; delta: number }]
  toggleEditorVisible: [{ kind: TwinEntityKind; id: string }]
  addFolder: [TwinEntityKind]
  renameFolder: [{ id: string; name: string }]
  removeFolder: [string]
  moveIntoFolder: [{ folderId: string; id: string }]
  removeFromFolder: [string]
  createFolderWithItem: [{ kind: TwinEntityKind; id: string }]
}>()
const animationList = ref<{ reveal: () => void } | null>(null)
const kind = ref<OutlineKind>('all')
const status = ref<OutlineStatus>('all')
const outline = ref<{ revealSelected: () => void } | null>(null)
const kindOptions = computed(() =>
  OUTLINE_KINDS.map((value) => {
    if (value === 'all') return { value, label: '全部类别' }
    if (value === 'scene') return { value, label: '场景设置' }
    if (value === 'animations')
      return { value, label: `动画 · ${props.animations?.clips.length ?? 0}` }
    return {
      value,
      label: `${TWIN_ENTITY_LABELS[value]} · ${props.config[value].length}`,
    }
  }),
)
const statusOptions = [
  { value: 'all', label: '全部状态' },
  { value: 'issues', label: '配置问题' },
  { value: 'unbound', label: '未绑定点位' },
]
/**
 * 更新对象类别筛选。
 * @param value 选中的对象类别值
 */
function pickKind(value: string): void {
  const next = OUTLINE_KINDS.find((item) => item === value)
  if (next) kind.value = next
  if (next === 'animations') status.value = 'all'
}
/**
 * 更新配置状态筛选。
 * @param value 选中的状态筛选值
 */
function pickStatus(value: string): void {
  if (value === 'all' || value === 'issues' || value === 'unbound')
    status.value = value
}
/** 重置类别与状态筛选条件。 */
function resetFilters(): void {
  kind.value = 'all'
  status.value = 'all'
}
watch(
  () => props.selection,
  (selection) => {
    if (selection === null || kind.value === 'all') return
    kind.value = 'id' in selection ? selection.kind : 'scene'
    status.value = 'all'
  },
)
watch(
  () => props.animations?.selected,
  (selected) => {
    if (selected != null && kind.value !== 'all') kind.value = 'animations'
  },
)
/** 清除筛选并定位当前选中对象或动画。 */
function reveal(): void {
  resetFilters()
  if (props.animations?.selected != null)
    void nextTick(() => animationList.value?.reveal())
  else {
    outline.value?.revealSelected()
    if (props.selection !== null) emit('focus', props.selection)
  }
}
</script>

<template>
  <div class="flex min-h-0 flex-col" data-test="twin-left-pane">
    <div class="flex shrink-0 flex-col gap-1 border-b border-border-subtle p-1">
      <DtSelect
        :model-value="kind"
        :options="kindOptions"
        size="sm"
        aria-label="对象类别"
        @update:model-value="pickKind"
      />
      <div class="flex items-center gap-1">
        <DtSelect
          class="min-w-0 flex-1"
          :model-value="status"
          :options="statusOptions"
          :disabled="kind === 'animations'"
          size="sm"
          aria-label="配置状态筛选"
          @update:model-value="pickStatus"
        />
        <DtIconButton
          size="sm"
          variant="ghost"
          intent="neutral"
          icon="focus"
          label="定位选中"
          @click="reveal"
        />
      </div>
    </div>
    <div class="min-h-0 flex-1 overflow-y-auto">
      <TwinOutline
        v-show="kind !== 'animations'"
        ref="outline"
        :kind="kind"
        :status="status"
        :bindings="props.bindings"
        :config="config"
        :selection="selection"
        :flagged-ids="flaggedIds"
        :renaming-folder-id="renamingFolderId"
        @reset-filters="resetFilters"
        @select="emit('select', $event)"
        @add="emit('add', $event)"
        @add-in-folder="emit('addInFolder', $event)"
        @place="emit('place', $event)"
        @bulk-add="emit('bulkAdd')"
        @remove="emit('remove', $event)"
        @duplicate="emit('duplicate', $event)"
        @move="emit('move', $event)"
        @toggle-editor-visible="emit('toggleEditorVisible', $event)"
        @add-folder="emit('addFolder', $event)"
        @rename-folder="emit('renameFolder', $event)"
        @remove-folder="emit('removeFolder', $event)"
        @move-into-folder="emit('moveIntoFolder', $event)"
        @remove-from-folder="emit('removeFromFolder', $event)"
        @create-folder-with-item="emit('createFolderWithItem', $event)"
      />
      <TwinAnimationList
        v-if="animations"
        v-show="kind === 'all' || kind === 'animations'"
        ref="animationList"
        :clips="animations.clips"
        :config="config.model.animations"
        :selected="animations.selected"
        :status="animations.status"
        @select="emit('selectAnimation', $event)"
      />
    </div>
  </div>
</template>
