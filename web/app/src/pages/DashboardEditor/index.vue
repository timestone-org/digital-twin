<script setup lang="ts">
/**
 * @fileoverview 大屏编辑器：模块库与图层树（左）/ 画布（中）/ 属性与绑点（右）。
 *
 * ⚠ 整树替换必带 `expected_version`，409 走「重新加载」而不是静默覆盖（ADR-0012）。
 * ⚠ 节点与绑定的 id 由前端**创建时**给一次就不再变，保存前后顺序也不变——
 * 后端按 id 三路比对、按固定序返回，两边任一处重排都会让 diff 失去意义。
 * ⚠ 加载防竞态收在 `useDashboardDoc`：大屏可以被连着切，慢的那次后返回会把
 * 新屏的内容覆盖成旧屏的，且没有任何报错。
 */
import type { ModuleManifest } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { getModule, listModules } from '@dt/modules'
import { useConfirm, useToast } from '@dt/ui'
import { computed, onUnmounted, provide, ref } from 'vue'
import { useRoute } from 'vue-router'

import { installDashboardModules } from '@/bootstrap/dashboard'
import { AppShell } from '@/components/layout'
import { useDashboardDoc } from '@/composables/useDashboardDoc'
import { useDashboardEditor } from '@/composables/useDashboardEditor'
import { snapStep } from '@/features/dashboard/canvasSnap'
import PointBindingChoiceDialog from '@/features/dashboard/PointBindingChoiceDialog.vue'
import { migrateLegacyEditorLayout } from '@/features/workspace/legacyEditorLayout'
import { DASHBOARD_THEME_KEY } from '@/features/dashboard/useDashboardTheme'
import { useAuthStore } from '@/stores/auth'
import { createEditorActions } from './scripts/editorActions'
import { useEditorDataSources } from './scripts/useEditorDataSources'
import { createArrangeActions } from './scripts/editorArrange'
import { useEditorChrome } from './scripts/useEditorChrome'
import { useEditorCanvasState } from './scripts/useEditorCanvasState'
import { readDashboardSeries } from '@/runtime/seriesReader'
import { useEditorThumbnail } from './scripts/editorThumbnail'
import { useEditorExtras } from './scripts/useEditorExtras'
import { useEditorMeta } from './scripts/useEditorMeta'
import { createEditorPageOps } from './scripts/useEditorPageOps'
import { createEditorInspector } from './scripts/useEditorInspector'
import { DtPageState, DtResizableLayout } from '@dt/ui'
import { createEditorSurface } from './scripts/useEditorSurface'
import { useEditorVisibility } from './scripts/useEditorVisibility'
import { useOfflineBindings } from './scripts/useOfflineBindings'
import EditorCanvas from './components/EditorCanvas.vue'
import EditorNotices from './components/EditorNotices.vue'
import EditorOverlays from './components/EditorOverlays.vue'
import EditorToolbar from './components/EditorToolbar.vue'
import LeftRail from './components/LeftRail.vue'
import OfflineBindingDialog from './components/OfflineBindingDialog.vue'
import RightRail from './components/RightRail.vue'

const route = useRoute()
const toast = useToast()
const confirm = useConfirm()
const auth = useAuthStore()

installDashboardModules()

migrateLegacyEditorLayout({
  previousKey: 'dt.editor.panes',
  nextKey: 'dt.dashboard-editor.layout',
  paneIds: ['library', 'canvas', 'inspector'],
})

const manifests = listModules()
const getManifest = (moduleType: string): ModuleManifest | undefined =>
  getModule(moduleType)

const file = useDashboardDoc()
const editor = useDashboardEditor(getManifest)
const pickingFieldKey = ref<string | null>(null)
const menuHighlightId = ref<string | null>(null)

const values = useEditorDataSources(file.dashboard, () => editor.nodes.value)

const dashboardId = computed(() => String(route.params.dashboardId ?? ''))
const hasDashboard = computed(
  () => file.dashboard.value?.id === dashboardId.value,
)
const meta = useEditorMeta(file.dashboard)
const { design, zoom, canvasRef, fitScale, centerOn } = useEditorCanvasState(
  file.dashboard,
  meta.draft,
)

const actions = createEditorActions({
  editor,
  dashboardId: () => file.dashboard.value?.id ?? null,
  getManifest,
  design: () => design.value,
})

provide(DASHBOARD_THEME_KEY, () => meta.draft.value?.themeJson)
const chrome = useEditorChrome(file.dashboard, meta)
const { snap, grid } = chrome

const arrange = createArrangeActions({
  editor,
  getManifest,
  design: () => design.value,
  steps: () => snapStep(design.value, grid.value, snap.value),
  dashboardId: () => file.dashboard.value?.id ?? null,
  chrome,
  notify: (message, tone) =>
    tone === 'warning' ? toast.warning(message) : toast.success(message),
})

