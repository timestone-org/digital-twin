/** @fileoverview 解析当前选中实体对应的坐标轴手柄挂载目标。 */
import type { TwinConfig, Vec3 } from './types'

export const GIZMO_KINDS = ['anchors', 'panels', 'arrows'] as const // 支持手柄拖拽的实体类型集合
/** 支持坐标轴手柄拖拽的实体类型。 */
export type TwinGizmoKind = (typeof GIZMO_KINDS)[number]

/** 坐标轴手柄的挂载目标与姿态信息。 */
export interface TwinGizmoTarget {
  kind: TwinGizmoKind
  id: string
  position: Vec3
  /** 箭头朝向，非箭头类型为空。 */
  direction: Vec3 | null
  /** 信息牌旋转角度，非信息牌类型为空。 */
  rotation: Vec3 | null
}

/**
 * 判断实体类型是否支持手柄拖拽。
 * @param kind 实体类型名
 */
function isGizmoKind(kind: string): kind is TwinGizmoKind {
  return (GIZMO_KINDS as readonly string[]).includes(kind)
}

/**
 * 解析当前选中实体对应的手柄挂载目标，不可拖拽时返回 null。
 * @param config 归一化后的孪生配置
 * @param selection 当前选中项
 */
export function gizmoTargetOf(
  config: TwinConfig,
  selection: { kind: string; id?: string } | null,
): TwinGizmoTarget | null {
  if (selection === null || selection.id === undefined) return null
  const { kind, id } = selection
  if (!isGizmoKind(kind)) return null
  if (kind === 'anchors') return anchorTarget(config, id)
  if (kind === 'arrows') return arrowTarget(config, id)
  return panelTarget(config, id)
}

/**
 * 解析锚点对应的手柄目标。
 * @param config 归一化后的孪生配置
 * @param id 锚点标识
 */
function anchorTarget(config: TwinConfig, id: string): TwinGizmoTarget | null {
  const anchor = config.anchors.find((item) => item.id === id)
  return anchor === undefined
    ? null
    : {
        kind: 'anchors',
        id,
        position: anchor.position,
        direction: null,
        rotation: null,
      }
}

/**
 * 解析箭头对应的手柄目标。
 * @param config 归一化后的孪生配置
 * @param id 箭头标识
 */
function arrowTarget(config: TwinConfig, id: string): TwinGizmoTarget | null {
  const arrow = config.arrows.find((item) => item.id === id)
  return arrow === undefined
    ? null
    : {
        kind: 'arrows',
        id,
        position: arrow.position,
        direction: arrow.direction,
        rotation: null,
      }
}

/**
 * 解析信息牌对应的手柄目标，有效锚定时返回 null。
 * @param config 归一化后的孪生配置
 * @param id 信息牌标识
 */
function panelTarget(config: TwinConfig, id: string): TwinGizmoTarget | null {
  const panel = config.panels.find((item) => item.id === id)
  if (panel === undefined) return null
  const anchored =
    panel.anchorId !== '' &&
    config.anchors.some((item) => item.id === panel.anchorId)
  return anchored
    ? null
    : {
        kind: 'panels',
        id,
        position: panel.position,
        direction: null,
        rotation: panel.rotation,
      }
}
