/** @fileoverview 按可用视口尺寸返回导航是否采用紧凑形态。 */
import { onBeforeUnmount, readonly, ref, watchEffect, type Ref } from 'vue'

/**
 * 监听视口变化并返回导航是否应切换为紧凑布局。
 * @param maxWidth 自定义触发紧凑形态的最大宽度（像素）
 */
export function useCompactNavigation(
  maxWidth?: () => number | undefined,
): Readonly<Ref<boolean>> {
  const isCompact = ref(false)
  const stop = watchEffect((onCleanup) => {
    const width = maxWidth?.() ?? 1023
    const query = window.matchMedia(
      `(max-width: ${String(width)}px), (max-height: 599px)`,
    )
    /** 同步当前视口匹配状态。 */
    const update = (): void => {
      isCompact.value = query.matches
    }
    update()
    query.addEventListener('change', update)
    onCleanup(() => query.removeEventListener('change', update))
  })
  onBeforeUnmount(stop)
  return readonly(isCompact)
}