const surface = createEditorSurface({
  editor,
  actions,
  arrange,
  getManifest,
  onRejected: (message) => toast.error(message),
})

const inspector = createEditorInspector({
  editor,
  actions,
  surface,
  meta,
  centerOn,
})

const captureThumbnail = useEditorThumbnail(getManifest, {
  readBinding: values.readBinding,
  readSeries: readDashboardSeries,
})

const ops = createEditorPageOps({
  captureThumbnail,
  editor,
  actions,
  arrange,
  file,
  meta,
  confirm,
  toast,
  dashboardId: () => dashboardId.value,
  pickingFieldKey,
  getManifest,
})

const offlineAccess = computed(() => ({
  collect: auth.can([PERMISSION_CODES.collectView]),
  dataset: auth.can([PERMISSION_CODES.datasetView]),
}))
const offline = useOfflineBindings({
  file,
  editor,
  getManifest,
  access: () => offlineAccess.value,
  isMetaDirty: () => meta.isDirty.value,
  onSaved: (count) => toast.success(`已保存 ${count} 条绑定`),
})

const extras = useEditorExtras({
  editor,
  actions,
  arrange,
  chrome,
  dashboard: file.dashboard,
  design: () => design.value,
  snap: () => snap.value,
  grid: () => grid.value,
  zoom,
  fitScale: () => fitScale.value,
  save: ops.save,
  removeSelected: () => void ops.removeSelected(),
  toggleLock: surface.onToggleLock,
  selectOverlap: surface.onSelectOverlap,
  openSubEditor: ops.openSubEditor,
  consumePicker: () => {
    if (!offline.open.value) return ops.consumePicker()
    offline.setOpen(false)
    return true
  },
  modalOpen: () => offline.open.value || pickingFieldKey.value !== null,
  confirm,
  stageEl: () => canvasRef.value?.stageRef ?? null,
  centerOn,
  onExportFailed: (message) => toast.error(message),
  getManifest,
  dashboardId: () => dashboardId.value,
  readSample: values.read,
  readSeries: values.readSeries,
})

const editing = useEditorVisibility(
  editor,
  getManifest,
  dashboardId,
  ops.reload,
)

/** 工具条上的手动重新加载；换屏那一路由 `useEditorVisibility` 直接加载、不问。 */
async function reloadFromToolbar(): Promise<void> {
  if (await ops.confirmReload()) editing.reload()
}

onUnmounted(file.dispose)
</script>

