/** @fileoverview 将颜色规格或主题色变量解析为三维颜色对象并支持按宿主缓存。 */
import * as THREE from 'three'

export const ACCENT_COLOR_TOKEN = '--accent-primary' // 强调色 CSS 变量名

const CSS_COLOR_RE = /^(?:#(?:[0-9a-f]{3}|[0-9a-f]{6})|rgba?\([^)]*\))$/i // 支持解析的颜色格式正则

/**
 * 读取宿主元素上的 CSS 变量取值。
 * @param token CSS 变量名
 * @param host 宿主元素
 */
function readCssVariable(token: string, host: HTMLElement | null): string {
  if (host === null || typeof getComputedStyle !== 'function') return ''
  return getComputedStyle(host).getPropertyValue(token).trim()
}

/**
 * 将颜色字面量或 CSS 变量解析为三维颜色对象，失败时返回空。
 * @param spec 颜色字面量或 CSS 变量名
 * @param host 用于解析主题变量的宿主元素
 */
export function resolveColorSpec(
  spec: string,
  host: HTMLElement | null,
): THREE.Color | null {
  const text = spec.trim()
  const value = text.startsWith('--') ? readCssVariable(text, host) : text
  return CSS_COLOR_RE.test(value) ? new THREE.Color().setStyle(value) : null
}

/** 按宿主元素缓存颜色规格的解析结果。 */
export class ColorSpecCache {
  private readonly memo = new Map<string, THREE.Color | null>()

  /**
   * 创建颜色规格缓存实例。
   * @param host 用于解析主题变量的宿主元素
   */
  constructor(private readonly host: HTMLElement | null) {}

  /**
   * 获取颜色规格对应的共享只读三维颜色对象。
   * @param spec 颜色字面量或 CSS 变量名
   */
  get(spec: string): THREE.Color | null {
    if (spec === '') return null
    const hit = this.memo.get(spec)
    if (hit !== undefined) return hit
    const color = resolveColorSpec(spec, this.host)
    this.memo.set(spec, color)
    return color
  }

  /** 清空已缓存的颜色解析结果。 */
  clear(): void {
    this.memo.clear()
  }
}
