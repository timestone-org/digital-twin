/**
 * @fileoverview 计算 2D 孪生画布底图与背景图案层的内联样式对象。
 */
import { sanitizeCssValue } from './cssValue'
import { isTwin2dImageRef, twin2dImageLayer } from './imageLayer'
import type { Twin2dIconResolver } from './paintText'
import type { Twin2dCanvas } from './types'

// 图案色默认回退表达式
const PATTERN_FALLBACK =
  'color-mix(in srgb, var(--accent-primary) 5%, transparent)'
const WEAVE_ANGLES = [45, -45] as const // 斜织底纹两组角度
const LINES_ANGLE = 0 // 平行线底纹角度

/** 画布底图与图案层的内联样式集合。 */
export interface Twin2dBackdropStyles {
  background: Record<string, string>
  pattern: Record<string, string>
}

/**
 * 计算底图层样式值，素材引用无法解析时返回 null。
 * @param canvas 画布背景配置
 * @param resolveImage 素材地址解析函数
 */
function backgroundValue(
  canvas: Twin2dCanvas,
  resolveImage: Twin2dIconResolver,
): string | null {
  const raw = canvas.background
  if (raw === '') return null
  if (isTwin2dImageRef(raw)) {
    return twin2dImageLayer(raw, canvas.backgroundFit, resolveImage)
  }
  const value = sanitizeCssValue(raw, '')
  return value === '' ? null : value
}

/**
 * 生成等距斜线图案的 CSS 渐变表达式。
 * @param angle 线条法向角度
 * @param color 线条颜色
 * @param gap 线条间距
 * @param width 线条宽度
 */
function stripes(
  angle: number,
  color: string,
  gap: number,
  width: number,
): string {
  const line = `${color} ${gap}px ${gap + width}px`
  return `repeating-linear-gradient(${angle}deg, transparent 0 ${gap}px, ${line})`
}

/**
 * 计算画布图案层的内联样式对象。
 * @param canvas 画布背景配置
 */
function patternValue(canvas: Twin2dCanvas): Record<string, string> {
  if (canvas.pattern === 'none') return {}
  const color = sanitizeCssValue(canvas.patternColor, PATTERN_FALLBACK)
  const { patternGap: gap, patternWidth: width } = canvas
  if (canvas.pattern === 'dots') {
    const dot = `${color} 0 ${width}px, transparent ${width}px`
    return {
      '--t2-pattern': `radial-gradient(circle at 50% 50%, ${dot})`,
      'background-size': `${gap}px ${gap}px`,
    }
  }
  const angles: readonly number[] =
    canvas.pattern === 'weave' ? WEAVE_ANGLES : [LINES_ANGLE]
  const layers = angles.map((angle) => stripes(angle, color, gap, width))
  return { '--t2-pattern': layers.join(', ') }
}

/**
 * 计算画布底图与背景图案层的内联样式。
 * @param canvas 画布配置
 * @param resolveImage 素材地址解析函数
 */
export function canvasBackdropStyles(
  canvas: Twin2dCanvas,
  resolveImage: Twin2dIconResolver,
): Twin2dBackdropStyles {
  const background = backgroundValue(canvas, resolveImage)
  return {
    background: background === null ? {} : { '--t2-bg': background },
    pattern: patternValue(canvas),
  }
}
