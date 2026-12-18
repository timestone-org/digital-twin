<script setup lang="ts">
/**
 * @fileoverview 编辑器动作条：撤销重做、吸附弹出设置、画布缩放、预览、数据与保存。
 * 使用 DtToolbar 按可用宽度自动收纳低频动作，保持单行无横向滚动。
 *
 * ⚠ 版本冲突时**保存被挡住**：重新加载自动升格为常驻高亮出口（ADR-0012）。
 * ⚠ 只放**任何时候都可能用**的入口；多选对齐与分布由右栏 `MultiSelectPanel` 承载。
 */
import type { DtSelectOption, DtToolbarItem } from '@dt/contracts'
import { DtIconButton, DtSelect, DtToolbar } from '@dt/ui'
import { computed } from 'vue'

import type { SnapConfig } from '@/features/dashboard/canvasSnap'
import { ZOOM_PRESETS, zoomPercent } from '@/features/dashboard/canvasZoom'
import type { CanvasZoom } from '@/features/dashboard/canvasZoom'
import EditorSaveStatus from '@/features/dashboard/EditorSaveStatus.vue'
import SnapSettingsFields from './SnapSettingsFields.vue'
import SnapSettingsPopover from './SnapSettingsPopover.vue'

const props = defineProps<{
  isDirty: boolean
  canUndo: boolean
  canRedo: boolean
  saving: boolean
  hasConflict: boolean
  showOfflineBindings?: boolean
  /** null = 跟随适应窗口。 */
  zoom: CanvasZoom
  /** 适应窗口的实际倍率，「适应」那一档要显示它才知道被压到了多少。 */
  fitScale: number
  snap: SnapConfig
  /** 当前是否处于画布（页面）选中态，用于高亮画布配置按钮。 */
  isCanvasSelected?: boolean | undefined
  /** 透传给 DtToolbar，便于测试与受控布局验证。 */
  maxWidth?: number | undefined
}>()

const emit = defineEmits<{
  undo: []
  redo: []
  save: []
  reload: []
  'update:zoom': [zoom: CanvasZoom]
  'set-snap': [patch: Partial<SnapConfig>]
  'select-canvas': []
  tidy: []
  help: []
  preview: []
  export: []
  offlineBindings: []
}>()

/** 适应档要显示**真实** letterbox 倍率，否则用户不知道自己被压到了多少。 */
const zoomOptions = computed<DtSelectOption[]>(() => [
  { value: 'fit', label: `适应窗口 ${zoomPercent(props.fitScale)}` },
  ...ZOOM_PRESETS.map((preset) => ({
    value: String(preset),
    label: zoomPercent(preset),
  })),
])

const zoomValue = computed(() =>
  props.zoom === null ? 'fit' : String(props.zoom),
)

const toolbarItems = computed<DtToolbarItem[]>(() => [
  {
    id: 'snap',
    label: '吸附与参考线',
    icon: 'magnet',
    priority: 1,
    group: '吸附与排版',
    keepOpen: true,
    minWidth: 74,
  },
  {
    id: 'zoom',
    label: '画布缩放',
    priority: 1,
    group: '画布视图',
    keepOpen: true,
    minWidth: 144,
  },
  {
    id: 'selectCanvas',
    label: '画布配置',
    description: '选中画布并配置页面与外观',
    icon: 'layout-template',
    shortcut: 'Esc',
    priority: 2,
    group: '画布视图',
    minWidth: 32,
  },
  {
    id: 'preview',
    label: '预览',
    icon: 'play',
    priority: 2,
    group: '画布视图',
    minWidth: 32,
  },
  {
    id: 'tidy',
    label: '整理布局',
    description: '消重叠并钳回边界',
    icon: 'layout-grid',
    priority: 3,
    group: '吸附与排版',
    minWidth: 32,
  },
  ...(props.showOfflineBindings
    ? [
        {
          id: 'offlineBindings',
          label: '离线点位绑定',
          icon: 'table',
          priority: 4,
          group: '数据与文件',
          minWidth: 32,
        } satisfies DtToolbarItem,
      ]
    : []),
  {
    id: 'export',
    label: '导出 JSON',
    icon: 'download',
    priority: 5,
    group: '数据与文件',
    minWidth: 32,
  },
  {
    id: 'reload',
    label: '重新加载',
    description: props.hasConflict
      ? '版本已过期，点击重新加载最新版本'
      : undefined,
    icon: 'refresh-cw',
    priority: 6,
    group: '数据与文件',
    pinned: props.hasConflict,
    attention: props.hasConflict ? 'danger' : undefined,
    minWidth: 32,
  },
  {
    id: 'help',
    label: '快捷键帮助',
    icon: 'keyboard',
    shortcut: '?',
    priority: 7,
    group: '辅助',
    minWidth: 32,
  },
])

function pickZoom(value: string): void {
  emit('update:zoom', value === 'fit' ? null : Number(value))
}

