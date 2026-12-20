/** @fileoverview 汇总大屏编辑器的节点增删、重载确认、保存、几何调整、显隐切换与点位选择操作。 */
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

/** 二次确认对话框依赖接口。 */
interface ConfirmPort {
  ask: (input: {
    title: string
    message: string
    confirmText: string
    danger: boolean
  }) => Promise<boolean>
}
/** 轻提示消息通知依赖接口。 */
interface ToastPort {
  error: (message: string) => void
  success: (message: string) => void
}

/** 页面操作集合创建依赖。 */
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

/** 大屏编辑器页面对外提供的操作集合。 */
export interface EditorPageOps {
  /** 打开指定节点的子编辑器，未声明子编辑器时不执行操作。 */
  openSubEditor: (nodeId: string) => void
  /** 添加指定模块，超出单例限制时提示错误。 */
  addModule: (manifest: ModuleManifest) => void
  removeNode: (nodeId: string) => Promise<void>
  removeSelected: () => Promise<void>
  reload: () => Promise<void>
  /** 存在未保存改动时弹窗确认是否重新加载。 */
  confirmReload: () => Promise<boolean>
  /** 保存大屏布局与元数据并返回保存结果。 */
  save: () => Promise<SaveOutcome>
  changeSelectedGeometry: (
    geometry: NodeGeometry,
    isContinuous: boolean,
  ) => void
  /** 批量更新当前选中节点的显隐状态。 */
  toggleSelectedVisible: (isVisible: boolean) => void
  pickPoint: (point: CollectPoint) => void
  closePicker: (open: boolean) => void
  /** 若挑点面板处于打开状态则关闭它并返回已消费标记。 */
  consumePicker: () => boolean
}

const GEOMETRY_DIMENSIONS: readonly GeometryDimension[] = ['x', 'y', 'w', 'h'] // 节点几何维度键列表

/**
 * 判断几何变更是否仅涉及单一维度，用于细分变更归并。
 * @param node 变更前的节点
 * @param geometry 目标几何信息
 */
function changedDimensionOf(
  node: DashboardNodePayload,
  geometry: NodeGeometry,
): GeometryDimension | undefined {
  const changed = GEOMETRY_DIMENSIONS.filter(
    (key) => node[key] !== geometry[key],
  )
  return changed.length === 1 ? changed[0] : undefined
}

/**
 * 在用户确认后删除指定节点。
 * @param deps 页面操作依赖
 * @param nodeId 待删除节点 ID
 */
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

/**
 * 在用户确认后删除当前选中的全部节点。
 * @param deps 页面操作依赖
 */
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

/**
 * 重新加载大屏数据并重置编辑器与元数据状态。
 * @param deps 页面操作依赖
 */
async function reload(deps: EditorPageOpsDeps): Promise<void> {
  const targetId = deps.dashboardId()
  const retainCurrentOnError = deps.file.dashboard.value?.id === targetId
  const loaded = await deps.file.load(targetId, { retainCurrentOnError })
  if (loaded === null) return
  deps.editor.reset(loaded.nodes)
  deps.meta.reset(loaded)
}

/**
 * 向大屏添加指定模块，超出单例限制时提示错误。
 * @param deps 页面操作依赖
 * @param manifest 待添加模块清单
 */
function addModule(deps: EditorPageOpsDeps, manifest: ModuleManifest): void {
  if (!deps.actions.addModule(manifest)) {
    deps.toast.error('每张大屏最多添加一个此类固定位置模块')
  }
}

/**
 * 在存在未保存改动时弹窗确认是否重新加载。
 * @param deps 页面操作依赖
 */
async function confirmReload(deps: EditorPageOpsDeps): Promise<boolean> {
  if (!deps.editor.isDirty.value && !deps.meta.isDirty.value) return true
  return deps.confirm.ask({
    title: '重新加载',
    message: '重新加载将使用服务器版本覆盖未保存的修改，并清空撤销记录。',
    confirmText: '重新加载',
    danger: true,
  })
}

/**
 * 注册编辑器草稿恢复与离开确认流程。
 * @param deps 页面操作依赖
 */
function installDraftFlow(deps: EditorPageOpsDeps): void {
  useEditorDraftFlow({
    editor: deps.editor,
    dashboard: deps.file.dashboard,
    meta: deps.meta,
    restoreEditorSection: deps.arrange.restoreEditorSection,
    confirm: deps.confirm,
  })
}

/**
 * 创建大屏编辑器页面级操作集合并装配草稿与子编辑器入口。
 * @param deps 页面操作依赖
 */
export function createEditorPageOps(deps: EditorPageOpsDeps): EditorPageOps {
  const { editor, actions, meta, toast } = deps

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
