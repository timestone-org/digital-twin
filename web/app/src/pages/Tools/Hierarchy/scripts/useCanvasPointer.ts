/** @fileoverview 画布指针交互状态的组合式装配。 */
import type { Ref } from 'vue'
import { Controller, createState } from './canvasPointerState'
import type { HierarchyEditor } from './useHierarchyDocument'

/**
 * 装配画布指针拖拽、连线与框选交互能力。
 * @param editor 层级图文档编辑器实例
 * @param frame 画布容器元素引用
 * @param canEdit 返回当前是否允许编辑的函数
 */
export function useCanvasPointer(
  editor: Ref<HierarchyEditor>,
  frame: Ref<HTMLElement | null>,
  canEdit: () => boolean,
) {
  const state = createState(editor, frame, canEdit)
  const controller = new Controller(state)
  return {
    nodes: state.nodes,
    snap: state.snap,
    showGuides: state.showGuides,
    guides: state.guides,
    connection: state.connection,
    cursor: state.cursor,
    selectionBox: state.selectionBox,
    nodeDown: controller.nodeDown,
    backgroundDown: controller.backgroundDown,
    portDown: controller.portDown,
    keyPort: controller.keyPort,
    move: controller.move,
    finish: controller.finish,
    cancel: controller.cancel,
  }
}