function onOverflowSelect(item: DtToolbarItem): void {
  switch (item.id) {
    case 'selectCanvas':
      emit('select-canvas')
      break
    case 'preview':
      emit('preview')
      break
    case 'tidy':
      emit('tidy')
      break
    case 'offlineBindings':
      emit('offlineBindings')
      break
    case 'export':
      emit('export')
      break
    case 'reload':
      emit('reload')
      break
    case 'help':
      emit('help')
      break
    default:
      break
  }
}
</script>

<template>
  <DtToolbar
    label="编辑器工具条"
    more-label="更多编辑器工具"
    :items="toolbarItems"
    :max-width="maxWidth"
    @select="onOverflowSelect"
  >
    <template #start>
      <DtIconButton
        size="sm"
        variant="ghost"
        icon="undo"
        label="撤销"
        tooltip="撤销"
        data-test="undo"
        :disabled="!canUndo"
        @click="emit('undo')"
      />
      <DtIconButton
        size="sm"
        variant="ghost"
        icon="redo"
        label="重做"
        tooltip="重做"
        data-test="redo"
        :disabled="!canRedo"
        @click="emit('redo')"
      />
    </template>

    <template #item-snap>
      <SnapSettingsPopover :snap="snap" @set-snap="emit('set-snap', $event)" />
    </template>
    <template #overflow-snap>
      <SnapSettingsFields :snap="snap" @set-snap="emit('set-snap', $event)" />
    </template>

    <template #item-zoom>
      <!-- ⚠ 定宽：不定的话下拉宽度跟着当前档的字数走，从「适应窗口 62%」切到
           「100%」整条工具栏右半边会横着跳一下。宽度按最长的那档「适应窗口 100%」留 -->
      <DtSelect
        size="sm"
        class="w-36 shrink-0"
        aria-label="画布缩放"
        data-test="zoom"
        :model-value="zoomValue"
        :options="zoomOptions"
        :display="{ searchable: false }"
        @update:model-value="pickZoom"
      />
    </template>
    <template #overflow-zoom>
      <div class="flex items-center justify-between gap-2 text-xs">
        <span class="text-text-secondary">画布缩放</span>
        <DtSelect
          size="sm"
          class="w-36 shrink-0"
          aria-label="画布缩放"
          data-test="zoom"
          :model-value="zoomValue"
          :options="zoomOptions"
          :display="{ searchable: false }"
          @update:model-value="pickZoom"
        />
      </div>
    </template>

    <template #item-selectCanvas>
      <DtIconButton
        size="sm"
        :pressed="Boolean(isCanvasSelected)"
        icon="layout-template"
        label="画布配置"
        tooltip="画布配置 (Esc)"
        data-test="select-canvas"
        @click="emit('select-canvas')"
      />
    </template>

    <template #item-preview>
      <DtIconButton
        size="sm"
        variant="ghost"
        intent="neutral"
        icon="play"
        label="预览"
        tooltip="预览"
        data-test="preview"
        @click="emit('preview')"
      />
    </template>

    <template #item-tidy>
      <DtIconButton
        size="sm"
        variant="ghost"
        intent="neutral"
        icon="layout-grid"
        label="整理布局"
        tooltip="整理布局：消重叠并钳回边界"
        data-test="tidy"
        @click="emit('tidy')"
      />
    </template>

    <template #item-offlineBindings>
      <DtIconButton
        size="sm"
        variant="ghost"
        intent="neutral"
        icon="table"
        label="离线点位绑定"
        tooltip="离线点位绑定"
        data-test="offline-bindings"
        @click="emit('offlineBindings')"
      />
    </template>

    <template #item-export>
      <DtIconButton
        size="sm"
        variant="ghost"
        intent="neutral"
        icon="download"
        label="导出 JSON"
        tooltip="导出 JSON"
        data-test="export"
        @click="emit('export')"
      />
    </template>

    <template #item-reload>
      <DtIconButton
        size="sm"
        :variant="hasConflict ? 'soft' : 'ghost'"
        :intent="hasConflict ? 'danger' : 'neutral'"
        icon="refresh-cw"
        label="重新加载"
        :tooltip="hasConflict ? '版本已过期，点击重新加载最新版本' : '重新加载'"
        data-test="reload"
        @click="emit('reload')"
      />
    </template>

    <template #item-help>
      <DtIconButton
        size="sm"
        variant="ghost"
        intent="neutral"
        icon="keyboard"
        label="快捷键帮助"
        tooltip="快捷键帮助"
        data-test="help"
        @click="emit('help')"
      />
    </template>

    <template #end>
      <EditorSaveStatus
        :is-dirty="isDirty"
        :has-conflict="hasConflict"
        allow-conflict
      />
      <DtIconButton
        size="sm"
        data-test="save"
        :loading="saving"
        :disabled="hasConflict || !isDirty"
        variant="solid"
        intent="primary"
        icon="save"
        label="保存"
        @click="emit('save')"
      />
    </template>
  </DtToolbar>
</template>
