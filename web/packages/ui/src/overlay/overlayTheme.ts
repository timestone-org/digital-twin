/** @fileoverview 为挂到文档根的浮层提供其来源工作面的主题。 */
import { inject, provide, type InjectionKey } from 'vue'
const KEY: InjectionKey<() => string | null> = Symbol('overlay-theme') // 浮层主题注入键
/**
 * 向后代浮层提供来源工作面的主题标识。
 * @param source 返回当前主题标识的读取函数
 */
export function provideOverlayTheme(source: () => string | null): void {
  provide(KEY, source)
}
/** 获取来源工作面提供的主题标识读取函数。 */
export function useOverlayTheme(): () => string | null {
  return inject(KEY, () => null)
}

// 浮层外观变量注入键
const SKIN: InjectionKey<() => Record<string, string>> =
  Symbol('overlay-chrome')
/**
 * 向后代浮层提供来源工作面的外观变量集合。
 * @param source 返回外观变量映射的读取函数
 */
export function provideOverlayChrome(
  source: () => Record<string, string>,
): void {
  provide(SKIN, source)
}
/** 获取来源工作面提供的外观变量读取函数。 */
export function useOverlayChrome(): () => Record<string, string> {
  return inject(SKIN, () => ({}))
}
