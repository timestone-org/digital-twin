<script setup lang="ts">
/**
 * @fileoverview 2D 孪生子编辑器：大纲、画布、诊断与检查器；交互由 scripts/ 编排。
 */
import { TWIN_2D_CONFIG_KEY, twin2dRowLabels } from '@dt/twin2d'
import type { Twin2dConfig } from '@dt/twin2d'
import {
  DtButton,
  DtNotice,
  DtPageState,
  DtResizableLayout,
  useConfirm,
  useToast,
} from '@dt/ui'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute } from 'vue-router'

import { installDashboardModules } from '@/bootstrap/dashboard'
import AiDock from '@/components/ai/AiDock.vue'
import PointPickerDialog from '@/components/binding/PointPickerDialog.vue'
import { AppShell } from '@/components/layout'
import { useUnsavedGuard } from '@/composables/useUnsavedGuard'
import { useSubEditorRouteGuard } from '@/features/dashboard/useSubEditorRouteGuard'

import EditorStage from './components/EditorStage.vue'
import StyleLibraryDrawer from './components/StyleLibraryDrawer.vue'
import Twin2dDiagnostics from './components/Twin2dDiagnostics.vue'
import Twin2dEdgeStyleStudio from './components/Twin2dEdgeStyleStudio.vue'
import Twin2dOutlinePane from './components/Twin2dOutlinePane.vue'
import Twin2dRightPane from './components/Twin2dRightPane.vue'
import Twin2dRuntimePreview from './components/Twin2dRuntimePreview.vue'
import Twin2dStyleStudio from './components/Twin2dStyleStudio.vue'
import Twin2dToolbar from './components/Twin2dToolbar.vue'
import { createTwin2dCommands } from './scripts/editorCommands'
import { TWIN_2D_EDITOR_PANES, twin2dStagePanes } from './scripts/editorPanes'
import { createTwin2dSelection } from './scripts/editorSelection'
import type { Twin2dStyleKind } from './scripts/editorSelection'
import { addNodeAtCenter } from './scripts/paletteDrag'
import { useTwin2dShortcuts } from './scripts/shortcuts'
import { twin2dEntityExists } from './scripts/styleOps'
import {
  twin2dLoadDrops,
  twin2dScan,
  twin2dSetupIssues,
} from './scripts/twin2dIssues'
import type { Twin2dEntityKind } from './scripts/types'
import { TWIN_2D_AI_STARTERS, useTwin2dAi } from './scripts/useTwin2dAi'
import { useTwin2dBindings } from './scripts/useTwin2dBindings'
import { useTwin2dEditorPage } from './scripts/useTwin2dEditorPage'
import { useTwin2dSizing } from './scripts/useTwin2dSizing'

// 初始化模块注册表
installDashboardModules()

const route = useRoute()
const toast = useToast()
const confirm = useConfirm()

const dashboardId = computed(() => String(route.params.dashboardId ?? ''))
const nodeId = computed(() => String(route.params.nodeId ?? ''))

const page = useTwin2dEditorPage(
  () => dashboardId.value,
  () => nodeId.value,
)

/** 画布这一条选中轴；大纲与检查器随后接同一份。 */
const selection = createTwin2dSelection()

const showIssues = ref(false)
/** 画布层按这个信号取一次景；「适应」每按一次加一。 */
const fitRequest = ref(0)
const stageRef = ref<{ cancelGesture: () => boolean } | null>(null)
/** 样式库抽屉打开状态。 */
const libraryOpen = ref(false)
/** 节点样式工作台当前编辑的样式 id；为空时关闭。 */
const styleEditId = ref('')
/** 连线样式工作台当前编辑的样式 id；为空时关闭。 */
const edgeStyleEditId = ref('')
/** 图元树选中项；右栏字段与画布高亮共用，空串表示未选。 */
const selectedPrim = ref('')

const config = computed(() => page.doc.value?.config.value ?? null)

/** 绑定这一路：绑定表、绑定页四个动作、挑点弹窗的开关，与那一份实时读数。 */
const binding = useTwin2dBindings(
  () => page.doc.value,
  () => dashboardId.value,
  () => nodeId.value,
)

/** 挑点弹窗的副标题：正在绑的那一行叫什么。 */
const pickerLabel = computed(() => {
  const key = binding.pickingFieldKey.value
  if (key === null || config.value === null) return undefined
  return twin2dRowLabels(config.value)[key]?.title
})

const ai = useTwin2dAi(page, binding, selection)

const issues = computed(() =>
  config.value === null ? [] : twin2dScan(config.value).issues,
)

const loadDrops = computed(() =>
  twin2dLoadDrops(page.node.value?.configJson[TWIN_2D_CONFIG_KEY]),
)

const setupIssues = twin2dSetupIssues()

