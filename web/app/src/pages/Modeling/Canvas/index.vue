<script setup lang="ts">
/** @fileoverview 建模流水线的编辑、运行与回看工作面。 */
import { PERMISSION_CODES } from '@dt/contracts'
import {
  DtModal,
  DtNotice,
  DtPageState,
  DtResizableLayout,
  useToast,
} from '@dt/ui'
import {
  computed,
  nextTick,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  onMounted,
  ref,
  watch,
} from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { AppShell, PageWarning } from '@/components/layout'
import { nowStamp } from '@/utils/datetime'
import { useAuthStore } from '@/stores/auth'
import PublishTemplateButton from '../components/PublishTemplateButton.vue'
import CanvasHeaderToolbar from './components/CanvasHeaderToolbar.vue'

import CanvasMenu from './components/CanvasMenu.vue'
import CanvasWorkspaceBar from './components/CanvasWorkspaceBar.vue'
import ConfigEditorDialog from './components/ConfigEditorDialog.vue'
import EditorCanvas from './components/EditorCanvas.vue'
import ObserverPicker from './components/ObserverPicker.vue'
import { useCanvasObservers } from './scripts/useCanvasObservers'
import { openCanvasRoute, restoreLatestRun } from './scripts/canvasPageReads'
import GraphIssues from './components/GraphIssues.vue'
import OperatorPalette from './components/OperatorPalette.vue'
import ResultDialog from './components/ResultDialog.vue'
import RunHistory from './components/RunHistory.vue'
import RunNotices from './components/RunNotices.vue'
import RenameNodeDialog from './components/RenameNodeDialog.vue'
import ShortcutsHelp from './components/ShortcutsHelp.vue'
import { useCanvasCommands } from './scripts/useCanvasCommands'
import { confirmReplay } from './scripts/confirmReplay'
import { progressOf } from './scripts/runProgress'
import type { CanvasHandle } from './scripts/useCanvasActions'
import { useCanvasActions } from './scripts/useCanvasActions'
import { useConfigPanel } from './scripts/useConfigPanel'
import { edgeOf } from './scripts/useCanvasWiring'
import { useCanvasMenu } from './scripts/useCanvasMenu'
import { useCanvasPage } from './scripts/useCanvasPage'
import {
  INITIAL_FIT_MAX_ZOOM,
  READABLE_FIT_ZOOM,
} from './scripts/useCanvasViewport'
import { useCanvasSaving } from './scripts/useCanvasSaving'
import { useCanvasLeaveGuard } from './scripts/useCanvasLeaveGuard'
import { useResultPanel } from './scripts/useResultPanel'
const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const page = useCanvasPage(() =>
  auth.can([PERMISSION_CODES.modelingManage], 'all'),
)
const toast = useToast()
const tick = ref(nowStamp())
const clock = ref<ReturnType<typeof setInterval> | null>(null)
const canvasRef = ref<CanvasHandle | null>(null)
watch(
  canvasRef,
  (canvas) => {
    if (canvas === null) return
    void nextTick(() => {
      if (canvasRef.value === canvas) {
        canvas.fit(undefined, {
          minZoom: READABLE_FIT_ZOOM,
          maxZoom: INITIAL_FIT_MAX_ZOOM,
        })
      }
    })
  },
  { flush: 'post' },
)
const isHistoryOpen = ref(false)
const isKeysOpen = ref(false)
const isSnapping = ref(true)

const pipelineId = computed(() => String(route.params['pipelineId'] ?? ''))
/** 打开当前路由对应的流水线与可选运行回看。 */
const openPipeline = () =>
  openCanvasRoute(page, pipelineId, route.query['run_id'])
const isKeepingFrames = ref(false)
const isReadonly = computed(
  () =>
    page.isReplaying.value ||
    page.isOpening.value ||
    !auth.can([PERMISSION_CODES.modelingManage], 'all'),
)

