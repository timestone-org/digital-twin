/**
 * @fileoverview 大屏编辑器页面操作：加载、保存、删除、几何、显隐、挑点与草稿守卫。
 */
import type { GetModuleManifest } from '@dt/runtime'
import type { Ref } from 'vue'
import type { DashboardNodePayload, ModuleManifest } from '@dt/contracts'
import type { CollectPoint, DashboardPayload } from '@dt/contracts'
import type { DashboardEditor } from '@/composables/useDashboardEditor'
import type { useDashboardDoc } from '@/composables/useDashboardDoc'
import type {
  GeometryDimension,
  NodeGeometry,
} from '@/features/dashboard/editorDoc'
import type { EditorActions } from './editorActions'
import type { ArrangeActions } from './editorArrange'
import type { SaveOutcome } from '@/features/ai/saveTool'
import { saveDashboardWithFeedback } from './editorSave'
import { useEditorDraftFlow } from './useEditorDraftFlow'
import type { EditorMeta } from './useEditorMeta'
import { openSubEditor, useSubEditorEntry } from './useSubEditorEntry'

interface ConfirmPort {
  ask: (input: {
    title: string
    message: string
    confirmText: string
    danger: boolean
  }) => Promise<boolean>
}
interface ToastPort {
  error: (message: string) => void
  success: (message: string) => void
}

export interface EditorPageOpsDeps {
  editor: DashboardEditor
  actions: EditorActions
  arrange: ArrangeActions
  file: ReturnType<typeof useDashboardDoc>
  meta: EditorMeta
  confirm: ConfirmPort
  toast: ToastPort
  dashboardId: () => string
  pickingFieldKey: Ref<string | null>
  getManifest: GetModuleManifest
  captureThumbnail: (dashboard: DashboardPayload) => Promise<void>
}

export interface EditorPageOps {
  /** 没有声明子编辑器的节点什么都不做。 */
  openSubEditor: (nodeId: string) => void
  /** 模块库点击添加；钉位撞单例时提示而不是静默没反应。 */
  addModule: (manifest: ModuleManifest) => void
  removeNode: (nodeId: string) => Promise<void>
  removeSelected: () => Promise<void>
  reload: () => Promise<void>
  /** 手动重新加载前的确认：有未保存改动时先问，干净时直接放行。 */
  confirmReload: () => Promise<boolean>
  /** 保存两条轴。⚠ 回执带失败原因：助手那条保存工具靠它把 409 如实抛出去。 */
  save: () => Promise<SaveOutcome>
  changeSelectedGeometry: (
    geometry: NodeGeometry,
    isContinuous: boolean,
  ) => void
  /** 改整个选中集的显隐；单选时就是主选中一个。 */
  toggleSelectedVisible: (isVisible: boolean) => void
  pickPoint: (point: CollectPoint) => void
  closePicker: (open: boolean) => void
  /** Esc 的前置出口：挑点面板开着就先关它并报告已消费。 */
  consumePicker: () => boolean
}

const GEOMETRY_DIMENSIONS: readonly GeometryDimension[] = ['x', 'y', 'w', 'h']

/** 面板改的是哪一维：恰好一维在变时给维度键，几何合并键按它细分。 */
function changedDimensionOf(
  node: DashboardNodePayload,
  geometry: NodeGeometry,
): GeometryDimension | undefined {
  const changed = GEOMETRY_DIMENSIONS.filter(
    (key) => node[key] !== geometry[key],
  )
  return changed.length === 1 ? changed[0] : undefined
}

async function removeNode(
  deps: EditorPageOpsDeps,
  nodeId: string,
): Promise<void> {
  const ok = await deps.confirm.ask({
    title: '删除节点',
    message: '删除节点将同时移除其全部子节点及相关绑定。保存后无法恢复。',
    confirmText: '删除',
    danger: true,
  })
  if (ok) deps.actions.removeNode(nodeId)
}