const canvasSummary = computed(() => {
  const canvas = config.value?.canvas
  if (canvas === undefined) return ''
  const size = `画布 ${canvas.width} × ${canvas.height} · 栅格 ${canvas.grid}`
  const state = parity.value
  return state === null ? size : `${size} · ${state.summary}`
})

/** 画布尺寸那一簇：1:1 判据、裁到内容，与把它们改过去的两个动作。 */
const sizing = useTwin2dSizing(
  () => config.value,
  () => page.node.value,
  commit,
)
const parity = computed(() => sizing.parity.value)

const targetSummary = computed(() => {
  const size = page.targetSize.value
  return size === undefined ? '' : `大屏上占位 ${size.width} × ${size.height}`
})

/**
 * 提交单次配置修改并记入撤销栈。
 * @param next 整份新配置
 */
function commit(next: Twin2dConfig): void {
  page.doc.value?.commit(next)
}

/**
 * 提交可合并的连续配置修改。
 * @param next 整份新配置
 * @param key 连续输入的合并标识
 */
function commitMerged(next: Twin2dConfig, key: string): void {
  page.doc.value?.commitMerged(next, key)
}

/** 结束当前连续输入合并段。 */
function endMerge(): void {
  page.doc.value?.endMerge()
}

/** 判断当前是否有覆盖层或样式工作台处于打开状态。 */
const isOverlayOpen = (): boolean =>
  libraryOpen.value || styleEditId.value !== '' || edgeStyleEditId.value !== ''

const commands = createTwin2dCommands({
  config: () => config.value,
  selection,
  commit,
  commitMerged,
  endMerge,
  undo: () => page.doc.value?.undo(),
  redo: () => page.doc.value?.redo(),
  save: () => void save(),
  cancelGesture: () => stageRef.value?.cancelGesture() ?? false,
  isOverlayOpen,
  selectedPrim: () => selectedPrim.value,
  pickPrim: (primId) => {
    selectedPrim.value = primId
  },
  notify: (text) => toast.warning(text),
})

useTwin2dShortcuts({
  handlers: commands.handlers,
  grid: () => config.value?.canvas.grid ?? 0,
  suspended: isOverlayOpen,
})

/**
 * 从调色板加一个节点，落在画布正中并吸网格。
 * @param styleId 点的那份样式
 */
function addFromPalette(styleId: string): void {
  const current = config.value
  if (current === null) return
  const added = addNodeAtCenter(current, styleId)
  if (added.id === null) return
  commit(added.config)
  selection.select('nodes', added.id)
}

/**
 * 样式库里点了一份样式：右栏切过去，抽屉让开。
 * @param kind 哪条样式轴
 * @param id 样式 id
 */
function focusStyle(kind: Twin2dStyleKind, id: string): void {
  selection.focusStyle(kind, id)
  libraryOpen.value = false
}

/**
 * 进入页内全宽节点样式工作台，并把样式焦点同步过去。
 * @param id 节点样式 id
 */
function openStyleStudio(id: string): void {
  if (id === '') {
    closeStyleStudio()
    return
  }
  edgeStyleEditId.value = ''
  styleEditId.value = id
  selection.focusStyle('styles', id)
  libraryOpen.value = false
}

/** 退出节点样式工作台，返回 2D 主画布与原节点选中态。 */
function closeStyleStudio(): void {
  styleEditId.value = ''
  if (selection.styleFocus.value?.kind === 'styles') {
    selection.clearStyleFocus()
  }
}

/**
 * 打开页内连线样式可视化工作台。
 * @param id 连线样式 id
 */
function openEdgeStyleStudio(id: string): void {
  if (id === '') {
    closeEdgeStyleStudio()
    return
  }
  styleEditId.value = ''
  edgeStyleEditId.value = id
  selection.focusStyle('edgeStyles', id)
  libraryOpen.value = false
}

/** 退出连线样式工作台，返回 2D 主画布。 */
function closeEdgeStyleStudio(): void {
  edgeStyleEditId.value = ''
  if (selection.styleFocus.value?.kind === 'edgeStyles') {
    selection.clearStyleFocus()
  }
}

/**
 * 聚焦到诊断条目对应的实体或样式。
 * @param target 诊断目标实体
 */
function focusIssue(target: { kind: Twin2dEntityKind; id: string }): void {
  if (target.kind === 'styles' || target.kind === 'edgeStyles') {
    selection.focusStyle(target.kind, target.id)
    return
  }
  selection.select(target.kind, target.id)
}

watch(config, (next) => {
  if (next === null) return
  selection.prune((kind, id) => twin2dEntityExists(next, kind, id))
  if (selection.styleFocus.value === null) {
    if (
      styleEditId.value !== '' &&
      twin2dEntityExists(next, 'styles', styleEditId.value)
    ) {
      selection.focusStyle('styles', styleEditId.value)
    } else if (
      edgeStyleEditId.value !== '' &&
      twin2dEntityExists(next, 'edgeStyles', edgeStyleEditId.value)
    ) {
      selection.focusStyle('edgeStyles', edgeStyleEditId.value)
    }
  }
})

