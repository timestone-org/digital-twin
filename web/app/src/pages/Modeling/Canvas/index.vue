<script setup lang="ts">
/** @fileoverview 建模流水线的编辑、运行与回看工作面，见 docs/MODELING_DESIGN.md §9。 */
import { PERMISSION_CODES } from '@dt/contracts'
import {
  DtButton,
  DtIconButton,
  DtModal,
  DtNotice,
  DtPageState,
  DtResizableLayout,
  useToast,
} from '@dt/ui'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import PermGuard from '@/components/PermGuard.vue'
import { AppShell } from '@/components/layout'
import { nowStamp } from '@/utils/datetime'
import { useAuthStore } from '@/stores/auth'
import PublishTemplateButton from '../components/PublishTemplateButton.vue'
import WorkflowActions from './components/WorkflowActions.vue'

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
import RunControls from './components/RunControls.vue'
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

// ⚠ 手工与 EditorCanvas 的 `defineExpose` 对齐：`InstanceType<typeof 组件>` 取不到
// `defineExpose` 的类型（会塌成 any），写错了 typecheck 与 lint 都不拦
const canvasRef = ref<CanvasHandle | null>(null)
watch(
  canvasRef,
  (canvas) => {
    if (canvas === null) return
    void nextTick(() => {
      if (canvasRef.value === canvas) canvas.fit()
    })
  },
  { flush: 'post' },
)
const isHistoryOpen = ref(false)
const isKeysOpen = ref(false)
const isSnapping = ref(true)

const pipelineId = computed(() => String(route.params['pipelineId'] ?? ''))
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
  pollError: page.runner.staleReason.value,
  errors: page.runner.previewErrors.value,
  check: observers.currentCheck.value,
}))
const config = useConfigPanel({
  graph: page.graph.graph,
  operators: page.operatorMap,
  knownColumns: page.doc.knownColumns,
  setConfig: page.graph.setConfig,
  canViewLedger: () => auth.can([PERMISSION_CODES.datasetView]),
})
const saving = useCanvasSaving(
  page,
  () => pipelineId.value,
  () => isKeepingFrames.value,
  () => config.blockReason.value,
)
const filterRoomId = computed(() => {
  const node = config.node.value
  if (node?.operator !== 'hvac_startup_filter') return undefined
  const graph = page.graph.graph.value
  const parent = graph.edges.find((edge) => edge.to_node === node.id)?.from_node
  const room = graph.nodes.find((item) => item.id === parent)?.config['room_id']
  return typeof room === 'string' ? room : undefined
})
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
  addOperator,
  dropOperator,
} = useCanvasCommands({
  page,
  config,
  actions,
  saving,
  canvas: () => canvasRef.value,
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

/** 点问题条里的卡片名：选中它并把参数面板开在那一项上。 */
function focusIssue(nodeId: string): void {
  page.selection.select({ kind: 'node', id: nodeId })
  config.open(nodeId)
}

const progress = computed(() => progressOf(page.runner.run.value, tick.value))

/** 手动发布成了：历史列表与正看着的这次运行都现取，发布失败的提示才会撤下。 */
function onPublished(): void {
  void page.loadRuns(pipelineId.value)
  void page.runner.refresh()
}

/** 打开训练历史：列表在发起运行那一刻拉过，之后跑完的状态要现取。 */
function openHistory(): void {
  isHistoryOpen.value = true
  void page.loadRuns(pipelineId.value)
}

/** 回看运行并把运行 id 写入地址栏，供刷新与分享恢复。 */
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

async function leaveReplay(): Promise<void> {
  const query = { ...route.query }
  delete query['run_id']
  await router.replace({ query })
  page.backToEditing(page.doc.pipeline.value?.graph ?? null)
  await restoreLatestRun(page, pipelineId.value)
}

onBeforeUnmount(() => {
  if (clock.value !== null) clearInterval(clock.value)
})

onMounted(() => {
  clock.value = setInterval(() => (tick.value = nowStamp()), 1000)
  void config.loadTables()
})

watch(
  pipelineId,
  async (_, previous) => {
    if (previous !== undefined) {
      saving.cancel()
      config.discard()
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
  >
    <template #actions>
      <WorkflowActions
        :pipeline="page.doc.pipeline.value"
        :run="page.runner.run.value"
        :is-readonly="isReadonly"
        @published="onPublished"
      />
      <DtButton
        v-if="page.isReplaying.value"
        variant="ghost"
        intent="neutral"
        size="sm"
        icon="undo"
        @click="void leaveReplay()"
      >
        回到编辑
      </DtButton>
      <PermGuard :codes="[PERMISSION_CODES.modelingManage]">
        <DtIconButton
          variant="outline"
          size="sm"
          :disabled="
            isReadonly ||
            !page.graph.isDirty.value ||
            config.blockReason.value !== '' ||
            saving.isPreparingRun.value
          "
          :loading="page.doc.isSaving.value"
          intent="primary"
          icon="save"
          label="保存"
          tooltip="保存工作流"
          @click="void saving.save()"
        />
      </PermGuard>
      <PermGuard :codes="[PERMISSION_CODES.modelingRun]" explain>
        <RunControls
          v-model:is-keeping-frames="isKeepingFrames"
          :is-running="
            ['pending', 'running', 'cancelling'].includes(
              page.runner.run.value?.status ?? '',
            )
          "
          :is-readonly="isReadonly || config.blockReason.value !== ''"
          :is-starting="
            page.runner.isStarting.value ||
            saving.isPreparingRun.value ||
            page.doc.isSaving.value
          "
          @run="void saving.run()"
          @train-and-deploy="void saving.run(true)"
          @cancel="void page.runner.cancel()"
        />
      </PermGuard>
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
        { id: 'operators', label: '算子库', size: 18, minSize: 180 },
        { id: 'canvas', label: '建模画布', size: 82, minSize: 320 },
      ]"
    >
      <template #operators>
        <OperatorPalette
          style="width: 100%; min-height: 0; flex: 1"
          :operators="page.operators.value"
          :is-readonly="isReadonly"
          @pick="addOperator"
          @pick-observer="observers.fromPalette"
        />
      </template>
      <template #canvas>
        <div class="dt-ml-page__main">
          <RunNotices
            :run="page.runner.run.value"
            :stale-reason="page.runner.staleReason.value"
          />
          <DtNotice v-if="config.blockReason.value" intent="warning">
            {{ config.blockReason.value }}；请先改正或应用参数，再保存或运行。
          </DtNotice>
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
          >
            把左边的算子拖到画布上开始；连线是从卡片右侧的圆点拉到下游那张卡片上，
            松手落在卡片任意位置都算。选中多个之后右键可以对齐。
          </DtNotice>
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
      :upstream-room-id="filterRoomId"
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
