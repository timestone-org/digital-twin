/**
 * @fileoverview 编辑器排布与剪贴板动作集，提供对齐、分布、整理、层序调整、
 * 批量几何更新、尺寸统一以及节点与联动规则的复制、粘贴与再制能力。
 */
import type { InteractionRule } from '@dt/contracts'
import type { DesignSize, GetModuleManifest } from '@dt/runtime'

import type { DashboardEditor } from '@/composables/useDashboardEditor'
import {
  alignRects,
  clampRect,
  distributeRects,
  tidyRects,
  type AlignKind,
  type PlacedRect,
} from '@/features/dashboard/canvasAlign'
import type {
  EditorGridConfig,
  SnapConfig,
} from '@/features/dashboard/canvasSnap'
import * as clipboard from '@/features/dashboard/editorClipboard'
import * as doc from '@/features/dashboard/editorDoc'
import { contentSizeOf } from '@/features/dashboard/editorLayout'
import {
  acceptsChildren,
  isPinnedRegion,
} from '@/features/dashboard/moduleLibrary'
import { lockedNodeIdsOf } from '@/features/dashboard/nodeLock'
import type { NodeGeometry } from '@/features/dashboard/editorDoc'
import type { EditorChrome } from './useEditorChrome'

/** 外观轴要用到的那一小片：规则表读写给剪贴板，吸附/栅格 setter 给草稿恢复。 */
export type ArrangeChrome = Pick<
  EditorChrome,
  'rules' | 'setInteractions' | 'setSnap' | 'setGrid'
>

/** 统一尺寸的三档：等宽 / 等高 / 等尺寸。 */
export type SizeMatchMode = 'width' | 'height' | 'both'

/** 右键菜单粘贴的落点：目标层与该层局部坐标（包围盒左上角要挪到的位置）。 */
export interface PastePoint {
  parentId: string | null
  x: number
  y: number
  layer: DesignSize
}

/** 排布与剪贴板动作所需的外部依赖项。 */
export interface ArrangeDeps {
  editor: DashboardEditor
  getManifest: GetModuleManifest
  /** 顶层设计尺寸。 */
  design: () => DesignSize
  /** 整理与找空位的扫描步距，通常取吸附步长。 */
  steps: () => { x: number; y: number }
  /** 当前大屏 id；还没加载出来时给 null。 */
  dashboardId: () => string | null
  /** 大屏级外观轴：复制粘贴要连联动规则一起搬。 */
  chrome: ArrangeChrome
  /** 复制/粘贴结果的提示出口，页面接 toast；`warning` 是没做成的那一类。 */
  notify: (message: string, tone?: 'success' | 'warning') => void
}

/** 编辑器排布与剪贴板动作集合。 */
export interface ArrangeActions {
  /** 选中集是否同父且 ≥2 / ≥3，工具栏据此亮灯。 */
  alignReady: () => boolean
  distributeReady: () => boolean
  alignSelected: (kind: AlignKind) => void
  distributeSelected: (axis: 'x' | 'y') => void
  /** 整理顶层布局：消重叠、钳回边界；子层不动。 */
  tidyTopLevel: () => void
  bringSelectedToFront: () => void
  sendSelectedToBack: () => void
  /** 逐层挪：只与紧邻的兄弟换位，到头了就什么都不做。 */
  bringSelectedForward: () => void
  sendSelectedBackward: () => void
  moveNode: (nodeId: string, parentId: string | null, at?: number) => void
  /** 方向键微调：动选中集里的最上层节点，子树跟着根走。 */
  nudgeSelected: (dx: number, dy: number) => void
  /** 画布批量拖动的一帧：per-node 新几何一次落一笔。 */
  changeGeometryBatch: (
    changes: ReadonlyMap<string, NodeGeometry>,
    isContinuous: boolean,
  ) => void
  /** 统一选中集的尺寸到主选中（选中集末位），只改 w/h 不动 x/y。 */
  matchSelectedSize: (mode: SizeMatchMode) => void
  /** 选中集里有没有可复制的根；右键菜单据此置灰「复制」。 */
  canCopy: () => boolean
  /** 剪贴板里有没有东西；右键菜单据此置灰「粘贴」。 */
  canPaste: () => boolean
  copySelected: () => boolean
  /**
   * 粘贴；没粘出东西时提示并返回 false。
   * @param at 右键菜单给的落点：粘到该层该点；不给时按选中容器/顶层加序号偏移
   */
  pasteClipboard: (at?: PastePoint) => boolean
  duplicateSelected: () => void
  selectAllTop: () => void
  /** 删掉选中集的最上层节点连各自子树，一次 apply 一步撤销；确认弹窗归页面。 */
  removeSelected: () => void
  /** 草稿恢复的回灌口：chromeJson.editor 段（吸附/栅格）经 chrome 的归一化 setter 写回。 */
  restoreEditorSection: (section: unknown) => void
}