watch(
  () => selection.styleFocus.value?.id ?? '',
  () => {
    selectedPrim.value = ''
  },
)

/** 返回大屏编辑器的站内路径。 */
const backTo = computed(() => `/dashboards/${dashboardId.value}/edit`)

/** 保存当前 2D 孪生草稿并提示结果。 */
async function save(): Promise<void> {
  if (page.saving.value) return
  const ok = await page.save()
  if (ok) toast.success('2D 孪生已保存')
  else
    toast.error(
      page.conflict.value ?? page.saveError.value ?? '保存失败，请重试',
    )
}

/** 加载失败后的重试入口：重新拉取服务端配置。 */
function reload(): void {
  void page.reload()
}

/** 版本冲突后经用户确认重新加载服务端配置，放弃本地未保存的改动。 */
async function confirmReload(): Promise<void> {
  const ok = await confirm.ask({
    title: '大屏版本已更新',
    message: `${page.conflict.value ?? ''}重新加载将覆盖当前未保存的修改。`,
    confirmText: '重新加载',
    danger: true,
  })
  if (ok) await page.reload()
}

useSubEditorRouteGuard(() => page.doc.value?.isDirty.value === true, {
  title: '放弃未保存的改动',
  message: '当前二维孪生图存在未保存的修改，离开后将丢失。',
  confirmText: '离开',
  danger: true,
})

useUnsavedGuard(() => page.doc.value?.isDirty.value === true)

onBeforeUnmount(page.dispose)
</script>

