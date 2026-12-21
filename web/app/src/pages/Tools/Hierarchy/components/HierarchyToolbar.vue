<script setup lang="ts">
/** @fileoverview 项目概览、画布编辑与图纸导出的分组工具栏，桌面窄栏按优先级自动收纳。 */
import { computed } from 'vue'
import {
  DtButton,
  DtCard,
  DtDropdownMenu,
  DtIcon,
  DtIconButton,
  DtTag,
  DtToolbar,
} from '@dt/ui'
import type { DtMenuItem, DtToolbarItem } from '@dt/contracts'
import type { HierarchyEditor } from '../scripts/useHierarchyDocument'
import type { ExportFormat, NodeKind } from '../scripts/types'
import {
  HIERARCHY_EXPORT_FORMATS,
  buildAlignOptions,
  buildCompactEditOptions,
  buildDesktopToolItems,
  isAlignment,
  isExportFormat,
} from '../scripts/toolbarOptions'
import HierarchyGuidePopover from './HierarchyGuidePopover.vue'

const props = withDefaults(
  defineProps<{
    editor: HierarchyEditor
    readonly: boolean
    busy: boolean
    mode: string
    compact?: boolean
    panels?: { projects: boolean; inspector: boolean }
    maxWidth?: number | undefined
  }>(),
  { panels: () => ({ projects: true, inspector: true }) },
)

const emit = defineEmits<{
  projects: []
  inspector: []
  add: [kind: NodeKind]
  arrange: []
  draw: []
  edit: []
  export: [format: ExportFormat]
}>()

const document = computed(() => props.editor.document.value)
const meterCount = computed(
  () =>
    document.value?.nodes.filter((node) => node.kind === 'meter').length ?? 0,
)
const junctionCount = computed(
  () =>
    document.value?.nodes.filter((node) => node.kind === 'junction').length ??
    0,
)
const selectionCount = computed(() => props.editor.selectedIds.value.length)
const isEditable = computed(() => !props.readonly && props.mode === 'edit')

const toolbarSnapshot = computed(() => ({
  isEditable: isEditable.value,
  readonly: props.readonly,
  busy: props.busy,
  hasNodes: Boolean(document.value?.nodes.length),
  canUndo: Boolean(props.editor.past.value.length),
  canRedo: Boolean(props.editor.future.value.length),
  selectionCount: selectionCount.value,
  hasEdgeSelection: Boolean(props.editor.edgeId.value),
}))

const alignOptions = computed(() => buildAlignOptions(selectionCount.value))
const editOptions = computed(() =>
  buildCompactEditOptions(toolbarSnapshot.value, alignOptions.value),
)
const desktopToolItems = computed(() =>
  buildDesktopToolItems(toolbarSnapshot.value),
)

/**
 * 执行编辑菜单对应的画布操作。
 * @param item 选中的菜单项
 */
function editAction(item: DtMenuItem) {
  if (props.busy || props.readonly || props.mode !== 'edit') return
  switch (item.value) {
    case 'undo':
      return props.editor.undo()
    case 'redo':
      return props.editor.undo(true)
    case 'arrange':
      return emit('arrange')
    case 'remove':
      return props.editor.remove()
    default:
      return align(item)
  }
}

/**
 * 分发桌面溢出工具栏选择事件。
 * @param item 选中的工具栏项
 */
function onDesktopOverflowSelect(item: DtToolbarItem) {
  switch (item.id) {
    case 'projects':
      return emit('projects')
    case 'inspector':
      return emit('inspector')
    case 'undo':
      return props.editor.undo()
    case 'redo':
      return props.editor.undo(true)
    case 'remove':
      return props.editor.remove()
    case 'arrange':
      return emit('arrange')
    default:
      return
  }
}

/**
 * 按菜单项对选中节点执行对齐或分布。
 * @param item 选中的对齐菜单项
 */
