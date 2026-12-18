<script setup lang="ts">
/**
 * @fileoverview 编辑器动作条：撤销重做、吸附控件与整理、画布缩放、
 * 快捷键帮助与保存。工具条自己不改文档，只把动作抛给页面统一编排。
 *
 * ⚠ 版本冲突时**保存被挡住**：这条路径的唯一出口是「重新加载」（ADR-0012）。
 * ⚠ 只放**任何时候都可能用**的入口。对齐与分布要先多选才成立，多选时右栏
 * 本来就摆着它们（`MultiSelectPanel`），摆在这里等于让一排常年禁用的键
 * 占着顶栏最贵的横向空间。
 */
import type { DtSegmentedOption, DtSelectOption } from '@dt/contracts'
import { DtSegmented, DtSelect, DtIconButton } from '@dt/ui'
import { computed } from 'vue'

import { SNAP_STEP_PRESETS } from '@/features/dashboard/canvasSnap'
import type { SnapConfig } from '@/features/dashboard/canvasSnap'
import { ZOOM_PRESETS, zoomPercent } from '@/features/dashboard/canvasZoom'
import type { CanvasZoom } from '@/features/dashboard/canvasZoom'
import EditorSaveStatus from '@/features/dashboard/EditorSaveStatus.vue'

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

const SNAP_MODES: readonly DtSegmentedOption[] = [
  { value: 'grid', label: '栅格' },
  { value: 'px', label: '像素' },
]

const STEP_OPTIONS: readonly DtSelectOption[] = SNAP_STEP_PRESETS.map(
  (step) => ({ value: String(step), label: `${step}px` }),
)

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

function pickZoom(value: string): void {
  emit('update:zoom', value === 'fit' ? null : Number(value))
}

function pickMode(value: string): void {
  emit('set-snap', { mode: value === 'px' ? 'px' : 'grid' })
}

function pickStep(value: string): void {
  emit('set-snap', { step: Number(value) })
}
</script>

<template>
  <div class="dt-toolbar" role="toolbar" aria-label="编辑器工具条">
    <div class="dt-toolbar__group">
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
    </div>

    <div class="dt-toolbar__group">
      <DtIconButton
        size="sm"
        :pressed="snap.enabled"
        icon="magnet"
        label="吸附总开关"
        tooltip="吸附总开关"
        data-test="snap-enabled"
        @click="emit('set-snap', { enabled: !snap.enabled })"
      />
      <DtSegmented
        size="sm"
        aria-label="吸附模式"
        data-test="snap-mode"
        :model-value="snap.mode"
        :options="SNAP_MODES"
        @update:model-value="pickMode"
      />
      <DtSelect
        size="sm"
        aria-label="像素步进"
        data-test="snap-step"
        :model-value="String(snap.step)"
        :options="STEP_OPTIONS"
        :disabled="snap.mode !== 'px'"
        @update:model-value="pickStep"
      />
      <DtIconButton
        size="sm"
        :pressed="snap.guides"
        icon="guides"
        label="智能参考线"
        tooltip="智能参考线"
        data-test="snap-guides"
        @click="emit('set-snap', { guides: !snap.guides })"
      />
      <!-- 整理与吸附同类：都是「让东西摆整齐」，且都不要求先选中什么 -->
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
    </div>

    <div class="dt-toolbar__group">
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
      <DtIconButton
        size="sm"
        :pressed="Boolean(isCanvasSelected)"
        icon="layout-template"
        label="画布配置"
        tooltip="画布配置 (Esc)"
        data-test="select-canvas"
        @click="emit('select-canvas')"
      />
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
    </div>

    <!-- 数据组：离线绑点与 JSON 导出 -->
    <div class="dt-toolbar__group">
      <DtIconButton
        v-if="showOfflineBindings"
        size="sm"
        variant="ghost"
        intent="neutral"
        icon="table"
        label="离线点位绑定"
        tooltip="离线点位绑定"
        @click="emit('offlineBindings')"
      />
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
    </div>

    <!-- 保存组：定宽状态槽 + 重新加载 + 保存；状态切换不改变工具条总宽 -->
    <div class="dt-toolbar__group">
      <EditorSaveStatus
        :is-dirty="isDirty"
        :has-conflict="hasConflict"
        allow-conflict
      />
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
    </div>
  </div>
</template>

<style scoped lang="scss">
// 窄屏时横向滚动，**不换行**：顶栏是定高的一行，换行会把第二行挤出可视区，
// 于是保存键在窄屏上直接消失——而滚动至少还够得着。
.dt-toolbar {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  overflow-x: auto;
  // ⚠ 必须显式写 overflow-y：只给 overflow-x 时另一轴会被算成 auto，焦点圈
  // （全局是 outline 2px + offset 2px）一露头就冒出一条竖滚动条
  overflow-y: hidden;
  // 上下各让出焦点圈那 4px，再用负外边距抵掉——否则 hidden 会把圈裁掉半边
  padding-block: 4px;
  margin-block: -4px;

  // 顶栏只有 64px 高，全局那条 10px 的滚动条在这儿太占地方
  &::-webkit-scrollbar {
    height: 6px;
  }

  &__group {
    display: flex;
    // ⚠ 不许压缩：压缩了图标键会先被挤成一条缝，而不是滚起来
    flex: none;
    gap: 4px;
    align-items: center;
  }

  // 组间那道竖线只有 16px 高、两侧各留 8px：整条边框会把每一组框成一个盒子，
  // 一排盒子挨着看反而更乱
  &__group:not(:last-child)::after {
    content: '';
    width: 1px;
    height: 16px;
    margin: 0 8px;
    background: var(--border-subtle);
  }
}
</style>
