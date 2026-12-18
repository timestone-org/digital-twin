<script setup lang="ts">
/**
 * @fileoverview 页内全宽连线样式可视化工作台：顶栏上下文与视图开关 + 左侧实时交互
 * 走线画布（可拖动演示两端点、切换拓扑与模拟流动/非活跃态）+ 右侧连线样式检查器。
 *
 * ⚠ 本层自己不持有第二份配置草稿：一切写入经 `change` / `merge` / `endMerge`
 *   回到页面同一条 `Twin2dDoc` 撤销栈，退出工作台即与主画布完全同步。
 */
import type { Twin2dConfig, Twin2dEdgeStyle } from '@dt/twin2d'
import { DtButton, DtEmpty, DtResizableLayout, DtTag } from '@dt/ui'
import { computed, ref } from 'vue'

import { TWIN_2D_EDGE_STUDIO_PANES } from '../scripts/edgeStylePreview'
import { useTwin2dShortcuts } from '../scripts/shortcuts'
import { TWIN_2D_STYLE_ORIGIN_LABELS } from '../scripts/styleLibrary'
import {
  restoreBuiltinEdgeStyle,
  twin2dEdgeStyleOf,
  twin2dEdgeStyleOrigin,
  twin2dEdgeStyleUsage,
} from '../scripts/styleOps'
import { useStyleStudioHotkeys } from '../scripts/styleStudioShortcuts'
import EdgeStyleStudioCanvas from './EdgeStyleStudioCanvas.vue'
import StyleStudioShortcutHelp from './StyleStudioShortcutHelp.vue'
import EdgeStyleInspector from './inspector/EdgeStyleInspector.vue'

const props = defineProps<{
  config: Twin2dConfig
  styleId: string
}>()

const emit = defineEmits<{
  close: []
  change: [config: Twin2dConfig]
  merge: [config: Twin2dConfig, key: string]
  endMerge: []
  undo: []
  redo: []
  save: []
}>()

interface EdgeCanvasHandle {
  zoomIn: () => void
  zoomOut: () => void
  resetView: () => void
}

const edgeCanvas = ref<EdgeCanvasHandle | null>(null)
const showGrid = ref(true)
const checkerboard = ref(false)
const showShortcuts = ref(false)

const edgeStyle = computed<Twin2dEdgeStyle | null>(() =>
  twin2dEdgeStyleOf(props.config, props.styleId),
)

const origin = computed(() =>
  twin2dEdgeStyleOrigin(props.config, props.styleId),
)

const usedBy = computed(
  () => twin2dEdgeStyleUsage(props.config, props.styleId).length,
)

function onRestore(): void {
  const next = restoreBuiltinEdgeStyle(props.config, props.styleId)
  if (next !== props.config) emit('change', next)
}

useTwin2dShortcuts({
  grid: () => 1,
  suspended: () => showShortcuts.value,
  handlers: {
    save: () => emit('save'),
    undo: () => emit('undo'),
    redo: () => emit('redo'),
    copy: () => undefined,
    cut: () => undefined,
    paste: () => undefined,
    duplicate: () => undefined,
    remove: () => undefined,
    selectAll: () => undefined,
    escape: () => {
      if (showShortcuts.value) showShortcuts.value = false
    },
    nudge: () => undefined,
  },
})

useStyleStudioHotkeys({
  suspended: () => showShortcuts.value,
  onZoomIn: () => edgeCanvas.value?.zoomIn(),
  onZoomOut: () => edgeCanvas.value?.zoomOut(),
  onZoomReset: () => edgeCanvas.value?.resetView(),
  onToggleGrid: () => {
    showGrid.value = !showGrid.value
  },
  onToggleHelp: () => {
    showShortcuts.value = !showShortcuts.value
  },
})
</script>

