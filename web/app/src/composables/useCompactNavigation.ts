/** @fileoverview 按可用视口切换管理端导航形态，卸载时移除媒体查询监听。 */
import { onBeforeUnmount, readonly, ref, watchEffect, type Ref } from 'vue'

export function useCompactNavigation(
  maxWidth?: () => number | undefined,
): Readonly<Ref<boolean>> {
  const isCompact = ref(false)
  const stop = watchEffect((onCleanup) => {
    const width = maxWidth?.() ?? 1023
    const query = window.matchMedia(
      `(max-width: ${String(width)}px), (max-height: 599px)`,
    )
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
