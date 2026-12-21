/** @fileoverview 坐标基准选项与坐标数值的展示文案格式化。 */
import type { DtSegmentedOption } from '@dt/contracts'
import type { TwinCoordFrame, Vec3 } from '@dt/twin-config'

/** 坐标基准视图信息，包含模式与世界坐标原点。 */
export interface TwinFrameView {
  mode: TwinCoordFrame
  /** 基准原点的世界坐标。 */
  origin: Vec3
}

// 坐标基准切换选项列表
export const COORD_FRAME_OPTIONS: readonly DtSegmentedOption[] = [
  { value: 'model', label: '模型原点' },
  { value: 'center', label: '模型中心' },
]

/**
 * 返回坐标基准原点位置的提示文案。
 * @param mode 坐标基准模式
 */
export function coordFrameZeroLabel(mode: TwinCoordFrame): string {
  return mode === 'center' ? '0 在模型中心' : '0 在模型原点'
}

const COORD_DECIMALS = 3 // 三维坐标编辑与采集保留的小数位数

/**
 * 收敛单个坐标轴数值的浮点尾数，消除无意义的精度噪声与负零。
 * @param value 原始坐标轴数值
 */
export function roundCoord(value: number): number {
  if (!Number.isFinite(value)) return value
  const rounded = Number(value.toFixed(COORD_DECIMALS))
  return rounded === 0 ? 0 : rounded
}

/**
 * 收敛三维坐标向量各分量的浮点尾数。
 * @param value 原始三维坐标
 */
export function roundVec3(value: Vec3): Vec3 {
  return [roundCoord(value[0]), roundCoord(value[1]), roundCoord(value[2])]
}

/**
 * 将单个坐标轴数值格式化为展示文本。
 * @param value 坐标轴数值
 */
export function coordAxisText(value: number): string {
  return Number.isFinite(value) ? String(Number(value.toFixed(2))) : '—'
}

/**
 * 将三维坐标格式化为斜杠分隔的展示文本。
 * @param value 三维坐标值
 */
export function coordText(value: Vec3): string {
  return value.map(coordAxisText).join(' / ')
}
