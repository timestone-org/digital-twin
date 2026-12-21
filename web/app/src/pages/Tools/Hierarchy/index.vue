<script setup lang="ts">
/** @fileoverview 工具中的层级图项目与标准出图工作面。 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { DtMenuItem } from '@dt/contracts'
import type { ExportFormat, NodeKind } from './scripts/types'
import {
  DtButton,
  DtCard,
  DtCheckbox,
  DtEmpty,
  DtInput,
  DtModal,
  DtNotice,
  DtPageState,
  DtResizableLayout,
  DtSegmented,
} from '@dt/ui'
import { AppShell, PageWarning } from '@/components/layout'
import HierarchyProjectActions from './components/HierarchyProjectActions.vue'
import HierarchyDrawingError from './components/HierarchyDrawingError.vue'
import HierarchyCanvas from './components/HierarchyCanvas.vue'
import HierarchyProjects from './components/HierarchyProjects.vue'
import HierarchyInspector from './components/HierarchyInspector.vue'
import HierarchyToolbar from './components/HierarchyToolbar.vue'
import HierarchyPreview from './components/HierarchyPreview.vue'
import HierarchyHistory from './components/HierarchyHistory.vue'
import { useHierarchyPage } from './scripts/useHierarchyPage'

const showProjects = ref(true),
  showInspector = ref(true)
const page = useHierarchyPage()
const {
  editor,
  saving,
  projects,
  compute,
  canEdit,
  available,
  checking,
  availabilityError,
  address,
  mode,
  drawing,
  busy,
  status,
  outdated,
  isHistoryOpen,
  isNewOpen,
  newTitle,
  useSample,
} = page
const { document } = editor
const workspace = ref<HTMLElement | null>(null)
const workspaceWidth = ref(0)
const compactPane = ref('canvas')

// 三栏布局基准配置
const projectPane = {
  id: 'projects',
  label: '层级图项目',
  size: 20,
  minSize: 220,
}
const canvasPane = { id: 'canvas', label: '层级图画布', size: 54, minSize: 320 }
const inspectorPane = {
  id: 'inspector',
  label: '层级图配置',
  size: 26,
  minSize: 270,
}
const handleWidth = 12 // 分栏拖动柄宽度
const fullLayoutWidth =
  projectPane.minSize +
  canvasPane.minSize +
  inspectorPane.minSize +
  2 * handleWidth

const isCompact = computed(
  () => workspaceWidth.value > 0 && workspaceWidth.value < fullLayoutWidth,
)
const projectsVisible = computed(() =>
  isCompact.value ? compactPane.value === 'projects' : showProjects.value,
)
const inspectorVisible = computed(() =>
  isCompact.value ? compactPane.value === 'inspector' : showInspector.value,
)
const compactOptions = computed(() => [
  { value: 'projects', label: '我的项目', icon: 'folder' },
  {
    value: 'canvas',
    label: mode.value === 'drawing' ? '图纸预览' : '编辑画布',
    icon: 'network',
  },
  ...(document.value
    ? [{ value: 'inspector', label: '配置', icon: 'settings' }]
    : []),
])

let observer: ResizeObserver | undefined
onMounted(() => {
  if (!workspace.value) return
  workspaceWidth.value = workspace.value.clientWidth
  observer = new ResizeObserver(([entry]) => {
    if (entry) workspaceWidth.value = entry.contentRect.width
  })
  observer.observe(workspace.value)
})
onBeforeUnmount(() => observer?.disconnect())

watch([() => saving.projectId.value, mode], () => {
  compactPane.value = 'canvas'
})

const panes = computed(() => [
  ...(projectsVisible.value ? [projectPane] : []),
  ...(!isCompact.value ||
  compactPane.value === 'canvas' ||
  (!document.value && compactPane.value === 'inspector')
    ? [canvasPane]
    : []),
  ...(document.value && inspectorVisible.value ? [inspectorPane] : []),
])

/** 切换项目列表侧栏显示状态。 */
function toggleProjects() {
  showProjects.value = !showProjects.value
}