/**
 * 返回同父且可参与排布的选中节点几何列表；无可用节点或跨父时返回 null。
 * @param deps 排布动作依赖项
 */
function sameParentSelection(
  deps: ArrangeDeps,
): readonly { id: string; geometry: NodeGeometry }[] | null {
  const locked = lockedNodeIdsOf(deps.editor.nodes.value)
  const nodes = deps.editor.selectedNodes.value.filter(
    (node) => !isRegionType(deps, node.moduleType) && !locked.has(node.id),
  )
  if (nodes.length === 0) return null
  const parent = nodes[0]?.parentId ?? null
  if (nodes.some((node) => (node.parentId ?? null) !== parent)) return null
  return nodes.map((node) => ({
    id: node.id,
    geometry: { x: node.x, y: node.y, w: node.w, h: node.h },
  }))
}

/**
 * 将一批矩形几何结果写入指定节点。
 * @param editor 大屏编辑器实例
 * @param ids 目标节点 id 列表
 * @param rects 与节点顺序对应的新几何列表
 */
function applyRects(
  editor: DashboardEditor,
  ids: readonly string[],
  rects: readonly NodeGeometry[],
): void {
  const changes = new Map<string, NodeGeometry>()
  ids.forEach((id, index) => {
    const rect = rects[index]
    if (rect !== undefined) changes.set(id, rect)
  })
  editor.apply((nodes) => doc.setGeometryBatch(nodes, changes))
}

/**
 * 确定默认粘贴或再制的目标父容器与边界尺寸。
 * @param deps 排布动作依赖项
 */
function pasteTarget(deps: ArrangeDeps): {
  parentId: string | null
  bounds: DesignSize
} {
  const host = deps.editor.selected.value
  if (host !== null && acceptsChildren(deps.getManifest(host.moduleType))) {
    return {
      parentId: host.id,
      bounds: contentSizeOf(host, deps.getManifest(host.moduleType)),
    }
  }
  return { parentId: null, bounds: deps.design() }
}

/**
 * 计算按指定落点粘贴时的整组坐标平移量。
 * @param payload 剪贴板载荷
 * @param at 目标粘贴落点
 */
function pasteShift(
  payload: clipboard.ClipboardPayload,
  at: PastePoint,
): { dx: number; dy: number } {
  const roots = payload.nodes.filter((node) => node.parentCk === null)
  if (roots.length === 0) return { dx: 0, dy: 0 }
  const left = Math.min(...roots.map((node) => node.x))
  const top = Math.min(...roots.map((node) => node.y))
  return { dx: at.x - left, dy: at.y - top }
}

/**
 * 将剪贴板载荷中的节点及关联联动规则粘贴到目标层并钳位在边界内。
 * @param deps 排布动作依赖项
 * @param payload 剪贴板载荷
 * @param offset 默认粘贴偏移量
 * @param at 可选的指定粘贴落点
 */
