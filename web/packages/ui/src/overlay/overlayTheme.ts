/** @fileoverview 为挂到文档根的浮层提供其来源工作面的主题。 */
import { inject, provide, type InjectionKey } from 'vue'
const KEY: InjectionKey<() => string | null> = Symbol('overlay-theme')
export function provideOverlayTheme(source: () => string | null): void {
  provide(KEY, source)
}
export function useOverlayTheme(): () => string | null {
  return inject(KEY, () => null)
}

const SKIN: InjectionKey<() => Record<string, string>> =
  Symbol('overlay-chrome')
export function provideOverlayChrome(
  source: () => Record<string, string>,
): void {
  provide(SKIN, source)
}
export function useOverlayChrome(): () => Record<string, string> {
  return inject(SKIN, () => ({}))
}
