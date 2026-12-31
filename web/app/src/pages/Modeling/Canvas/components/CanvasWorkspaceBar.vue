<script setup lang="ts">
/** @fileoverview 流程图工作栏：保存状态、选中节点配置与辅助操作，窄栏自动收敛次要动作。 */
import type { DtToolbarItem } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtButton, DtIconButton, DtTag, DtToolbar } from '@dt/ui'
import { computed, useSlots } from 'vue'
import { useAuthStore } from '@/stores/auth'
import CanvasWorkflowCopilot from './CanvasWorkflowCopilot.vue'
import type { WorkflowCopilotHost } from '../scripts/workflowCopilotHost'

const props = defineProps<{
  copilot?: WorkflowCopilotHost
  state: {
    isReadonly: boolean
    isReplaying: boolean
    isDirty: boolean
    canUndo: boolean
    canRedo: boolean
    canConfigure: boolean
    nodeCount: number
    progress: string
  }
  maxWidth?: number | undefined
}>()

const emit = defineEmits<{
  undo: []
  redo: []
  configure: []
  history: []
  shortcuts: []
  autoLayout: []
}>()

const slots = useSlots()
const auth = useAuthStore()
const canManage = computed(() => auth.can([PERMISSION_CODES.modelingManage]))
const hasExtra = computed(() => Boolean(slots.default))

const toolbarItems = computed<DtToolbarItem[]>(() => {
  const items: DtToolbarItem[] = []
  if (props.copilot !== undefined) {
    items.push({
      id: 'copilot',
      label: '工作流助手',
      priority: 1,
      pinned: true,
      group: '助手',
      minWidth: 96,
    })
  }
  items.push({
    id: 'configure',
    label: '配置选中节点',
    icon: 'settings',
    priority: 2,
    group: '编辑',
    disabled: !props.state.canConfigure,
    minWidth: 32,
  })
  if (canManage.value) {
    items.push(
      {
        id: 'autoLayout',
        label: '一键整理',
        description: '按依赖分列，尽量减少连线交叉，支持撤销',
        icon: 'distribute-horizontal',
        priority: 2,
        group: '编辑',
        disabled: props.state.isReadonly || props.state.nodeCount === 0,
        minWidth: 92,
      },
      {
        id: 'undo',
        label: '撤销',
        icon: 'undo',
        shortcut: '⌘Z',
        priority: 1,
        pinned: true,
        group: '编辑',
        disabled: props.state.isReadonly || !props.state.canUndo,
        minWidth: 32,
      },
      {
        id: 'redo',
        label: '重做',
        icon: 'redo',
        shortcut: '⌘⇧Z',
        priority: 1,
        pinned: true,
        group: '编辑',
        disabled: props.state.isReadonly || !props.state.canRedo,
        minWidth: 32,
      },
    )
  }
  items.push(
    {
      id: 'history',
      label: '训练历史',
      description: '在画布上回看本工作流的训练历史',
      icon: 'list-checks',
      priority: 3,
      group: '辅助',
      minWidth: 32,
    },
    {
      id: 'shortcuts',
      label: '快捷键',
      description: '快捷键与手势',
      icon: 'keyboard',
      priority: 4,
      group: '辅助',
      minWidth: 32,
    },
  )
  return items
})

/**
 * 响应工具栏溢出菜单选择并派发对应操作事件。
 * @param item 被选中的工具栏项
 */
function onOverflowSelect(item: DtToolbarItem): void {
  if (item.id === 'configure') emit('configure')
  else if (item.id === 'autoLayout') emit('autoLayout')
  else if (item.id === 'undo') emit('undo')
  else if (item.id === 'redo') emit('redo')
  else if (item.id === 'history') emit('history')
  else if (item.id === 'shortcuts') emit('shortcuts')
}
</script>

<template>
  <div class="canvas-workspace-bar" aria-label="流程图工作栏">
    <div class="canvas-workspace-bar__meta">
      <strong>流程图</strong>
      <DtTag>{{ state.nodeCount }} 个算子</DtTag>
      <DtTag v-if="state.isReplaying" intent="info">正在回看历史运行</DtTag>
      <DtTag v-else :intent="state.isDirty ? 'warning' : 'success'">{{
        state.isDirty ? '有未保存修改' : '已保存'
      }}</DtTag>
      <span
        v-if="state.progress"
        role="status"
        class="truncate text-caption text-text-secondary"
        >{{ state.progress }}</span
      >
    </div>

    <div class="canvas-workspace-bar__tools">
      <DtToolbar
        label="流程图操作"
        more-label="更多画布操作"
        :items="toolbarItems"
        :max-width="maxWidth"
        @select="onOverflowSelect"
      >
        <template #item-copilot>
          <CanvasWorkflowCopilot
            v-if="copilot"
            :key="copilot.pipelineId"
            :host="copilot"
          />
        </template>

        <template #item-configure>
          <DtIconButton
            size="sm"
            variant="soft"
            icon="settings"
            label="配置选中节点"
            tooltip="配置选中节点"
            :disabled="!state.canConfigure"
            @click="emit('configure')"
          />
        </template>

        <template #item-autoLayout>
          <DtButton
            size="sm"
            variant="outline"
            intent="neutral"
            icon="distribute-horizontal"
            title="按依赖分列，尽量减少连线交叉，支持撤销"
            :disabled="state.isReadonly || state.nodeCount === 0"
            @click="emit('autoLayout')"
          >
            一键整理
          </DtButton>
        </template>

        <template #item-undo>
          <DtIconButton
            variant="ghost"
            size="sm"
            icon="undo"
            label="撤销"
            tooltip="撤销（⌘Z）"
            :disabled="state.isReadonly || !state.canUndo"
            @click="emit('undo')"
          />
        </template>

        <template #item-redo>
          <DtIconButton
            variant="ghost"
            size="sm"
            icon="redo"
            label="重做"
            tooltip="重做（⌘⇧Z）"
            :disabled="state.isReadonly || !state.canRedo"
            @click="emit('redo')"
          />
        </template>

        <template #item-history>
          <DtIconButton
            variant="ghost"
            size="sm"
            icon="list-checks"
            label="训练历史"
            tooltip="在画布上回看本工作流的训练历史"
            @click="emit('history')"
          />
        </template>

        <template #item-shortcuts>
          <DtIconButton
            variant="ghost"
            size="sm"
            icon="keyboard"
            label="快捷键"
            tooltip="快捷键与手势"
            @click="emit('shortcuts')"
          />
        </template>

        <template v-if="hasExtra" #end>
          <slot />
        </template>
      </DtToolbar>
    </div>
  </div>
</template>

<style scoped lang="scss">
.canvas-workspace-bar {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  min-width: 0;
  padding: 0.375rem 0;

  &__meta {
    display: flex;
    flex: 0 1 auto;
    min-width: 0;
    align-items: center;
    gap: 0.5rem;
    white-space: nowrap;
  }

  &__tools {
    display: flex;
    flex: 1 1 auto;
    min-width: 0;
    align-items: center;
    justify-content: flex-end;
  }

  strong {
    flex: none;
    font-size: var(--font-size-body);
  }
}
</style>