<template>
  <AppShell
    title="2D 孪生编辑器"
    :compact-navigation-at="1440"
    :subtitle="page.dashboard.value?.name ?? ''"
    :back-to="backTo"
    :back-label="page.dashboard.value?.name ?? '返回大屏编辑器'"
  >
    <template #actions>
      <Twin2dToolbar
        :is-dirty="page.doc.value?.isDirty.value ?? false"
        :is-saving="page.saving.value"
        :can-undo="page.doc.value?.canUndo.value ?? false"
        :can-redo="page.doc.value?.canRedo.value ?? false"
        :issue-count="issues.length + loadDrops.length + setupIssues.length"
        :parity-text="parity?.summary ?? ''"
        :parity-exact="parity?.exact ?? false"
        :crop-exact="sizing.contentFit.value?.exact ?? true"
        :align-crops="sizing.alignCrops.value"
        @save="save"
        @undo="page.doc.value?.undo()"
        @redo="page.doc.value?.redo()"
        @fit="fitRequest += 1"
        @align-cell="sizing.alignToCell"
        @crop-to-content="sizing.cropToContent"
        @toggle-issues="showIssues = !showIssues"
      />
    </template>

    <div class="flex h-full min-h-0 flex-col gap-2">
      <DtPageState
        v-if="
          page.loading.value || page.error.value !== null || config === null
        "
        :loading="page.loading.value"
        :error="page.error.value"
        :empty="false"
        @retry="reload"
      />
      <template v-else>
        <div
          v-if="page.conflict.value !== null"
          class="flex shrink-0 items-center gap-3"
          data-test="conflict"
        >
          <DtNotice intent="danger" icon="alert-triangle">
            {{ page.conflict.value }}
          </DtNotice>
          <DtButton
            size="sm"
            variant="outline"
            data-test="conflict-reload"
            @click="confirmReload"
          >
            重新加载
          </DtButton>
        </div>

        <Twin2dStyleStudio
          v-if="styleEditId !== ''"
          class="min-h-0 flex-1"
          :config="config"
          :style-id="styleEditId"
          :selected-prim="selectedPrim"
          @close="closeStyleStudio"
          @change="commit"
          @merge="commitMerged"
          @end-merge="endMerge"
          @pick-prim="selectedPrim = $event"
          @copy-prim="commands.copyPrim(styleEditId)"
          @paste-prim="commands.pastePrim(styleEditId)"
          @undo="page.doc.value?.undo()"
          @redo="page.doc.value?.redo()"
          @save="save"
        />

        <Twin2dEdgeStyleStudio
          v-else-if="edgeStyleEditId !== ''"
          class="min-h-0 flex-1"
          :config="config"
          :style-id="edgeStyleEditId"
          @close="closeEdgeStyleStudio"
          @change="commit"
          @merge="commitMerged"
          @end-merge="endMerge"
          @undo="page.doc.value?.undo()"
          @redo="page.doc.value?.redo()"
          @save="save"
        />

        <DtResizableLayout
          v-else
          class="min-h-0 flex-1"
          storage-key="dt.twin2d-editor.layout"
          :stack-at="720"
          :panes="TWIN_2D_EDITOR_PANES"
        >
          <template #outline>
            <Twin2dOutlinePane
              :config="config"
              :selection="selection"
              @change="commit"
              @add="addFromPalette"
              @edit-style="openStyleStudio"
              @open-library="libraryOpen = true"
            />
          </template>
          <template #stage>
            <DtResizableLayout
              class="min-h-0 flex-1"
              direction="vertical"
              storage-key="dt.twin2d-editor.diagnostics"
              :panes="twin2dStagePanes(showIssues)"
            >
              <template #canvas>
                <section
                  class="relative min-h-0 min-w-0 flex-1"
                  aria-label="画布"
                  data-test="canvas"
                  :data-fit-request="fitRequest"
                >
                  <EditorStage
                    ref="stageRef"
                    :config="config"
                    :selection="selection"
                    :fit-request="fitRequest"
                    @change="commit"
                  />
                  <Twin2dRuntimePreview
                    :dashboard="page.dashboard.value"
                    :node="page.node.value"
                    :config="config"
                    :bindings="binding.bindings.value"
                    :live="binding.live"
                  />
                  <p
                    class="pointer-events-none absolute bottom-1 right-2 text-2xs text-text-disabled"
                    data-test="canvas-readout"
                  >
                    {{ canvasSummary }}
                  </p>
                </section>
              </template>
              <template #issues>
                <div
                  class="min-h-0 flex-1 overflow-y-auto p-2 text-2xs text-text-secondary"
                  aria-label="配置问题"
                  data-test="diagnostics"
                >
                  <DtNotice
                    v-for="text in setupIssues"
                    :key="text"
                    class="mb-1.5"
                    intent="warning"
                    icon="alert-triangle"
                    data-test="setup-issue"
                  >
                    {{ text }}
                  </DtNotice>
                  <Twin2dDiagnostics
                    :config="config"
                    :load-drops="loadDrops"
                    @select="focusIssue"
                  />
                </div>
              </template>
            </DtResizableLayout>
          </template>
          <template #inspector>
            <aside
              class="flex min-h-0 flex-1 flex-col text-2xs text-text-secondary"
              aria-label="检查器"
              data-test="inspector"
            >
              <div class="flex shrink-0 items-center gap-1 p-2 pb-0">
                <span
                  class="min-w-0 flex-1 truncate text-text-disabled"
                  data-test="inspector-target"
                >
                  {{ targetSummary }}
                </span>
                <DtButton
                  v-if="selection.styleFocus.value !== null"
                  size="xs"
                  variant="ghost"
                  intent="neutral"
                  icon="close"
                  aria-label="退出样式编辑"
                  title="退出样式编辑，返回画布中已选中的节点"
                  data-test="close-style-focus"
                  @click="selection.clearStyleFocus()"
                />
              </div>
              <Twin2dRightPane
                class="min-h-0 flex-1"
                :config="config"
                :selection="selection.inspect.value"
                :pick="selection.pick.value"
                :style-focus="selection.styleFocus.value"
                :selected-prim="selectedPrim"
                :bindings="binding.bindings.value"
                :is-dirty="page.doc.value?.isDirty.value ?? false"
                @change="commit"
                @merge="commitMerged"
                @end-merge="endMerge"
                @pick-prim="selectedPrim = $event"
                @copy-prim="commands.copyPrim()"
                @paste-prim="commands.pastePrim()"
                @edit-style="openStyleStudio"
                @edit-edge-style="openEdgeStyleStudio"
                @write-binding="binding.write"
                @drop-binding="binding.drop"
                @add-binding="binding.bind"
                @pick-point="binding.pickingFieldKey.value = $event"
                @remove-binding-row="binding.removeRow"
              />
            </aside>
          </template>
        </DtResizableLayout>

        <StyleLibraryDrawer
          v-model:open="libraryOpen"
          :config="config"
          :file-name="`${page.dashboard.value?.name ?? '2d'}-样式包`"
          @change="commit"
          @focus="focusStyle"
          @open-studio="openStyleStudio"
          @open-edge-studio="openEdgeStyleStudio"
        />

        <PointPickerDialog
          :model-value="binding.pickingFieldKey.value !== null"
          :field-key="binding.pickingFieldKey.value"
          :label="pickerLabel"
          @update:model-value="binding.closePicker"
          @pick="binding.pickPoint"
        />

        <AiDock
          :ai="ai"
          surface-label="2D 孪生编辑器"
          hint="助手的修改会先保存在草稿中。确认保存后，新增点位绑定才会接收实时数据。"
          :starters="TWIN_2D_AI_STARTERS"
        />
      </template>
    </div>
  </AppShell>
</template>
