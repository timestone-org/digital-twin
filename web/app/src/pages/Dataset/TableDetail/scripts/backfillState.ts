/** @fileoverview 历史桶回填面板状态定义及写操作异常映射。 */
import type { Ref } from 'vue'
import type { DatasetBackfillJob } from '@dt/contracts'
import { ERROR_CODES } from '@dt/contracts'
import { BizError, TransportError } from '@/api/client'
import { describeError } from '@/composables/useAsyncList'

/** 历史桶回填面板的读写共享状态。 */
export interface BackfillState {
  isOpen: Ref<boolean>
  job: Ref<DatasetBackfillJob | null>
  since: Ref<string>
  until: Ref<string>
  loading: Ref<boolean>
  /** 是否正在等待确认或执行写请求。 */
  busy: Ref<boolean>
  /** 最近一次操作结果是否尚未确认。 */
  uncertain: Ref<boolean>
  error: Ref<string | null>
  notice: Ref<string | null>
}

/**
 * 将写操作异常写入回填状态，并返回是否需要重新查询任务进度。
 * @param state 回填状态
 * @param caught 写操作抛出的异常
 */
export function applyWriteError(
  state: BackfillState,
  caught: unknown,
): boolean {
  if (
    caught instanceof BizError &&
    (caught.code === ERROR_CODES.datasetBackfillBusy ||
      caught.code === ERROR_CODES.datasetBackfillNotRunning)
  ) {
    state.notice.value =
      caught.code === ERROR_CODES.datasetBackfillBusy
        ? '已有任务正在执行，尝试重新读取实际进度。'
        : '任务已不在运行，尝试重新读取实际状态。'
    return true
  }
  state.uncertain.value =
    caught instanceof TransportError ||
    !(caught instanceof BizError) ||
    caught.status >= 500
  state.error.value = state.uncertain.value
    ? `操作状态未确认：${describeError(caught)}。请手动刷新进度核查，不要重复启动。`
    : describeError(caught)
  return false
}