/** 切换配置检查器侧栏显示状态。 */
function toggleInspector() {
  showInspector.value = !showInspector.value
}

/**
 * 执行项目菜单选中的操作。
 * @param item 被选中的菜单项
 */
function projectAction(item: DtMenuItem) {
  const actions: Record<string, () => Promise<unknown>> = {
    history: page.history,
    duplicate: page.duplicate,
    remove: page.remove,
  }
  const action = actions[item.value]
  if (action) void page.safe(action)
}

/**
 * 打开新建项目弹窗并初始化默认标题与模板选项。
 * @param sample 是否默认使用示例项目
 */
function startProject(sample = false) {
  useSample.value = sample
  newTitle.value = sample ? '蒸汽计量系统' : '未命名层级图'
  isNewOpen.value = true
}

/** 校验并提交新建项目表单。 */
function submitNewProject() {
  if (busy.value || !newTitle.value.trim()) return
  void page.safe(page.create)
}

const canvas = ref<InstanceType<typeof HierarchyCanvas> | null>(null)

/**
 * 响应工具栏新增节点请求。
 * @param kind 待新增的节点类型
 */
function onAddNode(kind: NodeKind) {
  void page.safe(() => addNode(kind))
}

/**
 * 切回编辑模式并在画布中添加指定类型的节点。
 * @param kind 待新增的节点类型
 */
async function addNode(kind: NodeKind) {
  mode.value = 'edit'
  compactPane.value = 'canvas'
  showInspector.value = true
  await nextTick()
  canvas.value?.add(kind)
  if (isCompact.value) compactPane.value = 'inspector'
}

/** 生成图纸预览并在成功时切换到画布面板。 */
async function draw() {
  await page.draw()
  if (!compute.error.value) compactPane.value = 'canvas'
}

/** 自动排布画布节点并适配视口。 */
async function arrange() {
  compactPane.value = 'canvas'
  await page.arrange()
  canvas.value?.fit()
}

/**
 * 在编辑画布中定位并高亮指定节点。
 * @param id 目标节点标识
 */
async function focus(id: string) {
  mode.value = 'edit'
  showInspector.value = true
  compactPane.value = 'canvas'
  await nextTick()
  canvas.value?.focus(id)
}

/**
 * 导入用户选择的配置文件。
 * @param files 待导入的文件列表
 */
function onImport(files: File[]) {
  void page.safe(() => page.importFiles(files))
}

/**
 * 打开指定标识的层级图项目。
 * @param id 目标项目标识
 */
function onOpen(id: string) {
  void page.safe(async () => {
    await page.open(id)
    compactPane.value = 'canvas'
  })
}

/** 返回并展示项目列表面板。 */
async function showProjectList() {
  await address.showList()
  showProjects.value = true
  compactPane.value = 'projects'
}

/**
 * 按指定格式导出当前项目。
 * @param format 目标导出格式
 */
function onExport(format: ExportFormat) {
  void page.safe(() => page.exportFile(format))
}

/**
 * 恢复指定历史修订版本并切回编辑视图。
 * @param revision 待恢复的修订号
 */
function onRestore(revision: number) {
  void page.safe(async () => {
    if (await projects.restore(revision)) {
      mode.value = 'edit'
      drawing.value = null
    }
  })
}
</script>

