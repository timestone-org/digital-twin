/** @fileoverview 画布编辑命令与键盘入口共用同一组选中及参数动作。 */
import { ref } from 'vue'
import { defaultsOf, fieldsOf } from './schemaForm'
import type { CanvasPoint } from './useCanvasViewport'
import type { useCanvasActions } from './useCanvasActions'
import type { useCanvasPage } from './useCanvasPage'
import type { useCanvasSaving } from './useCanvasSaving'
import type { useConfigPanel } from './useConfigPanel'
import { useCanvasShortcuts } from './useCanvasShortcuts'

/** 画布命令与快捷键依赖集合。 */
interface Commands {
  page: ReturnType<typeof useCanvasPage>
  config: ReturnType<typeof useConfigPanel>
  actions: ReturnType<typeof useCanvasActions>
  saving: ReturnType<typeof useCanvasSaving>
  canEdit: () => boolean
}

/**
 * 创建算子拖入画布相关命令。
 * @param param0 画布命令依赖
 */
function operatorCommands({ page }: Commands) {
  /**
   * 在指定画布坐标新增拖入的算子节点并选中。
   * @param code 算子代码
   * @param at 目标画布坐标
   */
  function dropOperator(code: string, at: CanvasPoint): void {
    const spec = page.operatorMap.value.get(code)
    if (spec === undefined) return
    const id = page.graph.addNode(
      code,
      at,
      defaultsOf(fieldsOf(spec.config_schema)),
    )
    page.selection.select({ kind: 'node', id })
  }

  return { dropOperator }
}

/**
 * 管理节点重命名弹窗状态与首选中节点查询。
 * @param param0 画布命令依赖
 */
function useRenameCommands({ page }: Commands) {
  const renameNodeId = ref<string | null>(null)
  const renameAlias = ref('')
  /**
   * 打开指定节点的重命名弹窗。
   * @param nodeId 目标节点标识
   */
  function openRename(nodeId: string): void {
    const node = page.graph.graph.value.nodes.find((item) => item.id === nodeId)
    renameAlias.value = node?.alias ?? ''
    renameNodeId.value = nodeId
  }

  /**
   * 应用新的节点别名并关闭重命名弹窗。
   * @param alias 新的节点别名
   */
  function applyRename(alias: string): void {
    const id = renameNodeId.value
    if (id !== null) page.graph.setAlias(id, alias)
    renameNodeId.value = null
  }

  /** 获取当前选中集合中的首个有效节点标识。 */
  function firstSelected(): string | null {
    const id = page.selection.selectedNodeIds.value[0]
    return page.graph.graph.value.nodes.some((node) => node.id === id)
      ? (id ?? null)
      : null
  }

  return { renameNodeId, renameAlias, openRename, applyRename, firstSelected }
}

/**
 * 注册画布快捷键并暴露编辑命令与重命名状态。
 * @param deps 画布命令依赖
 */
export function useCanvasCommands(deps: Commands) {
  const { page, config, actions, saving, canEdit } = deps
  const rename = useRenameCommands(deps)
  useCanvasShortcuts({
    removeSelected: actions.removeSelected,
    undo: () => page.graph.undo(),
    redo: () => page.graph.redo(),
    clearSelection: () => page.selection.clear(),
    selectAll: actions.selectAll,
    copy: actions.copy,
    paste: actions.paste,
    duplicate: actions.duplicate,
    nudge: actions.nudge,
    fit: actions.fit,
    save: () => {
      if (page.graph.isDirty.value) void saving.save()
    },
    rename: () => {
      const id = rename.firstSelected()
      if (id !== null) rename.openRename(id)
    },
    openConfig: () => {
      const id = rename.firstSelected()
      if (id !== null) config.open(id)
    },
    canEdit,
  })

  return { ...rename, ...operatorCommands(deps) }
}
