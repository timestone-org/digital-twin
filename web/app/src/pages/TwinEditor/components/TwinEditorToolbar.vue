<script setup lang="ts">
/**
 * @fileoverview 孪生编辑器的顶栏动作：撤销重做、诊断计数与保存。
 * 挂在 `AppShell` 的 actions 插槽里，与大屏编辑器同一处；返回入口由外壳出，
 * 这里不再自带一个，免得同一行上有两个「返回」。
 * 工具栏自己不改文档，只把动作抛给页面统一编排。
 */
import type { TwinNavigationMode } from '@dt/twin-config'
import { DtButton, DtSegmented, DtIconButton } from '@dt/ui'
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
const NAVIGATION_OPTIONS = [
  { value: 'orbit', label: '轨道操作' },
  { value: 'game', label: '游戏操作' },
] as const

/** 分段控件给回来的是裸字符串；只接受已声明的两档。 */
function onNavigationMode(value: string): void {
  const option = NAVIGATION_OPTIONS.find((item) => item.value === value)
  if (option !== undefined) emit('update:navigationMode', option.value)
}
</script>

<template>
  <div class="dt-twin-bar" role="toolbar" aria-label="孪生编辑器工具条">
    <DtSegmented
      :model-value="navigationMode"
      :options="NAVIGATION_OPTIONS"
      size="sm"
      aria-label="编辑视口操作模式"
      @update:model-value="onNavigationMode"
    />

    <span class="dt-twin-bar__sep" />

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

    <span class="dt-twin-bar__sep" />

    <!-- 计数写在按钮上：诊断面板默认收着，不写数字就没人知道它有内容 -->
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

    <DtButton size="sm" variant="ghost" @click="emit('toggleFocus')">{{
      focusMode ? '恢复导航' : '专注配置'
    }}</DtButton>
    <DtButton
      size="sm"
      variant="soft"
      :disabled="!canBatch"
      @click="emit('batch')"
      >批量配置</DtButton
    >
    <span class="dt-twin-bar__sep" />

    <span class="dt-twin-bar__save">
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
    </span>
  </div>
</template>

<style scoped lang="scss">
.dt-twin-bar {
  display: flex;
  flex-wrap: wrap;
  min-width: 0;
  gap: 4px;
  align-items: center;

  &__sep {
    width: 1px;
    height: 16px;
    margin: 0 4px;
    background: var(--border-subtle);
  }

  &__save {
    display: inline-flex;
    flex: none;
    gap: 4px;
    align-items: center;
  }
}
</style>
