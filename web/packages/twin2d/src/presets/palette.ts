/**
 * @fileoverview 预置节点样式调色板及透明混色工具函数。
 */

// 能流与温度语义固定配色表
export const TWIN_2D_PALETTE = {
  wasteHeat: '#62ff8a',
  steam: '#ff5c7a',
  airEnergy: '#ff9b54',
  solar: '#2fe9ff',
  water: '#7bd5ff',
  tempHot: '#ff6b6b',
  tempCold: '#00cefc',
} as const

/** 调色板键名联合类型。 */
export type Twin2dPaletteKey = keyof typeof TWIN_2D_PALETTE

// 与调色板对应的 RGB 分量字符串表
export const TWIN_2D_PALETTE_RGB = {
  wasteHeat: '98, 255, 138',
  steam: '255, 92, 122',
  airEnergy: '255, 155, 84',
  solar: '47, 233, 255',
  water: '123, 213, 255',
  tempHot: '255, 107, 107',
  tempCold: '0, 206, 252',
} as const

/**
 * 将颜色按指定比例与透明色混合为 CSS 混色表达式。
 * @param color 任意 CSS 颜色值或变量引用
 * @param percent 保留的原色百分比
 */
export function mixTransparent(color: string, percent: number): string {
  return `color-mix(in srgb, ${color} ${percent}%, transparent)`
}