function pasteInto(
  deps: ArrangeDeps,
  payload: clipboard.ClipboardPayload,
  offset: number,
  at?: PastePoint,
): boolean {
  const dashboardId = deps.dashboardId()
  if (dashboardId === null) return false
  const target =
    at === undefined
      ? pasteTarget(deps)
      : { parentId: at.parentId, bounds: at.layer }
  const shift = at === undefined ? { dx: 0, dy: 0 } : pasteShift(payload, at)
  let pastedIds: readonly string[] = []
  let pastedRules: readonly InteractionRule[] = []
  deps.editor.apply((nodes) => {
    const result = clipboard.pasteNodes({
      nodes,
      payload,
      dashboardId,
      targetParentId: target.parentId,
      offset,
      zIndexStart: doc.nextZIndex(nodes, target.parentId),
    })
    pastedIds = result.pastedIds
    pastedRules = result.rules
    const clamped = new Map<string, NodeGeometry>()
    for (const id of result.pastedIds) {
      const node = result.nodes.find((item) => item.id === id)
      if (node === undefined) continue
      clamped.set(
        id,
        clampRect(
          { x: node.x + shift.dx, y: node.y + shift.dy, w: node.w, h: node.h },
          target.bounds,
        ),
      )
    }
    return doc.setGeometryBatch(result.nodes, clamped)
  })
  if (pastedIds.length > 0) deps.editor.setSelection(pastedIds)
  if (pastedRules.length > 0) {
    deps.chrome.setInteractions([...deps.chrome.rules.value, ...pastedRules])
  }
  return pastedIds.length > 0
}

/**
 * 判断模块类型是否属于固定区域的钉位单例模块。
 * @param deps 排布动作依赖项
 * @param moduleType 模块类型标识
 */
function isRegionType(deps: ArrangeDeps, moduleType: string): boolean {
  return isPinnedRegion(deps.getManifest(moduleType))
}

/**
 * 整理顶层未锁定且非钉位节点的布局以消除重叠并钳位在画布内。
 * @param deps 排布动作依赖项
 */
function tidyTop(deps: ArrangeDeps): void {
  const steps = deps.steps()
  deps.editor.apply((nodes) => {
    const locked = lockedNodeIdsOf(nodes)
    const top: PlacedRect[] = nodes
      .filter(
        (node) =>
          node.parentId === null &&
          !isRegionType(deps, node.moduleType) &&
          !locked.has(node.id),
      )
      .map((node) => ({
        id: node.id,
        x: node.x,
        y: node.y,
        w: node.w,
        h: node.h,
      }))
    const tidied = tidyRects(top, deps.design(), steps.x, steps.y)
    return doc.setGeometryBatch(
      nodes,
      new Map(tidied.map((rect) => [rect.id, rect])),
    )
  })
}

/**
 * 创建对齐、分布与顶层整理动作集合。
 * @param deps 排布动作依赖项
 */
function alignActions(
  deps: ArrangeDeps,
): Pick<
  ArrangeActions,
  | 'alignReady'
  | 'distributeReady'
  | 'alignSelected'
  | 'distributeSelected'
  | 'tidyTopLevel'
> {
  const { editor } = deps

  return {
    alignReady: () => {
      const selection = sameParentSelection(deps)
      return selection !== null && selection.length >= 2
    },
    distributeReady: () => {
      const selection = sameParentSelection(deps)
      return selection !== null && selection.length >= 3
    },
    alignSelected: (kind) => {
      const selection = sameParentSelection(deps)
      if (selection === null || selection.length < 2) return
      applyRects(
        editor,
        selection.map((item) => item.id),
        alignRects(
          selection.map((item) => item.geometry),
          kind,
        ),
      )
    },
    distributeSelected: (axis) => {
      const selection = sameParentSelection(deps)
      if (selection === null || selection.length < 3) return
      applyRects(
        editor,
        selection.map((item) => item.id),
        distributeRects(
          selection.map((item) => item.geometry),
          axis,
        ),
      )
    },
    tidyTopLevel: () => {
      tidyTop(deps)
    },
  }
}

/**
 * 按指定偏移量微调选中集内最上层可移动节点。
 * @param deps 排布动作依赖项
 * @param dx 横向位移
 * @param dy 纵向位移
 */
