/** @fileoverview 按需加载并缓存节点运行结果摘要及失败原因。 */
import type { ModelingNodeRun } from '@dt/contracts'
import type { useToast } from '@dt/ui'
import type { Ref } from 'vue'

import * as modeling from '@/api/modeling'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'

import type { PollState } from './runPollState'

/** 消息提示实例类型。 */
type Toast = ReturnType<typeof useToast>

/** 节点结果摘要与错误信息缓存。 */
export interface PreviewCache {
  previews: Ref<Map<string, ModelingNodeRun>>
  errors: Ref<Map<string, string>>
}

/**
 * 更新或清除指定节点的读取错误信息。
 * @param errors 错误信息映射引用。
 * @param nodeId 节点标识。
 * @param message 错误消息，传 null 时清除。
 */
function withError(
  errors: Ref<Map<string, string>>,
  nodeId: string,
  message: string | null,
): void {
  const next = new Map(errors.value)
  if (message === null) next.delete(nodeId)
  else next.set(nodeId, message)
  errors.value = next
}

/**
 * 加载指定节点的结果摘要并写入缓存。
 * @param nodeId 节点标识。
 * @param isQuiet 是否静默加载不弹出错误提示。
 * @param state 运行轮询状态。
 * @param cache 结果与错误缓存。
 * @param toast 消息提示实例。
 */
export async function loadPreview(
  nodeId: string,
  isQuiet: boolean,
  state: PollState,
  cache: PreviewCache,
  toast: Toast,
): Promise<void> {
  const current = state.run.value
  if (
    state.isDisposed ||
    current === null ||
    cache.previews.value.has(nodeId) ||
    state.previewLoads.has(nodeId) ||
    (isQuiet && cache.errors.value.has(nodeId))
  )
    return
  if (cache.errors.value.has(nodeId)) withError(cache.errors, nodeId, null)
  const request = useRacedFetch()
  state.previewLoads.set(nodeId, request)
  await request.run(
    (signal) => modeling.getModelingNodeRun(current.id, nodeId, signal),
    {
      ok: (detail) => {
        cache.previews.value = new Map(cache.previews.value).set(nodeId, detail)
      },
      fail: (caught) => {
        const message = describeError(caught)
        withError(cache.errors, nodeId, message)
        if (!isQuiet) toast.error(message)
      },
      settled: () => {
        state.previewLoads.delete(nodeId)
      },
    },
  )
}