const observers = useCanvasObservers(
  page,
  () => canvasRef.value,
  () => isReadonly.value,
)
const observerState = computed(() => ({
  runLabel: page.runner.run.value?.id ?? '',
  isStale: observers.isStale.value,
  staleNodeIds: observers.staleNodeIds.value,
  pollError: page.runner.staleReason.value,
  errors: page.runner.previewErrors.value,
  check: observers.currentCheck.value,
}))
const config = useConfigPanel({
  graph: page.graph.graph,
  operators: page.operatorMap,
  knownColumns: page.doc.knownColumns,
  previews: page.runner.previews,
  setConfig: page.graph.setConfig,
  canViewLedger: () => auth.can([PERMISSION_CODES.datasetView]),
})
const saving = useCanvasSaving(
  page,
  () => pipelineId.value,
  () => isKeepingFrames.value,
  () => config.blockReason.value,
)
useCanvasLeaveGuard(() => page.graph.isDirty.value || config.hasDraft.value)

const actions = useCanvasActions({
  graph: page.graph,
  selection: page.selection,
  canvas: () => canvasRef.value,
  toast,
})

const {
  firstSelected,
  renameNodeId,
  renameAlias,
  openRename,
  applyRename,
  dropOperator,
} = useCanvasCommands({
  page,
  config,
  actions,
  saving,
  canEdit: () => !isReadonly.value,
})
const menu = useCanvasMenu({
  actions,
  selection: page.selection,
  graph: page.graph.graph,
  isReadonly: () => isReadonly.value,
  hasResult: (id) => page.runtime.value.get(id)?.hasResult === true,
  onRename: (id) => openRename(id),
  onOpenConfig: (id) => config.open(id),
  onOpenResult: (id) => void result.open(id),
})

const result = useResultPanel({
  graph: page.graph.graph,
  operators: page.operatorMap,
  nodeRunOf: (id) => page.runner.previews.value.get(id),
  previewErrorOf: (id) => page.runner.previewErrors.value.get(id),
  loadPreview: page.runner.loadPreview,
  runGraph: () => page.runner.run.value?.graph ?? null,
})

/**
 * 选中并聚焦指定问题节点，同时打开其参数配置面板。
 * @param nodeId 目标节点标识
 */
function focusIssue(nodeId: string): void {
  page.selection.select({ kind: 'node', id: nodeId })
  canvasRef.value?.focusNode?.(nodeId)
  config.open(nodeId)
}

const progress = computed(() => progressOf(page.runner.run.value, tick.value))

/**
 * 在画布中心添加指定算子。
 * @param code 算子编码
 */
function addOperatorAtCenter(code: string): void {
  dropOperator(code, canvasRef.value?.center() ?? { left: 120, top: 120 })
}
/** 模板发布后刷新运行历史与当前运行状态。 */
function onPublished(): void {
  void page.loadRuns(pipelineId.value)
  void page.runner.refresh()
}
/** 打开运行历史面板并加载记录。 */
function openHistory(): void {
  isHistoryOpen.value = true
  void page.loadRuns(pipelineId.value)
}
/**
 * 切换到指定历史运行进行回看。
 * @param runId 运行记录标识
 */
async function pickRun(runId: string): Promise<void> {
  if (
    !(await confirmReplay(
      page.graph.isDirty.value || config.hasDraft.value,
      page.isReplaying.value,
    ))
  )
    return
  config.discard()
  isHistoryOpen.value = false
  await router.replace({ query: { ...route.query, run_id: runId } })
  await page.replay(runId)
}
/** 退出运行回看并恢复编辑视图与最近运行状态。 */
async function leaveReplay(): Promise<void> {
  const query = { ...route.query }
  delete query['run_id']
  await router.replace({ query })
  page.backToEditing(page.doc.pipeline.value?.graph ?? null)
  await restoreLatestRun(page, pipelineId.value)
}
/** 启动运行时长刷新计时器。 */
function startClock(): void {
  if (clock.value !== null) return
  clock.value = setInterval(() => (tick.value = nowStamp()), 1000)
}
/** 停止运行时长刷新计时器。 */
function stopClock(): void {
  if (clock.value !== null) clearInterval(clock.value)
  clock.value = null
}
onBeforeUnmount(() => {
  stopClock()
})
onMounted(() => {
  startClock()
  void config.loadTables()
})
onActivated(() => {
  tick.value = nowStamp()
  startClock()
})
onDeactivated(() => {
  stopClock()
})

watch(
  pipelineId,
  async (_, previous) => {
    if (previous !== undefined) {
      saving.cancel()
      config.discard()
      result.close()
      isHistoryOpen.value = false
      renameNodeId.value = null
      menu.close()
    }
    await openPipeline()
  },
  { immediate: true },
)
</script>

