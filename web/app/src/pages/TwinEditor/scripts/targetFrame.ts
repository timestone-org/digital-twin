/**
 * @fileoverview 大屏格子的比例换算：编辑视口按它留边，画中画预览按它定大小。
 */
import type { CSSProperties } from 'vue'

/** 这块孪生在大屏上占多大（设计像素）。 */
export interface TwinTargetSize {
  width: number
  height: number
}

/** 画中画的外框：落地像素尺寸，加上把设计像素缩到这么大的倍率。 */
export interface TwinPreviewBox {
  width: number
  height: number
  /** 设计像素 → 画中画像素的倍率。 */
  scale: number
}

/**
 * 尺寸能不能拿来算比例。
 * @param size 目标尺寸；0 与负数一律当没给
 */
export function isUsableTargetSize(
  size: TwinTargetSize | undefined,
): size is TwinTargetSize {
  return size !== undefined && size.width > 0 && size.height > 0
}

/**
 * 生成目标格子的比例自定义属性；尺寸无效时返回 undefined。
 * @param size 目标尺寸
 */
export function targetFrameVars(
  size: TwinTargetSize | undefined,
): CSSProperties | undefined {
  if (!isUsableTargetSize(size)) return undefined
  return {
    '--twin-frame-w': `${size.width}`,
    '--twin-frame-h': `${size.height}`,
  }
}

/**
 * 计算目标格子在上限框内等比缩放后的预览框尺寸与倍率。
 * @param size 目标尺寸
 * @param limit 预览框最大宽高
 */
export function previewBoxOf(
  size: TwinTargetSize,
  limit: TwinTargetSize,
): TwinPreviewBox {
  const scale = Math.min(limit.width / size.width, limit.height / size.height)
  return {
    width: Math.round(size.width * scale),
    height: Math.round(size.height * scale),
    scale,
  }
}