function nudgeBy(deps: ArrangeDeps, dx: number, dy: number): void {
  const { editor } = deps
  const locked = lockedNodeIdsOf(editor.nodes.value)
  const ids = doc
    .topMostIds(editor.nodes.value, editor.selectedIds.value)
    .filter(
      (id) =>
        !isRegionType(deps, doc.moduleTypeOf(editor.nodes.value, id)) &&
        !locked.has(id),
    )
  if (ids.length === 0) return
  const wanted = new Set(ids)
  editor.apply(
    (nodes) =>
      doc.setGeometryBatch(
        nodes,
        new Map(
          nodes
            .filter((node) => wanted.has(node.id))
            .map((node) => [
              node.id,
              { x: node.x + dx, y: node.y + dy, w: node.w, h: node.h },
            ]),
        ),
      ),
    'nudge',
  )
}

/**
 * 将当前选中集内最上层节点按方向逐层移动一格。
 * @param deps 排布动作依赖项
 * @param step 移动方向（1 为上移一层，-1 为下移一层）
 */
function stepSelected(deps: ArrangeDeps, step: 1 | -1): void {
  const { editor } = deps
  const nodes = editor.nodes.value
  /**
   * 读取节点在当前同层兄弟中的序号。
   * @param id 目标节点 id
   */
  const indexOf = (id: string): number =>
    doc.layerPositionOf(nodes, id)?.index ?? 0
  const ids = [...doc.topMostIds(nodes, editor.selectedIds.value)].sort(
    (left, right) =>
      step > 0
        ? indexOf(right) - indexOf(left)
        : indexOf(left) - indexOf(right),
  )
  editor.apply((current) =>
    ids.reduce(
      (acc, id) =>
        step > 0 ? doc.bringForward(acc, id) : doc.sendBackward(acc, id),
      [...current],
    ),
  )
}

/**
 * 创建层序调整与节点换父动作集合。
 * @param deps 排布动作依赖项
 */
function orderActions(
  deps: ArrangeDeps,
): Pick<
  ArrangeActions,
  | 'bringSelectedToFront'
  | 'sendSelectedToBack'
  | 'bringSelectedForward'
  | 'sendSelectedBackward'
  | 'moveNode'
> {
  const { editor } = deps

  return {
    bringSelectedForward: () => {
      stepSelected(deps, 1)
    },
    sendSelectedBackward: () => {
      stepSelected(deps, -1)
    },
    bringSelectedToFront: () => {
      const ids = doc.topMostIds(editor.nodes.value, editor.selectedIds.value)
      editor.apply((nodes) =>
        ids.reduce((acc, id) => doc.bringToFront(acc, id), [...nodes]),
      )
    },
    sendSelectedToBack: () => {
      const ids = doc.topMostIds(editor.nodes.value, editor.selectedIds.value)
      editor.apply((nodes) =>
        ids.reduce((acc, id) => doc.sendToBack(acc, id), [...nodes]),
      )
    },
    moveNode: (nodeId, parentId, at) => {
      editor.apply((nodes) => doc.moveNode(nodes, nodeId, parentId, at))
    },
  }
}

/**
 * 计算将选中未锁定节点统一到主选中尺寸的几何改动表。
 * @param editor 大屏编辑器实例
 * @param mode 统一尺寸模式
 */
function sizeMatchChanges(
  editor: DashboardEditor,
  mode: SizeMatchMode,
): Map<string, NodeGeometry> {
  const base = editor.selected.value
  const changes = new Map<string, NodeGeometry>()
  if (base === null) return changes
  const locked = lockedNodeIdsOf(editor.nodes.value)
  for (const node of editor.selectedNodes.value) {
    if (node.id === base.id || locked.has(node.id)) continue
    changes.set(node.id, {
      x: node.x,
      y: node.y,
      w: mode === 'height' ? node.w : base.w,
      h: mode === 'width' ? node.h : base.h,
    })
  }
  return changes
}

/**
 * 创建批量微调、批量改几何、尺寸统一、顶层全选与批量删除动作集合。
 * @param deps 排布动作依赖项
 */
function batchActions(
  deps: ArrangeDeps,
): Pick<
  ArrangeActions,
  | 'nudgeSelected'
  | 'changeGeometryBatch'
  | 'matchSelectedSize'
  | 'selectAllTop'
  | 'removeSelected'