<template>
  <AppShell
    :title="page.doc.pipeline.value?.name ?? '画布'"
    :subtitle="page.doc.pipeline.value?.code ?? ''"
    back-to="/modeling/pipelines"
    :compact-navigation-at="1440"
  >
    <template #actions>
      <CanvasHeaderToolbar
        v-model:is-keeping-frames="isKeepingFrames"
        :pipeline="page.doc.pipeline.value"
        :run="page.runner.run.value"
        :is-replaying="page.isReplaying.value"
        :is-readonly="isReadonly"
        :is-dirty="page.graph.isDirty.value"
        :is-saving="page.doc.isSaving.value"
        :is-running="
          ['pending', 'running', 'cancelling'].includes(
            page.runner.run.value?.status ?? '',
          )
        "
        :is-starting="
          page.runner.isStarting.value ||
          saving.isPreparingRun.value ||
          page.doc.isSaving.value
        "
        :is-cancelling="page.runner.isCancelling.value"
        :is-run-blocked="isReadonly || config.blockReason.value !== ''"
        :is-save-blocked="
          config.blockReason.value !== '' || saving.isPreparingRun.value
        "
        @published="onPublished"
        @leave-replay="void leaveReplay()"
        @save="void saving.save()"
        @run="void saving.run()"
        @train-and-deploy="void saving.run(true)"
        @cancel="void page.runner.cancel()"
      />
    </template>

    <CanvasWorkspaceBar
      v-if="!page.isOpening.value && !page.doc.error.value"
      :copilot="{
        page,
        pipelineId,
        isReadonly,
        hasDraft: config.hasDraft.value,
        saving,
        openNodeResult: result.open,
      }"
      :state="{
        isReadonly,
        isReplaying: page.isReplaying.value,
        isDirty: page.graph.isDirty.value || config.hasDraft.value,
        canUndo: page.graph.canUndo.value,
        canRedo: page.graph.canRedo.value,
        canConfigure: page.selection.selectedNodeIds.value.length === 1,
        nodeCount: page.graph.graph.value.nodes.length,
        progress,
      }"
      @auto-layout="actions.autoLayout"
      @undo="page.graph.undo()"
      @redo="page.graph.redo()"
      @configure="
        firstSelected() !== null && config.open(firstSelected() ?? '')
      "
      @history="openHistory"
      @shortcuts="isKeysOpen = true"
    >
      <PublishTemplateButton
        :pipeline="page.doc.pipeline.value"
        :disabled="
          isReadonly || page.graph.isDirty.value || config.hasDraft.value
        "
      />
    </CanvasWorkspaceBar>
    <DtPageState
      v-if="page.isOpening.value || page.doc.error.value"
      :loading="page.isOpening.value"
      :error="page.doc.error.value"
      :empty="false"
      @retry="openPipeline"
    />
    <DtResizableLayout
      v-else
      class="dt-ml-page h-full min-h-0 flex-1"
      storage-key="dt.modeling-canvas.layout"
      :stack-at="640"
      :panes="[
        {
          id: 'operators',
          label: '算子库',
          size: 18,
          minSize: 180,
          maxSize: 320,
        },
        { id: 'canvas', label: '建模画布', size: 82, minSize: 320 },
      ]"
    >
      <template #operators>
        <OperatorPalette
          style="width: 100%; min-height: 0; flex: 1"
          :operators="page.operators.value"
          :is-readonly="isReadonly"
          @pick-observer="observers.fromPalette"
          @add-operator="addOperatorAtCenter"
        />
      </template>
      <template #canvas>
        <div class="dt-ml-page__main">
          <RunNotices
            :run="page.runner.run.value"
            :stale-reason="page.runner.staleReason.value"
          />
          <PageWarning
            v-if="config.blockReason.value"
            title="参数尚未应用"
            :message="`${config.blockReason.value}。请先改正或应用参数，再保存或运行。`"
          />
          <p class="m-0 text-caption text-text-secondary">
            双击算子配置参数，点击训练后可查看输出。
          </p>
          <GraphIssues
            v-if="page.issueViews.value.length > 0"
            :issues="page.issueViews.value"
            @pick="focusIssue"
          />
          <DtNotice
            v-else-if="page.graph.graph.value.nodes.length === 0 && !isReadonly"
            intent="info"
            icon="circle-question"
            >拖动或双击左侧算子添加节点，连线拖到下游卡片任意位置即可连接。</DtNotice
          >
          <EditorCanvas
            ref="canvasRef"
            class="dt-ml-page__canvas"
            :graph="page.graph.graph.value"
            :operators="page.operatorMap.value"
            :runtime="page.runtime.value"
            :observer-state="observerState"
            :selection="{
              nodes: page.selection.selectedNodeIds.value,
              edges: page.selection.selectedEdgeIds.value,
            }"
            :is-readonly="isReadonly"
            :is-snapping="isSnapping"
            @observe="observers.open"
            @observer-visibility="observers.visibility"
            @remove-observation="(id) => page.graph.removeNodes([id])"
            @retry-observation="(id) => void page.runner.loadPreview(id)"
            @pick-node="
              (id, additive) =>
                additive
                  ? page.selection.toggle({ kind: 'node', id })
                  : page.selection.select({ kind: 'node', id })
            "
            @pick-edge="(id) => page.selection.select({ kind: 'edge', id })"
            @pick-nothing="page.selection.clear"
            @box-select="page.selection.selectNodes"
            @move-nodes="page.graph.moveNodes"
            @connect="(out, into) => page.graph.addEdge(edgeOf(out, into))"
            @replace-edge="
              (oldId, out, into) =>
                page.graph.replaceEdge(oldId, edgeOf(out, into))
            "
            @remove-edge="actions.removeEdge"
            @reject="(reason) => toast.warning(reason)"
            @open-config="config.open"
            @open-result="(id) => void result.open(id)"
            @drop-operator="dropOperator"
            @drop-observer="observers.fromPalette"
            @open-menu="menu.open"
            @auto-layout="actions.autoLayout"
            @toggle-snap="isSnapping = !isSnapping"
          />
        </div>
      </template>
    </DtResizableLayout>

    <ObserverPicker
      v-if="
        observers.target.value &&
        (observers.palette.value || observers.spec.value) &&
        !isReadonly
      "
      :key="
        observers.target.value.kind ??
        observers.target.value.node + ':' + observers.target.value.port
      "
      :node-id="observers.target.value.node"
      :title="observers.source.value?.alias || observers.spec.value?.name || ''"
      :port="observers.target.value.port"
      :operator="observers.spec.value"
      :palette="observers.palette.value"
      :existing="observers.existing.value"
      :check="observers.currentCheck.value"
      :detail="
        observerState.isStale
          ? undefined
          : page.runner.previews.value.get(observers.target.value.node)
      "
      @select-source="observers.selectSource"
      @close="observers.target.value = null"
      @apply="observers.apply"
    />
    <CanvasMenu :menu="menu.menu.value" @pick="menu.run" @close="menu.close" />
    <ConfigEditorDialog
      :node="config.node.value"
      :operator="config.spec.value"
      :fields="config.fields.value"
      :options="config.options.value"
      :is-readonly="isReadonly"
      @change="config.setValue"
      @status="config.setStatus"
      @reload-tables="config.loadTables"
      @close="config.close"
    />
    <RenameNodeDialog
      :alias="renameNodeId === null ? null : renameAlias"
      @apply="applyRename"
      @close="renameNodeId = null"
    />
    <ResultDialog
      :detail="result.detail.value"
      :labels="result.labels.value"
      :run-id="page.runner.run.value?.id"
      :node-id="result.nodeId.value"
      :config="result.config.value"
      :operator="result.operator.value"
      :error="result.error.value"
      @close="result.close"
      @retry="void result.open(result.nodeId.value ?? '')"
    />
    <DtModal v-model="isKeysOpen" title="快捷键与手势" width="34rem">
      <ShortcutsHelp />
    </DtModal>
    <DtModal v-model="isHistoryOpen" title="训练历史" width="26rem">
      <RunHistory
        :runs="page.runs.value"
        :current-id="page.runner.run.value?.id ?? null"
        @pick="(id) => void pickRun(id)"
      />
    </DtModal>
  </AppShell>
</template>

<style scoped lang="scss">
.dt-ml-page {
  &__main {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 0.5rem;
    min-width: 0;
    min-height: 0;
  }
  &__canvas {
    flex: 1;
    min-height: 0;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-md);
  }
}
</style>