<template>
  <div
    class="flex h-full min-h-0 flex-1 flex-col gap-2"
    data-test="edge-style-studio"
    :data-style-id="styleId"
  >
    <header
      class="flex shrink-0 flex-wrap items-center gap-2 rounded border border-border-subtle bg-surface-panel px-3 py-1.5"
      data-test="edge-style-studio-bar"
    >
      <DtButton
        size="sm"
        variant="outline"
        intent="neutral"
        icon="arrow-left"
        data-test="edge-studio-close"
        @click="emit('close')"
      >
        返回 2D 画布
      </DtButton>

      <div v-if="edgeStyle !== null" class="flex min-w-0 items-center gap-2">
        <span
          class="truncate text-sm font-medium text-text-primary"
          data-test="edge-studio-name"
        >
          {{ edgeStyle.name || edgeStyle.id }}
        </span>
        <span class="text-2xs text-text-disabled">{{ edgeStyle.id }}</span>
        <DtTag size="sm" :intent="origin === 'override' ? 'warning' : 'info'">
          {{ TWIN_2D_STYLE_ORIGIN_LABELS[origin] || '连线样式' }}
        </DtTag>
        <span class="text-2xs text-text-disabled">
          {{ usedBy }} 条连线引用
        </span>
        <DtButton
          v-if="origin === 'override'"
          size="xs"
          variant="soft"
          intent="neutral"
          icon="refresh-cw"
          data-test="edge-studio-restore"
          @click="onRestore"
        >
          恢复内置
        </DtButton>
      </div>

      <div class="ml-auto flex items-center gap-1">
        <DtButton
          size="xs"
          :variant="showGrid ? 'soft' : 'ghost'"
          :intent="showGrid ? 'primary' : 'neutral'"
          icon="layout-grid"
          data-test="edge-studio-toggle-grid"
          @click="showGrid = !showGrid"
        >
          网格
        </DtButton>
        <DtButton
          size="xs"
          :variant="checkerboard ? 'soft' : 'ghost'"
          :intent="checkerboard ? 'primary' : 'neutral'"
          icon="sun"
          title="切换透明棋盘背景以便核对浅色/深色对比度"
          data-test="edge-studio-toggle-checker"
          @click="checkerboard = !checkerboard"
        >
          棋盘底
        </DtButton>
        <DtButton
          size="xs"
          variant="ghost"
          intent="neutral"
          icon="keyboard"
          aria-label="工作台快捷键"
          title="快捷键速查（?）"
          data-test="studio-shortcut-help-btn"
          @click="showShortcuts = true"
        />
      </div>
    </header>

    <DtEmpty
      v-if="edgeStyle === null"
      class="flex-1"
      icon="link"
      title="未找到指定连线样式"
      hint="该连线样式可能已被删除，请返回画布重新选择。"
      data-test="edge-studio-empty"
    >
      <DtButton variant="outline" intent="neutral" @click="emit('close')">
        返回 2D 画布
      </DtButton>
    </DtEmpty>

    <DtResizableLayout
      v-else
      class="min-h-0 flex-1 overflow-hidden rounded border border-border-subtle"
      storage-key="dt.twin2d-editor.edge-style-studio"
      :stack-at="780"
      :panes="TWIN_2D_EDGE_STUDIO_PANES"
    >
      <template #canvas>
        <EdgeStyleStudioCanvas
          ref="edgeCanvas"
          :edge-style="edgeStyle"
          :show-grid="showGrid"
          :checkerboard="checkerboard"
        />
      </template>

      <template #inspector>
        <aside
          class="flex h-full min-h-0 flex-col bg-surface-panel"
          aria-label="连线样式属性"
          data-test="edge-studio-inspector"
        >
          <div class="min-h-0 flex-1 overflow-y-auto p-3">
            <EdgeStyleInspector
              :edge-style="edgeStyle"
              :config="config"
              @change="emit('change', $event)"
              @merge="(next, key) => emit('merge', next, key)"
              @end-merge="emit('endMerge')"
            />
          </div>
        </aside>
      </template>
    </DtResizableLayout>

    <StyleStudioShortcutHelp v-model:open="showShortcuts" mode="edge" />
  </div>
</template>
