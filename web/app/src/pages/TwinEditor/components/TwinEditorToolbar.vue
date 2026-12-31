<script setup lang="ts">
/**
 * @fileoverview 孪生编辑器顶栏工具条，提供撤销重做、视口操作模式切换、诊断计数、批量配置与保存入口。
 */
import type { DtToolbarItem } from '@dt/contracts'
import type { TwinNavigationMode } from '@dt/twin-config'
import { DtButton, DtIconButton, DtSegmented, DtToolbar } from '@dt/ui'
import { computed } from 'vue'

import EditorSaveStatus from '@/features/dashboard/EditorSaveStatus.vue'

const props = defineProps<{
  focusMode?: boolean
  canBatch?: boolean
  isDirty: boolean
  isSaving: boolean
  canUndo: boolean
  canRedo: boolean
  issueCount: number
  navigationMode: TwinNavigationMode
  maxWidth?: number | undefined
}>()

const emit = defineEmits<{
  save: []
  toggleFocus: []
  batch: []
  undo: []
  redo: []
  toggleIssues: []
  'update:navigationMode': [mode: TwinNavigationMode]
}>()

const hasIssues = computed(() => props.issueCount > 0)

// 紧凑模式下的视口操作模式选项
const COMPACT_NAV_OPTIONS = [
  { value: 'orbit', label: '环绕' },
  { value: 'game', label: '飞行' },
] as const

// 展开模式下的视口操作模式选项
const FULL_NAV_OPTIONS = [
  { value: 'orbit', label: '环绕视角' },
  { value: 'game', label: '自由飞行' },
] as const

const toolbarItems = computed<DtToolbarItem[]>(() => [
  {
    id: 'navigationMode',
    label: '编辑视口操作模式',
    priority: 1,
    group: '视口控制',
    keepOpen: true,
    minWidth: 102,
  },
  {
    id: 'issues',
    label: `配置问题（${props.issueCount}）`,
    icon: hasIssues.value ? 'alert-circle' : 'check',
    priority: 1,
    group: '诊断',
    pinned: hasIssues.value,
    attention: hasIssues.value ? 'danger' : undefined,
    minWidth: 56,
  },
  {
    id: 'batch',
    label: '批量配置',
    icon: 'layers',
    priority: 2,
    group: '效率工具',
    disabled: !props.canBatch,
    minWidth: 80,
  },
  {
    id: 'focus',
    label: props.focusMode ? '恢复导航' : '专注配置',
    icon: props.focusMode ? 'minimize' : 'maximize',
    priority: 3,
    group: '视口控制',
    pinned: props.focusMode === true,
    minWidth: 80,
  },
])

/**
 * 校验并切换编辑视口操作模式。
 * @param value 目标操作模式标识
 */
function onNavigationMode(value: string): void {
  const option = FULL_NAV_OPTIONS.find((item) => item.value === value)
  if (option !== undefined) emit('update:navigationMode', option.value)
}

/**
 * 处理工具条溢出菜单中的操作选择。
 * @param item 选中的工具条菜单项
 */
function onOverflowSelect(item: DtToolbarItem): void {
  if (item.id === 'issues') emit('toggleIssues')
  else if (item.id === 'batch') emit('batch')
  else if (item.id === 'focus') emit('toggleFocus')
}
</script>

<template>
  <DtToolbar
    label="孪生编辑器工具条"
    more-label="更多孪生工具"
    :items="toolbarItems"
    :max-width="maxWidth"
    @select="onOverflowSelect"
  >
    <template #start>
      <DtIconButton
        size="sm"
        variant="ghost"
        intent="neutral"
        icon="undo"
        label="撤销"
        tooltip="撤销（Ctrl/⌘ Z）"
        data-test="undo"
        :disabled="!canUndo"
        @click="emit('undo')"
      />
      <DtIconButton
        size="sm"
        variant="ghost"
        intent="neutral"
        icon="redo"
        label="重做"
        tooltip="重做（Ctrl/⌘ Shift Z）"
        data-test="redo"
        :disabled="!canRedo"
        @click="emit('redo')"
      />
    </template>

    <template #item-navigationMode>
      <DtSegmented
        :model-value="navigationMode"
        :options="COMPACT_NAV_OPTIONS"
        size="sm"
        aria-label="编辑视口操作模式"
        title="切换编辑视口：环绕视角 / 自由飞行"
        @update:model-value="onNavigationMode"
      />
    </template>
    <template #overflow-navigationMode>
      <div class="flex items-center justify-between gap-2 text-xs">
        <span class="text-text-secondary">视口操作</span>
        <DtSegmented
          :model-value="navigationMode"
          :options="FULL_NAV_OPTIONS"
          size="sm"
          aria-label="编辑视口操作模式"
          @update:model-value="onNavigationMode"
        />
      </div>
    </template>

    <template #item-issues>
      <DtButton
        size="sm"
        :variant="hasIssues ? 'soft' : 'ghost'"
        :intent="hasIssues ? 'danger' : 'neutral'"
        :icon="hasIssues ? 'alert-circle' : 'check'"
        :aria-label="`配置问题 ${issueCount} 条`"
        :title="`配置问题 ${issueCount} 条`"
        data-test="issues"
        @click="emit('toggleIssues')"
      >
        {{ issueCount }}
      </DtButton>
    </template>

    <template #item-batch>
      <DtButton
        size="sm"
        variant="soft"
        :disabled="!canBatch"
        data-test="batch"
        @click="emit('batch')"
      >
        批量配置
      </DtButton>
    </template>

    <template #item-focus>
      <DtButton
        size="sm"
        :variant="focusMode ? 'soft' : 'ghost'"
        :intent="focusMode ? 'primary' : 'neutral'"
        data-test="focus-mode"
        @click="emit('toggleFocus')"
      >
        {{ focusMode ? '恢复导航' : '专注配置' }}
      </DtButton>
    </template>

    <template #end>
      <EditorSaveStatus :is-dirty="isDirty" />
      <DtIconButton
        size="sm"
        data-test="save"
        :loading="isSaving"
        :disabled="!isDirty"
        variant="solid"
        intent="primary"
        icon="save"
        label="保存"
        tooltip="保存（Ctrl/⌘ S）"
        @click="emit('save')"
      />
    </template>
  </DtToolbar>
</template>