<template>
  <AppShell
    class="hierarchy-shell"
    title="层级图"
    subtitle="计量关系编排与标准图纸"
    :compact-navigation-at="1440"
  >
    <template #actions>
      <HierarchyProjectActions
        v-if="available"
        :can-edit="canEdit"
        :has-project="!!document"
        :saving="saving"
        :status="status"
        :busy="busy"
        @create="startProject()"
        @import="onImport"
        @download-template="page.safe(page.exportTemplate)"
        @save="page.safe(saving.flush)"
        @action="projectAction"
      />
    </template>

    <div
      ref="workspace"
      class="hierarchy-page flex h-full min-h-0 flex-col gap-3"
    >
      <DtCard
        v-if="checking"
        class="flex min-h-0 flex-1 flex-col justify-center"
      >
        <DtPageState :loading="true" :empty="false" />
        <p class="m-0 text-center text-xs text-text-secondary">
          正在检查层级图服务…
        </p>
      </DtCard>

      <DtCard
        v-else-if="!available"
        class="flex min-h-0 flex-1 flex-col justify-center"
      >
        <DtEmpty
          icon="alert-triangle"
          title="层级图服务尚未启用或暂时不可用"
          :hint="
            availabilityError || '请确认 hierarchy-server 已部署启用后重试。'
          "
        >
          <DtButton
            variant="outline"
            intent="neutral"
            size="sm"
            icon="refresh-cw"
            @click="page.initialize"
          >
            重新检查
          </DtButton>
        </DtEmpty>
      </DtCard>

      <template v-else>
        <DtNotice
          v-if="address.issue.value"
          intent="warning"
          icon="alert-triangle"
        >
          <div class="flex flex-wrap items-center gap-2">
            <span>{{ address.issue.value.text }}</span>
            <DtButton
              v-if="address.issue.value.canRetry"
              variant="ghost"
              intent="neutral"
              size="sm"
              @click="address.restore"
            >
              重新打开
            </DtButton>
            <DtButton
              variant="outline"
              intent="neutral"
              size="sm"
              @click="page.safe(showProjectList)"
            >
              返回项目列表
            </DtButton>
          </div>
        </DtNotice>

        <DtNotice v-if="saving.error.value" intent="danger" icon="alert-circle">
          <div class="flex flex-wrap items-center gap-2">
            <span>{{ saving.error.value }}。可先导出 JSON 保留草稿。</span>
            <DtButton
              size="sm"
              variant="outline"
              intent="neutral"
              :disabled="busy || saving.saving.value"
              @click="page.safe(page.reload)"
            >
              重新加载服务器版本
            </DtButton>
          </div>
        </DtNotice>

        <HierarchyDrawingError
          v-if="compute.error.value"
          :error="compute.error.value"
          :issues="compute.issues.value"
          @focus="focus"
        />

        <HierarchyToolbar
          v-if="document"
          :editor="editor"
          :readonly="!canEdit"
          :busy="busy"
          :compact="isCompact"
          :mode="mode"
          :panels="{ projects: projectsVisible, inspector: inspectorVisible }"
          @add="onAddNode"
          @projects="toggleProjects"
          @inspector="toggleInspector"
          @arrange="page.safe(arrange)"
          @draw="page.safe(draw)"
          @edit="mode = 'edit'"
          @export="onExport"
        />

        <DtSegmented
          v-if="isCompact"
          v-model="compactPane"
          :options="compactOptions"
          size="sm"
          block
          aria-label="工作区面板"
        />

        <DtResizableLayout
          class="hierarchy-layout flex-1"
          storage-key="dt.hierarchy.layout"
          :panes="panes"
        >
          <template #projects>
            <HierarchyProjects
              style="width: 100%; flex: 1"
              :projects="projects"
              :selected="saving.projectId.value"
              :busy="busy"
              @open="onOpen"
            />
          </template>

          <template #canvas>
            <div
              v-if="document"
              class="canvas-panel flex min-h-0 min-w-0 flex-1 flex-col"
            >
              <PageWarning
                v-if="outdated && mode === 'drawing'"
                title="层级图预览已过期"
                message="配置已更新，当前预览尚未刷新。请点击「重新生成」。"
              />
              <HierarchyCanvas
                v-show="mode === 'edit'"
                ref="canvas"
                :editor="editor"
                :readonly="!canEdit || busy"
                @save="page.safe(saving.flush)"
              />
              <HierarchyPreview
                v-if="mode === 'drawing' && drawing"
                :drawing="drawing"
              />
            </div>

            <DtCard
              v-else
              class="canvas-panel flex min-h-0 min-w-0 flex-1 flex-col justify-center overflow-y-auto"
            >
              <DtEmpty
                icon="network"
                title="计量层级图"
                :hint="
                  canEdit
                    ? '新建项目、使用示例或导入配置文件，建立计量关系并生成图纸。'
                    : '暂无可查看的项目。可在“我的项目”中搜索打开。'
                "
              >
                <div
                  v-if="canEdit"
                  class="mt-2 flex flex-wrap justify-center gap-2"
                >
                  <DtButton
                    size="sm"
                    variant="solid"
                    intent="primary"
                    icon="plus"
                    :disabled="busy"
                    @click="startProject()"
                  >
                    创建空白项目
                  </DtButton>
                  <DtButton
                    size="sm"
                    variant="outline"
                    intent="neutral"
                    icon="sparkles"
                    :disabled="busy"
                    @click="startProject(true)"
                  >
                    从示例开始
                  </DtButton>
                </div>
                <p v-if="canEdit" class="m-0 mt-1 text-xs text-text-disabled">
                  已有配置？使用右上角“导入配置”，支持 JSON / Excel。
                </p>
              </DtEmpty>
            </DtCard>
          </template>

          <template #inspector>
            <HierarchyInspector
              style="width: 100%; min-height: 0; flex: 1"
              :editor="editor"
              :readonly="!canEdit || busy"
              :mode="mode"
              @focus="focus"
              @apply="page.safe(editor.applyDrafts)"
            />
          </template>
        </DtResizableLayout>
      </template>
    </div>

    <DtModal
      v-model="isNewOpen"
      title="新建层级图项目"
      description="创建空白项目或从内置示例开始，编排计量上下游关系并生成标准图纸。"
      width="30rem"
      :close-on-backdrop="!busy"
    >
      <form
        id="hierarchy-create-form"
        class="flex flex-col gap-4"
        @submit.prevent="submitNewProject"
      >
        <DtInput
          v-model="newTitle"
          label="项目名称"
          placeholder="例如：蒸汽计量系统"
          hint="将作为标准图纸标题与项目列表名称显示。"
          required
          :maxlength="80"
          :disabled="busy"
        />
        <DtCheckbox
          v-model="useSample"
          :disabled="busy"
          label="使用蒸汽计量示例（33 个计量节点）"
        />
      </form>
      <template #footer>
        <DtButton
          variant="ghost"
          intent="neutral"
          :disabled="busy"
          @click="isNewOpen = false"
        >
          取消
        </DtButton>
        <DtButton
          type="submit"
          form="hierarchy-create-form"
          icon="plus"
          :loading="busy"
          :disabled="busy || !newTitle.trim()"
        >
          创建项目
        </DtButton>
      </template>
    </DtModal>

    <HierarchyHistory
      v-model="isHistoryOpen"
      :versions="projects.versions.value"
      :current-revision="saving.revision.value"
      :readonly="!canEdit || busy"
      @restore="onRestore"
    />
  </AppShell>
</template>

<style scoped lang="scss">
.hierarchy-page {
  overflow-y: auto;
}

.hierarchy-layout {
  min-height: 19rem;
}

.canvas-panel {
  overflow: hidden;
  border: 1px solid var(--card-border);
  border-radius: var(--card-radius);
  background: var(--card-bg);
}

@media (max-width: 640px) {
  .hierarchy-shell :deep(header:has(.hierarchy-actions)) {
    column-gap: 4px;
    padding-inline: 8px;

    > div {
      column-gap: 6px;
    }
  }

  .hierarchy-shell :deep(.workspace-tabs) {
    position: relative;
    left: auto;
    align-self: center;
    max-width: calc(100% - 24px);
    margin-top: 4px;
    transform: none;
  }

  .hierarchy-shell :deep(main) {
    padding-top: 8px;
  }
}
</style>
