/**
 * @fileoverview 素材引用解析槽，将素材标识转换为可访问的图片地址；未配置解析器时返回空串。
 */
import { ASSET_REF_PREFIX } from '@dt/contracts'

/** 素材引用到图片地址的解析函数类型；无法解析时返回空串。 */
export type ResolveAssetImage = (
  assetRef: string,
  kind: 'image' | 'icon',
) => string

/** 未配置解析器时的默认占位函数。 */
const NOT_CONFIGURED: ResolveAssetImage = () => ''

let resolver: ResolveAssetImage = NOT_CONFIGURED

/**
 * 配置素材引用到图片地址的解析函数。
 * @param impl 素材引用解析函数
 */
export function configureAssetImages(impl: ResolveAssetImage): void {
  resolver = impl
}

/** 移除当前解析器并恢复为返回空串的默认行为。 */
export function __resetAssetImages(): void {
  resolver = NOT_CONFIGURED
}

/**
 * 判断字符串是否为素材引用标识。
 * @param value 原始配置字符串
 */
export function isAssetRef(value: string): boolean {
  return value.trim().startsWith(ASSET_REF_PREFIX)
}

/**
 * 将素材引用解析为可访问地址，其余值原样返回；引用无法解析时返回空串。
 * @param value 原始配置字符串
 * @param kind 素材类别
 */
export function resolveImageValue(
  value: string,
  kind: 'image' | 'icon' = 'image',
): string {
  const text = value.trim()
  if (!isAssetRef(text)) return value
  return resolver(text, kind).trim()
}
