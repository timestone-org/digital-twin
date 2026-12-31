/**
 * @fileoverview 大屏宿主缩放与画布 1:1 对齐校验工具，负责读取模块缩放参数并计算建议尺寸、实际倍率及一致性摘要。
 */
import {
  TWIN_2D_DEFAULT_FIT_PADDING,
  TWIN_2D_FIT_MODES,
  TWIN_2D_MAX_FIT_PADDING,
  TWIN_2D_MIN_FIT_PADDING,
  clamp,
  finiteOr,
  isRecord,
  oneOf,
  twin2dDesignSize,
  twin2dFitScales,
} from '@dt/twin2d'
import type { Twin2dBox, Twin2dFitView } from '@dt/twin2d'

// 模块配置中的缩放模式与留白键名
export const TWIN_2D_HOST_FIT_KEYS = {
  mode: 'fitMode',
  padding: 'fitPadding',
} as const

const NEAR_ONE = 0.01 // 判定 1:1 倍率的容差

/** 画布与大屏格子的 1:1 对齐结果。 */
export interface Twin2dParity {
  /** 1:1 对应的建议画布尺寸。 */
  design: Twin2dBox
  /** 当前画布上屏后的两轴缩放倍率。 */
  scale: { x: number; y: number }
  /** 当前是否与大屏保持 1:1。 */
  exact: boolean
  /** 面向界面的缩放一致性摘要。 */
  summary: string
}

/**
 * 从大屏节点配置中读取模块缩放模式与留白。
 * @param configJson 大屏节点配置对象
 */
export function twin2dHostFitView(
  configJson: Record<string, unknown>,
): Twin2dFitView {
  return {
    fitMode: oneOf(
      configJson[TWIN_2D_HOST_FIT_KEYS.mode],
      TWIN_2D_FIT_MODES,
      'contain',
    ),
    fitPadding: clamp(
      finiteOr(
        configJson[TWIN_2D_HOST_FIT_KEYS.padding],
        TWIN_2D_DEFAULT_FIT_PADDING,
      ),
      TWIN_2D_MIN_FIT_PADDING,
      TWIN_2D_MAX_FIT_PADDING,
    ),
  }
}

/**
 * 提取大屏节点占用的格子尺寸，节点缺失或非正尺寸时返回 null。
 * @param node 大屏节点宽高
 */
export function twin2dCellOf(
  node: { w: number; h: number } | null,
): Twin2dBox | null {
  if (node === null || node.w <= 0 || node.h <= 0) return null
  return { width: node.w, height: node.h }
}

/**
 * 计算当前画布与大屏格子的缩放偏差及对齐状态。
 * @param cell 大屏格子尺寸
 * @param view 缩放模式与留白
 * @param canvas 当前画布尺寸
 */
export function twin2dParityOf(
  cell: Twin2dBox,
  view: Twin2dFitView,
  canvas: Twin2dBox,
): Twin2dParity {
  const [x, y] = twin2dFitScales(view, canvas, cell)
  const design = twin2dDesignSize(cell, view, canvas)
  const exact =
    design.width === canvas.width &&
    design.height === canvas.height &&
    Math.abs(x - 1) < NEAR_ONE &&
    Math.abs(y - 1) < NEAR_ONE
  return {
    design,
    scale: { x, y },
    exact,
    summary: summaryOf(exact, x, y, clippedBy(cell, canvas, x, y)),
  }
}

/**
 * 判断缩放后的画布是否超出大屏格子而被裁剪。
 * @param cell 大屏格子尺寸
 * @param canvas 当前画布尺寸
 * @param x 横向倍率
 * @param y 纵向倍率
 */
function clippedBy(
  cell: Twin2dBox,
  canvas: Twin2dBox,
  x: number,
  y: number,
): boolean {
  return (
    canvas.width * x > cell.width + NEAR_ONE ||
    canvas.height * y > cell.height + NEAR_ONE
  )
}

/**
 * 格式化画布缩放一致性摘要文本。
 * @param exact 是否为 1:1
 * @param x 横向倍率
 * @param y 纵向倍率
 * @param clipped 是否发生边界裁剪
 */
function summaryOf(
  exact: boolean,
  x: number,
  y: number,
  clipped: boolean,
): string {
  const head = exact ? '1:1 与大屏一致' : `上屏后 ${percent(x, y)}`
  return clipped ? `${head} · 超出模块边界的部分将被裁剪` : head
}

/**
 * 在节点尚无 2D 孪生配置时计算初始画布尺寸。
 * @param configJson 大屏节点配置对象
 * @param key 2D 孪生配置字段名
 * @param cell 大屏格子尺寸
 */
export function twin2dSeedCanvas(
  configJson: Record<string, unknown>,
  key: string,
  cell: Twin2dBox | null,
): Twin2dBox | null {
  if (cell === null || isRecord(configJson[key])) return null
  return twin2dDesignSize(cell, twin2dHostFitView(configJson), cell)
}

/**
 * 将两轴缩放倍率格式化为百分比文本。
 * @param x 横向倍率
 * @param y 纵向倍率
 */
function percent(x: number, y: number): string {
  /**
   * 将单个倍率转换为四舍五入的整数百分比。
   * @param value 缩放倍率
   */
  const one = (value: number): number => Math.round(value * 100)
  const [px, py] = [one(x), one(y)]
  return px === py ? `${px}%` : `${px}% × ${py}%`
}
