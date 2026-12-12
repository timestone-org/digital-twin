/** @fileoverview 画布编辑命令与键盘入口共用同一组选中及参数动作。 */
import { ref } from 'vue'
import { defaultsOf, fieldsOf } from './schemaForm'
import type { CanvasPoint } from './useCanvasViewport'
import type { useCanvasActions } from './useCanvasActions'
import type { useCanvasPage } from './useCanvasPage'
import type { useCanvasSaving } from './useCanvasSaving'
import type { useConfigPanel } from './useConfigPanel'
import { useCanvasShortcuts } from './useCanvasShortcuts'

interface Commands {
  page: ReturnType<typeof useCanvasPage>
  config: ReturnType<typeof useConfigPanel>
  actions: ReturnType<typeof useCanvasActions>
  saving: ReturnType<typeof useCanvasSaving>
  canEdit: () => boolean
}
function operatorCommands({ page }: Commands) {
  /** 拖进画布：落在指针指的那一点。 */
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
function useRenameCommands({ page }: Commands) {
  const renameNodeId = ref<string | null>(null)
  const renameAlias = ref('')
  function openRename(nodeId: string): void {
    const node = page.graph.graph.value.nodes.find((item) => item.id === nodeId)
    renameAlias.value = node?.alias ?? ''
    renameNodeId.value = nodeId
  }

  function applyRename(alias: string): void {
    const id = renameNodeId.value
    if (id !== null) page.graph.setAlias(id, alias)
    renameNodeId.value = null
  }

  /** 选中的头一个节点；改名与「回车看参数」都对着它。 */
  function firstSelected(): string | null {
    const id = page.selection.selectedNodeIds.value[0]
    return page.graph.graph.value.nodes.some((node) => node.id === id)
      ? (id ?? null)
      : null
  }

  return { renameNodeId, renameAlias, openRename, applyRename, firstSelected }
}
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
