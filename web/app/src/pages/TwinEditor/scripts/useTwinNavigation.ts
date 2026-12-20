/** @fileoverview 管理编辑视口的临时部件隔离与取景回退，不影响持久化视点配置。 */
import { computed, ref, watch, type Ref } from 'vue'
import type { TwinSelection } from './types'
import type { TwinViewportHandle } from './twinViewportOps'
/**
 * 提供编辑视口的聚焦、隔离、重置与视角回退能力。
 * @param viewport 编辑视口操作句柄引用
 * @param selection 当前选中目标读取函数
 * @param resetHidden 重置隐藏状态的回调
 */
export function useTwinNavigation(
  viewport: Ref<TwinViewportHandle | null>,
  selection: () => TwinSelection,
  resetHidden: () => void,
) {
  const isolated = ref(false)
  const history = ref<ReturnType<TwinViewportHandle['snapshot']>[]>([])
  /**
   * 聚焦到指定选中目标并记录先前视角。
   * @param target 待聚焦的选中目标
   */
  function focus(target: TwinSelection): void {
    const pose = viewport.value?.snapshot()
    if (pose !== undefined) history.value = [...history.value.slice(-19), pose]
    viewport.value?.focus(target)
  }
  /** 依据当前选中状态同步视口部件隔离效果。 */
  function syncIsolation(): void {
    const target = selection()
    if (target.kind !== 'parts') isolated.value = false
    viewport.value?.isolatePart?.(
      isolated.value && 'id' in target ? target.id : null,
    )
  }
  watch(selection, syncIsolation)
  /** 切换当前选中部件的隔离显示状态。 */
  function toggleIsolation(): void {
    isolated.value = !isolated.value
    syncIsolation()
  }
  /** 清除临时隔离并恢复隐藏元素。 */
  function reset(): void {
    isolated.value = false
    viewport.value?.isolatePart?.(null)
    resetHidden()
  }
  /** 回退到最近一次保存的视角。 */
  function back(): void {
    const pose = history.value.at(-1)
    if (pose === undefined) return
    history.value = history.value.slice(0, -1)
    viewport.value?.restoreView?.(pose)
  }
  return {
    isolated,
    canBack: computed(() => history.value.length > 0),
    focus,
    toggleIsolation,
    reset,
    back,
  }
}