<template>
  <AppShell
    :title="hasDashboard ? file.dashboard.value?.name : '大屏编辑器'"
    subtitle="拖模块、配属性、绑点位"
    back-to="/dashboards"
    back-label="大屏列表"
    :compact-navigation-at="1440"
  >
    <template #actions>
      <EditorToolbar
        v-if="hasDashboard"
        :is-dirty="editor.isDirty.value || meta.isDirty.value"
        :can-undo="editor.canUndo.value"
        :can-redo="editor.canRedo.value"
        :saving="file.saving.value"
        :has-conflict="file.conflict.value !== null"
        :show-offline-bindings="offlineAccess.collect || offlineAccess.dataset"
        :zoom="zoom"
        :fit-scale="fitScale"
        :snap="snap"
        :is-canvas-selected="editor.selectedIds.value.length === 0"
        @undo="editor.undo"
        @redo="editor.redo"
        @reload="reloadFromToolbar"
        @save="ops.save"
        @update:zoom="zoom = $event"
        @set-snap="chrome.setSnap"
        @select-canvas="editor.select(null)"
        @tidy="arrange.tidyTopLevel"
        @help="extras.helpOpen.value = true"
        @preview="extras.previewOpen.value = true"
        @export="extras.exportJson"
        @offline-bindings="offline.setOpen(true)"
      />
    </template>

    <div class="flex h-full min-h-0 flex-col gap-3">
      <EditorNotices
        v-if="hasDashboard"
        :conflict="file.conflict.value"
        :error="file.error.value"
        :detached-count="editor.layout.value.detachedIds.length"
      />

      <DtPageState
        v-if="!hasDashboard"
        :loading="file.loading.value"
        :error="file.error.value"
        :empty="false"
        @retry="reloadFromToolbar"
      />
      <DtResizableLayout
        v-else
        class="min-h-0 flex-1"
        :panes="[
          { id: 'library', label: '模块与图层', size: 1, minSize: 220 },
          { id: 'canvas', label: '画布', size: 6, minSize: 320 },
          { id: 'inspector', label: '配置', size: 1.2, minSize: 280 },
        ]"
        :stack-at="1000"
        storage-key="dt.dashboard-editor.layout"
      >
        <template #library>
          <LeftRail
            class="dt-editor__pane"
            :manifests="manifests"
            :frames="editing.frames.value"
            :nodes="editing.nodes.value"
            :selected-ids="editor.selectedIds.value"
            :get-manifest="getManifest"
            :design="design"
            @add="ops.addModule"
            @select="surface.onSelect"
            @toggle-editor-visible="editing.toggle"
            @toggle-lock="surface.onToggleLock"
            @remove="ops.removeNode"
            @rename="surface.onRename"
            @move="surface.onMove"
            @center="centerOn"
          />
        </template>
        <template #canvas>
          <EditorCanvas
            ref="canvasRef"
            class="dt-editor__canvas-pane"
            :design="design"
            :frames="editing.frames.value"
            :nodes="editing.nodes.value"
            :selected-ids="editor.selectedIds.value"
            :get-manifest="getManifest"
            :card-chrome="inspector.cardChrome.value"
            :snap="snap"
            :grid="grid"
            :zoom="zoom"
            :highlighted-node-id="menuHighlightId"
            @select="surface.onSelect"
            @marquee="surface.onMarquee"
            @change="actions.changeGeometry"
            @change-batch="surface.onChangeBatch"
            @drop-node="surface.onDropNode"
            @add-at="surface.onAddAt"
            @update:zoom="zoom = $event"
            @canvas-menu="extras.contextMenu.open"
            @toggle-lock="surface.onToggleLock"
          />
        </template>
        <template #inspector>
          <RightRail
            class="dt-editor__pane"
            :selected-ids="editor.selectedIds.value"
            :selected="editor.selected.value"
            :nodes="editor.nodes.value"
            :get-manifest="getManifest"
            :rules="chrome.rules.value"
            :draft="meta.draft.value"
            :snap="snap"
            :grid="grid"
            :align-ready="arrange.alignReady()"
            :distribute-ready="arrange.distributeReady()"
            @align="arrange.alignSelected"
            @distribute="arrange.distributeSelected"
            @remove-all="ops.removeSelected"
            @config="actions.changeConfig"
            @geometry="ops.changeSelectedGeometry"
            @visible="ops.toggleSelectedVisible"
            @select-type="editor.setSelection"
            @size-batch="arrange.matchSelectedSize"
            @rename="inspector.rename"
            @order="inspector.order"
            @preset="inspector.applyPreset"
            @interactions="chrome.setInteractions"
            @write="actions.writeBinding"
            @drop="actions.dropSlot"
            @bind="actions.bindSlot"
            @pick="pickingFieldKey = $event"
            @add-row="actions.addBindingRow"
            @remove-row="actions.removeBindingRow"
            @set-field="chrome.setField"
            @set-snap="chrome.setSnap"
            @set-grid="chrome.setGrid"
            @set-card="chrome.setCard"
            @set-theme="meta.setTheme"
            @set-theme-json="meta.setThemeJson"
            @select="editor.select"
          />
        </template>
      </DtResizableLayout>
    </div>

    <PointBindingChoiceDialog
      v-model:open="extras.exportOpen.value"
      operation="export"
      :dashboard-name="file.dashboard.value?.name ?? ''"
      @submit="extras.confirmExport"
    />

    <OfflineBindingDialog
      :open="offline.open.value"
      :working="offline.working.value"
      :blocked="offline.blocked.value"
      :error="offline.error.value"
      :review="offline.review.value"
      :can-apply="offline.canApply.value"
      @update:open="offline.setOpen"
      @export="offline.exportTemplate"
      @preview="offline.preview"
      @apply="offline.apply"
    />

    <EditorOverlays
      :picking-field-key="pickingFieldKey"
      :help-open="extras.helpOpen.value"
      :preview-open="extras.previewOpen.value"
      :nodes="editor.nodes.value"
      :design="design"
      :get-manifest="getManifest"
      :chrome-json="meta.draft.value?.chromeJson ?? {}"
      :dashboard-id="dashboardId"
      :ai="extras.ai"
      :context-menu="extras.contextMenu.state.value"
      @close-picker="ops.closePicker"
      @pick="ops.pickPoint"
      @update:help-open="extras.helpOpen.value = $event"
      @close-preview="extras.previewOpen.value = false"
      @menu-pick="extras.contextMenu.run"
      @menu-pick-overlap="extras.contextMenu.pickOverlap"
      @menu-hover-node="menuHighlightId = $event"
      @close-menu="extras.contextMenu.close"
    />
  </AppShell>
</template>

<style scoped lang="scss">
.dt-editor__pane {
  min-height: 0;
  padding: 8px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-panel);
  overflow: hidden;
}

// 画布自管工作区留白、底色与缩放滚动，不能被通用 pane 的 padding / overflow 覆盖
.dt-editor__canvas-pane {
  min-height: 0;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
}
</style>
