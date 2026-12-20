/** @fileoverview 将大屏节点树展开为设计坐标系绝对矩形表与内容区尺寸的计算工具。 */
import type { DashboardNodePayload, ModuleManifest } from '@dt/contracts'
import { resolveContentInset } from '@dt/modules'
import { containerGeometry, moduleRect, resolveModuleConfig } from '@dt/runtime'
import type { GetModuleManifest } from '@dt/runtime'

/** 节点在设计坐标系里的绝对矩形与可见性信息。 */
export interface EditorFrame {
  id: string
  left: number
  top: number
  width: number
  height: number
  /** 节点树深度。 */
  depth: number
  /** 节点自身及全部祖先是否均可见。 */
  isVisible: boolean
  zIndex: number
}

/** 画布绝对布局计算结果。 */
export interface EditorLayout {
  /** 按先序排列的节点矩形列表。 */
  frames: readonly EditorFrame[]
  /** 无法挂载到有效父节点树上的孤立节点标识列表。 */
  detachedIds: readonly string[]
}

/** 子层坐标原点。 */
interface Origin {
  left: number
  top: number
}

/**
 * 比较两个同层节点的渲染顺序。
 * @param left 左侧节点
 * @param right 右侧节点
 */
function byLayerOrder(
  left: DashboardNodePayload,
  right: DashboardNodePayload,
): number {
  return left.zIndex - right.zIndex || left.id.localeCompare(right.id)
}

/**
 * 按父节点标识对节点列表分组并排序。
 * @param nodes 全量节点列表
 */
function groupByParent(
  nodes: readonly DashboardNodePayload[],
): Map<string | null, DashboardNodePayload[]> {
  const byParent = new Map<string | null, DashboardNodePayload[]>()
  for (const node of nodes) {
    const bucket = byParent.get(node.parentId)
    if (bucket === undefined) byParent.set(node.parentId, [node])
    else bucket.push(node)
  }
  for (const bucket of byParent.values()) bucket.sort(byLayerOrder)
  return byParent
}

/**
 * 计算节点的子层坐标原点。
 * @param node 目标节点
 * @param manifest 节点对应的模块清单
 * @param frame 节点的绝对矩形信息
 */
function childOrigin(
  node: DashboardNodePayload,
  manifest: ModuleManifest | undefined,
  frame: EditorFrame,
): Origin {
  if (manifest?.isContainer !== true) {
    return { left: frame.left, top: frame.top }
  }
  const inset = resolveContentInset(
    resolveModuleConfig(manifest, node.configJson),
    manifest,
  )
  return { left: frame.left + inset.left, top: frame.top + inset.top }
}

/**
 * 计算节点内容区的可用尺寸。
 * @param node 目标节点
 * @param manifest 节点对应的模块清单
 */
function childBounds(
  node: DashboardNodePayload,
  manifest: ModuleManifest | undefined,
): { width: number; height: number } {
  const rect = moduleRect({ x: node.x, y: node.y, w: node.w, h: node.h })
  if (manifest?.isContainer !== true) {
    return { width: rect.width, height: rect.height }
  }
  return containerGeometry(
    rect,
    resolveContentInset(
      resolveModuleConfig(manifest, node.configJson),
      manifest,
    ),
  )
}

/**
 * 将大屏节点树展开为设计坐标系绝对矩形表。
 * @param nodes 大屏的全部节点
 * @param getManifest 模块清单解析器
 */
export function layoutFrames(
  nodes: readonly DashboardNodePayload[],
  getManifest?: GetModuleManifest,
): EditorLayout {
  const byParent = groupByParent(nodes)
  const frames: EditorFrame[] = []
  const placed = new Set<string>()

  /**
   * 递归展开指定父节点下的子节点矩形。
   * @param parentId 当前父节点标识
   * @param origin 当前层坐标原点
   * @param depth 当前树深度
   * @param isParentVisible 父级链路的综合可见性
   */
  const walk = (
    parentId: string | null,
    origin: Origin,
    depth: number,
    isParentVisible: boolean,
  ): void => {
    for (const node of byParent.get(parentId) ?? []) {
      if (placed.has(node.id)) continue
      placed.add(node.id)
      const rect = moduleRect({ x: node.x, y: node.y, w: node.w, h: node.h })
      const frame: EditorFrame = {
        id: node.id,
        left: origin.left + rect.left,
        top: origin.top + rect.top,
        width: rect.width,
        height: rect.height,
        depth,
        isVisible: isParentVisible && node.isVisible,
        zIndex: node.zIndex,
      }
      frames.push(frame)
      const manifest = getManifest?.(node.moduleType)
      walk(
        node.id,
        childOrigin(node, manifest, frame),
        depth + 1,
        frame.isVisible,
      )
    }
  }

  walk(null, { left: 0, top: 0 }, 0, true)

  return {
    frames,
    detachedIds: nodes
      .map((node) => node.id)
      .filter((id) => !placed.has(id))
      .sort(),
  }
}

/**
 * 获取容器节点的内容区可用尺寸。
 * @param node 容器节点
 * @param manifest 节点对应的模块清单
 */
export function contentSizeOf(
  node: DashboardNodePayload,
  manifest: ModuleManifest | undefined,
): { width: number; height: number } {
  return childBounds(node, manifest)
}
