/** @fileoverview 大屏设计尺寸预设、合法范围夹取及宽高比标签计算。 */
import type { DtSelectOption } from '@dt/contracts'

/** 大屏设计尺寸预设项。 */
export interface RatioPreset {
  id: string
  label: string
  width: number
  height: number
}

export const CUSTOM_PRESET_ID = 'custom' // 自定义尺寸预设标识

export const DEFAULT_DESIGN_WIDTH = 1920 // 默认设计宽度（像素）
export const DEFAULT_DESIGN_HEIGHT = 1080 // 默认设计高度（像素）

const MIN_DESIGN_PX = 320 // 设计尺寸下界（像素）
const MAX_DESIGN_PX = 7680 // 设计尺寸上界（像素）

// 常用设计尺寸预设列表
export const RATIO_PRESETS: readonly RatioPreset[] = [
  { id: 'fhd', label: '1080P 横屏 · 16:9', width: 1920, height: 1080 },
  { id: 'qhd', label: '2K 横屏 · 16:9', width: 2560, height: 1440 },
  { id: 'uhd', label: '4K 横屏 · 16:9', width: 3840, height: 2160 },
  { id: 'hd', label: '720P 横屏 · 16:9', width: 1280, height: 720 },
  { id: 'ultrawide', label: '带鱼屏 · 21:9', width: 2560, height: 1080 },
  { id: 'wide-triple', label: '三联横屏 · 48:9', width: 5760, height: 1080 },
  { id: 'standard', label: '标准屏 · 4:3', width: 1600, height: 1200 },
  { id: 'portrait', label: '竖屏 · 9:16', width: 1080, height: 1920 },
  { id: 'portrait-tall', label: '竖屏 · 3:4', width: 1200, height: 1600 },
]

// 设计尺寸输入范围配置
export const DESIGN_SIZE_RANGE = {
  min: MIN_DESIGN_PX,
  max: MAX_DESIGN_PX,
  step: 10,
  precision: 0,
} as const

/**
 * 将设计尺寸限制在合法范围内；非有限数回退到下界。
 * @param value 待限制的尺寸值
 */
export function clampDesignSize(value: number): number {
  if (!Number.isFinite(value)) return MIN_DESIGN_PX
  return Math.min(MAX_DESIGN_PX, Math.max(MIN_DESIGN_PX, Math.round(value)))
}

/**
 * 根据宽高反查预设标识；未匹配时返回自定义标识。
 * @param width 设计宽度（像素）
 * @param height 设计高度（像素）
 */
export function presetIdFor(width: number, height: number): string {
  const hit = RATIO_PRESETS.find(
    (preset) => preset.width === width && preset.height === height,
  )
  return hit === undefined ? CUSTOM_PRESET_ID : hit.id
}

// 设计尺寸预设下拉选项列表（含自定义项）
export const RATIO_PRESET_OPTIONS: readonly DtSelectOption[] = [
  ...RATIO_PRESETS.map((preset) => ({ value: preset.id, label: preset.label })),
  { value: CUSTOM_PRESET_ID, label: '自定义尺寸' },
]

/**
 * 按标识查找设计尺寸预设；未匹配时返回 undefined。
 * @param id 预设标识
 */
export function findPreset(id: string): RatioPreset | undefined {
  return RATIO_PRESETS.find((preset) => preset.id === id)
}

/**
 * 计算两个整数的最大公约数。
 * @param a 第一个整数
 * @param b 第二个整数
 */
function greatestCommonDivisor(a: number, b: number): number {
  return b === 0 ? a : greatestCommonDivisor(b, a % b)
}

const MAX_RATIO_PART = 64 // 比例简化后单项上限阈值

/**
 * 将设计尺寸格式化为宽高比文本；非标比例返回像素尺寸，无效输入返回占位符。
 * @param width 设计宽度（像素）
 * @param height 设计高度（像素）
 */
export function aspectLabel(width: number, height: number): string {
  if (!Number.isFinite(width) || !Number.isFinite(height)) return '—'
  const roundedW = Math.round(width)
  const roundedH = Math.round(height)
  if (roundedW <= 0 || roundedH <= 0) return '—'
  const divisor = greatestCommonDivisor(roundedW, roundedH)
  const ratioW = roundedW / divisor
  const ratioH = roundedH / divisor
  if (ratioW > MAX_RATIO_PART || ratioH > MAX_RATIO_PART) {
    return `${roundedW}×${roundedH}`
  }
  return `${ratioW}:${ratioH}`
}