> {
  const { editor } = deps

  return {
    nudgeSelected: (dx, dy) => {
      nudgeBy(deps, dx, dy)
    },
    changeGeometryBatch: (changes, isContinuous) => {
      editor.apply(
        (nodes) => doc.setGeometryBatch(nodes, changes),
        'geometry-batch',
      )
      if (!isContinuous) editor.flush()
    },
    matchSelectedSize: (mode) => {
      const changes = sizeMatchChanges(editor, mode)
      if (changes.size === 0) return
      editor.apply((nodes) => doc.setGeometryBatch(nodes, changes))
    },
    selectAllTop: () => {
      const locked = lockedNodeIdsOf(editor.nodes.value)
      editor.setSelection(
        editor.nodes.value
          .filter((node) => node.parentId === null && !locked.has(node.id))
          .map((node) => node.id),
      )
    },
    removeSelected: () => {
      const ids = doc.topMostIds(editor.nodes.value, editor.selectedIds.value)
      if (ids.length === 0) return
      editor.apply((nodes) =>
        ids.reduce((acc, id) => doc.removeSubtree(acc, id), [...nodes]),
      )
    },
  }
}

/**
 * 基于当前选中集构造剪贴板草稿；无可复制节点时返回 null。
 * @param deps 排布动作依赖项
 */
function draftOf(deps: ArrangeDeps): clipboard.ClipboardDraft | null {
  return clipboard.buildClipboardPayload(
    deps.editor.nodes.value,
    deps.editor.selectedIds.value,
    (moduleType) => isRegionType(deps, moduleType),
    deps.chrome.rules.value,
  )
}

/**
 * 生成复制成功后的提示文案。
 * @param draft 剪贴板草稿
 */
function copyMessage(draft: clipboard.ClipboardDraft): string {
  const roots = draft.payload.nodes.filter(
    (item) => item.parentCk === null,
  ).length
  const rules = draft.payload.rules.length
  const carried = rules === 0 ? '' : `与 ${rules} 条联动规则`
  const dropped =
    draft.droppedRules === 0
      ? ''
      : `；另有 ${draft.droppedRules} 条联动规则指向没一起复制的模块，没跟过来`
  return `已复制 ${roots} 个模块${carried}，可切到其他大屏粘贴${dropped}`
}

/**
 * 创建剪贴板复制、粘贴与再制动作集合。
 * @param deps 排布动作依赖项
 */
function clipboardActions(
  deps: ArrangeDeps,
): Pick<
  ArrangeActions,
  | 'canCopy'
  | 'canPaste'
  | 'copySelected'
  | 'pasteClipboard'
  | 'duplicateSelected'
> {
  return {
    canCopy: () => draftOf(deps) !== null,
    canPaste: () => clipboard.readClipboard() !== null,
    copySelected: () => {
      const draft = draftOf(deps)
      if (draft === null) return false
      clipboard.writeClipboard(draft.payload)
      deps.notify(copyMessage(draft))
      return true
    },
    pasteClipboard: (at) => {
      const payload = clipboard.readClipboard()
      const pasted =
        payload !== null &&
        pasteInto(
          deps,
          payload,
          at === undefined ? clipboard.nextPasteOffset() : 0,
          at,
        )
      if (!pasted) deps.notify('剪贴板中暂无可粘贴的模块', 'warning')
      return pasted
    },
    duplicateSelected: () => {
      const draft = draftOf(deps)
      if (draft !== null) pasteInto(deps, draft.payload, 16)
    },
  }
}

/**
 * 组装完整的编辑器排布与剪贴板动作集。
 * @param deps 排布动作依赖项
 */
export function createArrangeActions(deps: ArrangeDeps): ArrangeActions {
  return {
    ...alignActions(deps),
    ...orderActions(deps),
    ...batchActions(deps),
    ...clipboardActions(deps),
    restoreEditorSection: (section) => {
      const isBag =
        typeof section === 'object' &&
        section !== null &&
        !Array.isArray(section)
      const shape: {
        snap?: Partial<SnapConfig>
        grid?: Partial<EditorGridConfig>
      } = isBag ? section : {}
      deps.chrome.setSnap(shape.snap ?? {})
      deps.chrome.setGrid(shape.grid ?? {})
    },
  }
}