function align(item: DtMenuItem) {
  if (isAlignment(item.value)) props.editor.align(item.value)
}

/**
 * 触发所选格式的导出事件。
 * @param item 选中的导出格式菜单项
 */
function exportFile(item: DtMenuItem) {
  if (isExportFormat(item.value)) emit('export', item.value)
}

/**
 * 写入拖拽节点类型数据。
 * @param event 拖拽开始事件
 * @param kind 节点类型
 */
function drag(event: DragEvent, kind: NodeKind) {
  if (!props.busy)
    event.dataTransfer?.setData('application/hierarchy-node', kind)
}
</script>

<template>
  <DtCard
    padding="none"
    class="hierarchy-toolbar shrink-0 overflow-hidden"
    :class="{ 'is-compact': compact }"
    aria-label="层级图工具栏"
  >
    <div class="workspace-heading">
      <div class="workspace-identity flex min-w-0 flex-1 items-center gap-2.5">
        <span v-if="!compact" class="project-symbol" aria-hidden="true">
          <DtIcon name="network" :size="18" />
        </span>
        <div class="min-w-0 flex-1">
          <div class="flex min-w-0 flex-wrap items-center gap-2">
            <h2
              class="m-0 min-w-0 truncate text-base font-semibold text-text-title"
              :title="document?.title"
            >
              {{ document?.title }}
            </h2>
            <DtTag
              v-if="!compact"
              size="sm"
              :intent="mode === 'drawing' ? 'info' : 'neutral'"
            >
              {{ mode === 'edit' ? '关系编辑' : '标准图预览' }}
            </DtTag>
          </div>
          <p
            class="m-0 mt-0.5 flex flex-wrap items-center gap-x-2 text-xs tabular-nums text-text-secondary"
          >
            <template v-if="compact"
              >计量 {{ meterCount }} · 汇流 {{ junctionCount }} · 连接
              {{ document?.edges.length ?? 0 }}</template
            >
            <template v-else
              >{{ meterCount }} 个计量节点 · {{ junctionCount }} 个汇流点 ·
              {{ document?.edges.length ?? 0 }} 条连接</template
            >
          </p>
        </div>
      </div>

      <div class="workspace-actions flex shrink-0 flex-wrap items-center gap-2">
        <DtButton
          v-if="mode === 'drawing' && !compact"
          size="sm"
          variant="outline"
          intent="neutral"
          icon="undo"
          :disabled="busy"
          @click="emit('edit')"
        >
          返回编辑
        </DtButton>
        <DtDropdownMenu
          label="导出层级图"
          :items="HIERARCHY_EXPORT_FORMATS"
          :disabled="busy"
          @select="exportFile"
        >
          <template #trigger="{ toggle, isOpen }">
            <DtButton
              size="sm"
              variant="outline"
              intent="neutral"
              :disabled="busy"
              :aria-expanded="isOpen"
              aria-haspopup="menu"
              @click="toggle"
            >
              <template v-if="!compact" #leading>
                <DtIcon name="download" :size="14" />
              </template>
              导出
              <template #trailing>
                <DtIcon name="chevron-down" :size="14" />
              </template>
            </DtButton>
          </template>
        </DtDropdownMenu>
        <DtButton
          size="sm"
          variant="solid"
          intent="primary"
          :disabled="busy"
          @click="emit('draw')"
        >
          <template v-if="!compact" #leading>
            <DtIcon name="eye" :size="14" />
          </template>
          {{ mode === 'drawing' ? '重新生成' : '生成层级图' }}
        </DtButton>
      </div>
    </div>

    <div v-if="compact" class="workspace-tools">
      <template v-if="isEditable">
        <div class="tool-group">
          <DtButton
            size="sm"
            variant="soft"
            intent="primary"
            draggable="true"
            :disabled="busy"
            title="点击添加，或拖入画布"
            @dragstart="drag($event, 'meter')"
            @click="emit('add', 'meter')"
          >
            <template #leading><DtIcon name="plus" :size="14" /></template>
            计量节点
          </DtButton>
          <DtButton
            size="sm"
            variant="outline"
            intent="neutral"
            draggable="true"
            :disabled="busy"
            title="组织公共连接，不占逻辑层级"
            @dragstart="drag($event, 'junction')"
            @click="emit('add', 'junction')"
          >
            <template #leading><DtIcon name="plus" :size="14" /></template>
            汇流点
          </DtButton>
        </div>
        <DtDropdownMenu
          label="层级图编辑工具"
          :items="editOptions"
          :disabled="busy"
          @select="editAction"
        >
          <template #trigger="{ toggle, isOpen, panelId }">
            <DtButton
              size="sm"
              variant="ghost"
              intent="neutral"
              aria-label="编辑工具"
              aria-haspopup="menu"
              :aria-expanded="isOpen"
              :aria-controls="panelId"
              :disabled="busy"
              @click="toggle"
            >
              编辑工具
              <template #trailing>
                <DtIcon name="chevron-down" :size="14" />
              </template>
            </DtButton>
          </template>
        </DtDropdownMenu>
      </template>
      <template v-else>
        <DtButton
          v-if="mode === 'drawing'"
          size="sm"
          variant="outline"
          intent="neutral"
          icon="undo"
          :disabled="busy"
          @click="emit('edit')"
        >
          返回编辑
        </DtButton>
        <span class="text-xs text-text-secondary">
          {{
            readonly
              ? '只读模式 · 可浏览关系、生成与导出图纸'
              : '可在配置面板调整图纸宽度'
          }}
        </span>
      </template>
      <HierarchyGuidePopover class="ml-auto" />
    </div>

    <div v-else class="workspace-tools">
      <DtToolbar
        :key="isEditable ? 'edit' : 'view'"
        label="层级图画布工具"
        more-label="更多画布工具"
        align="between"
        :items="desktopToolItems"
        :max-width="maxWidth"
        @select="onDesktopOverflowSelect"
      >
        <template v-if="isEditable" #start>
          <DtButton
            size="sm"
            variant="soft"
            intent="primary"
            draggable="true"
            :disabled="busy"
            title="点击添加，或拖入画布"
            @dragstart="drag($event, 'meter')"
            @click="emit('add', 'meter')"
          >
            <template #leading><DtIcon name="plus" :size="14" /></template>
            计量节点
          </DtButton>
          <DtButton
            size="sm"
            variant="outline"
            intent="neutral"
            draggable="true"
            :disabled="busy"
            title="组织公共连接，不占逻辑层级"
            @dragstart="drag($event, 'junction')"
            @click="emit('add', 'junction')"
          >
            <template #leading><DtIcon name="plus" :size="14" /></template>
            汇流点
          </DtButton>
        </template>

        <template #item-projects>
          <DtIconButton
            icon="folder"
            label="项目列表"
            :pressed="props.panels.projects"
            @click="emit('projects')"
          />
        </template>

        <template #item-inspector>
          <DtIconButton
            icon="settings"
            label="配置面板"
            :pressed="props.panels.inspector"
            @click="emit('inspector')"
          />
        </template>

        <template #item-undo>
          <DtIconButton
            :disabled="busy || !editor.past.value.length"
            icon="undo"
            label="撤销"
            tooltip="撤销 · Ctrl / ⌘ Z"
            @click="editor.undo()"
          />
        </template>

        <template #item-redo>
          <DtIconButton
            :disabled="busy || !editor.future.value.length"
            icon="redo"
            label="重做"
            tooltip="重做 · Ctrl / ⌘ Shift Z"
            @click="editor.undo(true)"
          />
        </template>

        <template #item-remove>
          <DtIconButton
            :disabled="busy || (!selectionCount && !editor.edgeId.value)"
            intent="danger"
            icon="trash"
            label="删除选中"
            @click="editor.remove"
          />
        </template>

        <template #item-arrange>
          <DtButton
            size="sm"
            variant="ghost"
            intent="neutral"
            icon="workflow"
            :disabled="busy || !document?.nodes.length"
            @click="emit('arrange')"
          >
            整理画布
          </DtButton>
        </template>

        <template #item-align>
          <DtDropdownMenu
            label="对齐与分布"
            :items="alignOptions"
            :disabled="busy || selectionCount < 2"
            @select="align"
          >
            <template #trigger="{ toggle, isOpen }">
              <DtButton
                size="sm"
                variant="ghost"
                intent="neutral"
                icon="align-left"
                :disabled="busy || selectionCount < 2"
                :aria-expanded="isOpen"
                aria-haspopup="menu"
                title="选择至少 2 个节点进行对齐；等距分布需 3 个"
                @click="toggle"
              >
                对齐与分布
                <template #trailing>
                  <DtIcon name="chevron-down" :size="12" />
                </template>
              </DtButton>
            </template>
          </DtDropdownMenu>
        </template>
        <template #overflow-align="{ close }">
          <div class="flex flex-col gap-1">
            <span class="text-xs text-text-disabled">对齐与分布</span>
            <div class="grid grid-cols-2 gap-1">
              <DtButton
                v-for="option in alignOptions"
                :key="option.value"
                size="xs"
                variant="ghost"
                intent="neutral"
                :disabled="busy || selectionCount < 2 || option.disabled"
                @click="
                  () => {
                    align(option)
                    close()
                  }
                "
              >
                <template v-if="option.icon" #leading>
                  <DtIcon :name="option.icon" :size="12" />
                </template>
                {{ option.label }}
              </DtButton>
            </div>
          </div>
        </template>

        <template #item-selection>
          <DtTag size="sm" intent="info">
            已选 {{ selectionCount }} 个节点
          </DtTag>
        </template>
        <template #overflow-selection>
          <DtTag size="sm" intent="info">
            已选 {{ selectionCount }} 个节点
          </DtTag>
        </template>

        <template #item-modeHint>
          <span class="truncate text-xs text-text-secondary">
            {{
              readonly
                ? '只读模式 · 可浏览关系、生成与导出图纸'
                : '可在配置面板调整图纸宽度'
            }}
          </span>
        </template>
        <template #overflow-modeHint>
          <span class="text-xs text-text-secondary">
            {{
              readonly
                ? '只读模式 · 可浏览关系、生成与导出图纸'
                : '可在配置面板调整图纸宽度'
            }}
          </span>
        </template>

        <template #end>
          <HierarchyGuidePopover />
        </template>
      </DtToolbar>
    </div>
  </DtCard>
</template>

<style scoped lang="scss">
.workspace-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
}

.project-symbol {
  display: grid;
  width: 34px;
  height: 34px;
  flex-shrink: 0;
  place-items: center;
  border: 1px solid rgba(var(--accent-primary-rgb), 0.25);
  border-radius: var(--radius-md);
  background: rgba(var(--accent-primary-rgb), 0.1);
  color: var(--accent-on-surface);
}

.workspace-tools {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border-top: 1px solid var(--border-subtle);
  background: var(--surface-sunken);
}

.tool-group {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-right: 8px;
  border-right: 1px solid var(--border-subtle);
}

.is-compact {
  --ctl-btn-px-sm: 8px;

  .workspace-heading {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 8px;
    padding: 8px 10px;
  }

  .workspace-tools {
    flex-wrap: wrap;
    gap: 6px;
    padding: 6px 8px;
  }

  .workspace-actions {
    gap: 6px;
  }

  .tool-group {
    padding-right: 6px;
  }
}

:global(.dt-menu[aria-label='层级图编辑工具']) {
  max-height: calc(50dvh - 48px);
  overflow-y: auto;
}
</style>
