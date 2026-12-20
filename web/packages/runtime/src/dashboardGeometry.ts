/**
 * @fileoverview 大屏几何计算工具，提供设计尺寸归一化、节点矩形转换、容器子层尺寸与舞台等比缩放计算。
 */
import type { ContentInset } from '@dt/modules'

export const DEFAULT_DESIGN_WIDTH = 1920 // 默认设计宽度像素

export const DEFAULT_DESIGN_HEIGHT = 1080 // 默认设计高度像素

export const SCALE_SNAP_TOLERANCE = 0.02 // 缩放比例吸附为 1 的容差

/** 一层坐标系的尺寸定义。 */
export interface DesignSize {
  width: number
  height: number
}

/** 节点在当前层坐标系中的位置与尺寸。 */
export interface NodeBox {
  x: number
  y: number
  w: number
  h: number
}

/** 模块定位矩形。 */
export interface ModuleRect {
  left: number
  top: number
  width: number
  height: number
}

/** 舞台等比缩放后的尺寸与居中偏移量。 */
export interface StageGeometry {
  scale: number
  width: number
  height: number
  offsetX: number
  offsetY: number
}

/**
 * 将非有限数值规范为 0。
 * @param value 待规范化的数值
 */
function finite(value: number): number {
  return Number.isFinite(value) ? value : 0
}

/**
 * 确保数值为正有限数，否则返回回退值。
 * @param value 待校验的数值
 * @param fallback 非正或非有限时的默认值
 */
function positive(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback
}

/**
 * 归一化设计尺寸，非法宽高回退到默认值。
 * @param width 设计宽度像素
 * @param height 设计高度像素
 */
export function designSize(width: number, height: number): DesignSize {
  return {
    width: positive(width, DEFAULT_DESIGN_WIDTH),
    height: positive(height, DEFAULT_DESIGN_HEIGHT),
  }
}

/**
 * 将节点位置尺寸转换为非负定位矩形。
 * @param box 节点位置与尺寸
 */
export function moduleRect(box: NodeBox): ModuleRect {
  return {
    left: finite(box.x),
    top: finite(box.y),
    width: Math.max(0, finite(box.w)),
    height: Math.max(0, finite(box.h)),
  }
}

/**
 * 计算容器节点扣除四边内缩后的子层坐标系尺寸。
 * @param rect 容器自身定位矩形
 * @param inset 容器内容区四边内缩量
 */
export function containerGeometry(
  rect: ModuleRect,
  inset: ContentInset,
): DesignSize {
  return {
    width: Math.max(0, rect.width - finite(inset.left) - finite(inset.right)),
    height: Math.max(0, rect.height - finite(inset.top) - finite(inset.bottom)),
  }
}

/**
 * 计算设计画布在指定视口下的等比缩放尺寸与居中偏移。
 * @param viewport 可用视口尺寸
 * @param design 设计画布尺寸
 */
export function computeStageGeometry(
  viewport: DesignSize,
  design: DesignSize,
): StageGeometry {
  const { width: designWidth, height: designHeight } = designSize(
    design.width,
    design.height,
  )
  const viewportWidth = Math.max(0, finite(viewport.width))
  const viewportHeight = Math.max(0, finite(viewport.height))
  if (viewportWidth === 0 || viewportHeight === 0) {
    return {
      scale: 1,
      width: designWidth,
      height: designHeight,
      offsetX: 0,
      offsetY: 0,
    }
  }
  const scale = snapToOne(
    Math.min(viewportWidth / designWidth, viewportHeight / designHeight),
  )
  const width = designWidth * scale
  const height = designHeight * scale
  return {
    scale,
    width,
    height,
    offsetX: (viewportWidth - width) / 2,
    offsetY: (viewportHeight - height) / 2,
  }
}

/**
 * 将接近 1 的缩放比例吸附为 1。
 * @param scale 原始缩放比例
 */
function snapToOne(scale: number): number {
  return Math.abs(scale - 1) <= SCALE_SNAP_TOLERANCE ? 1 : scale
}