async function removeSelected(deps: EditorPageOpsDeps): Promise<void> {
  const count = deps.editor.selectedIds.value.length
  if (count === 0) return
  const ok = await deps.confirm.ask({
    title: '删除所选节点',
    message: `删除所选 ${count} 个节点将同时移除其全部子节点及相关绑定。保存后无法恢复。`,
    confirmText: '删除',
    danger: true,
  })
  if (ok) deps.arrange.removeSelected()
}

async function reload(deps: EditorPageOpsDeps): Promise<void> {
  const targetId = deps.dashboardId()
  const retainCurrentOnError = deps.file.dashboard.value?.id === targetId
  const loaded = await deps.file.load(targetId, { retainCurrentOnError })
  if (loaded === null) return
  deps.editor.reset(loaded.nodes)
  deps.meta.reset(loaded)
}

function addModule(deps: EditorPageOpsDeps, manifest: ModuleManifest): void {
  if (!deps.actions.addModule(manifest)) {
    deps.toast.error('每张大屏最多添加一个此类固定位置模块')
  }
}

async function confirmReload(deps: EditorPageOpsDeps): Promise<boolean> {
  if (!deps.editor.isDirty.value && !deps.meta.isDirty.value) return true
  return deps.confirm.ask({
    title: '重新加载',
    message: '重新加载将使用服务器版本覆盖未保存的修改，并清空撤销记录。',
    confirmText: '重新加载',
    danger: true,
  })
}

/** 草稿流与离开守卫装在本工厂：要的（编辑器/载荷/元数据/确认框）恰与这里的依赖重合。 */
function installDraftFlow(deps: EditorPageOpsDeps): void {
  useEditorDraftFlow({
    editor: deps.editor,
    dashboard: deps.file.dashboard,
    meta: deps.meta,
    restoreEditorSection: deps.arrange.restoreEditorSection,
    confirm: deps.confirm,
  })
}

export function createEditorPageOps(deps: EditorPageOpsDeps): EditorPageOps {
  const { editor, actions, meta, toast } = deps

  // 子编辑器入口挂在这里而不是页面上：它要的东西（选中、脏、保存、提示、路由参数）
  // 与本工厂完全重合，搬到页面上等于把同一批依赖再列一遍
  const enterSubEditor = useSubEditorEntry({
    dashboardId: deps.dashboardId,
    selectedId: editor.selectedId,
    isDirty: () => editor.isDirty.value || meta.isDirty.value,
    save: () => saveDashboardWithFeedback(deps),
    confirm: deps.confirm,
    toast,
  })

  installDraftFlow(deps)
  return {
    openSubEditor: (nodeId: string) =>
      openSubEditor(editor, deps.getManifest, enterSubEditor, nodeId),
    addModule: (manifest) => addModule(deps, manifest),
    removeNode: (nodeId) => removeNode(deps, nodeId),
    removeSelected: () => removeSelected(deps),
    reload: () => reload(deps),
    confirmReload: () => confirmReload(deps),
    save: () => saveDashboardWithFeedback(deps),
    changeSelectedGeometry: (geometry, isContinuous) => {
      const node = editor.selected.value
      if (node === null) return
      actions.changeGeometry(
        node.id,
        geometry,
        isContinuous,
        changedDimensionOf(node, geometry),
      )
    },
    toggleSelectedVisible: (isVisible) => {
      actions.setVisibleBatch(editor.selectedIds.value, isVisible)
    },
    pickPoint: (point) => {
      const fieldKey = deps.pickingFieldKey.value
      if (fieldKey !== null) actions.applyPickedPoint(fieldKey, point.node_key)
    },
    closePicker: (open) => {
      if (!open) deps.pickingFieldKey.value = null
    },
    consumePicker: () => {
      if (deps.pickingFieldKey.value === null) return false
      deps.pickingFieldKey.value = null
      return true
    },
  }
}
