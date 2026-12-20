/**
 * @fileoverview 2D 孪生图片背景层 CSS 表达式构造与图片引用判定工具。
 */
import type { Twin2dBackgroundFit } from './kinds'
import type { Twin2dIconResolver } from './paintText'

const ASSET_PREFIX = 'asset:' // 素材引用标识前缀
const URL_UNSAFE_RE = /["'()\\\s]/ // 禁用 URL 特殊字符正则
const IMAGE_PREFIXES = ['https://', 'http://', 'data:', '/'] as const // 允许的图片地址前缀列表

// 图片铺法到 CSS background 定位与尺寸表达式的映射
const IMAGE_FIT: Readonly<Record<Twin2dBackgroundFit, string>> = Object.freeze({
  cover: 'center center / cover no-repeat',
  contain: 'center center / contain no-repeat',
  stretch: 'center center / 100% 100% no-repeat',
  tile: 'left top / auto repeat',
})

/**
 * 判断字符串是否为图片素材引用或合法图片地址。
 * @param raw 待判定的原始字符串
 */
export function isTwin2dImageRef(raw: string): boolean {
  return (
    raw.startsWith(ASSET_PREFIX) ||
    IMAGE_PREFIXES.some((prefix) => raw.startsWith(prefix))
  )
}

/**
 * 构造图片背景层 CSS 表达式，无法安全解析时返回 null。
 * @param raw 素材引用或图片地址
 * @param fit 图片铺法档位
 * @param resolveImage 素材地址解析函数
 */
export function twin2dImageLayer(
  raw: string,
  fit: Twin2dBackgroundFit,
  resolveImage: Twin2dIconResolver,
): string | null {
  const ref = raw.startsWith(ASSET_PREFIX) ? resolveImage(raw) : raw
  if (ref === '' || URL_UNSAFE_RE.test(ref)) return null
  if (!IMAGE_PREFIXES.some((prefix) => ref.startsWith(prefix))) return null
  return `url("${ref}") ${IMAGE_FIT[fit]}`
}
