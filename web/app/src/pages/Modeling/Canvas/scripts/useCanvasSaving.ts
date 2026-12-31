/** @fileoverview 管理画布工作流的快照保存、校验与运行启动流程。 */
import { useToast } from '@dt/ui'
import type { ModelingRun } from '@dt/contracts'
import type { Ref } from 'vue'
import { onBeforeUnmount, ref } from 'vue'

import type { useCanvasPage } from './useCanvasPage'
import type { CheckOutcome } from './usePipelineDoc'

/** 执行快照保存、校验与运行所需的依赖项。 */
interface RunDeps {
  page: ReturnType<typeof useCanvasPage>
  id: string
  isCurrent: () => boolean
  isKeepingFrames: () => boolean
  autoPublish: boolean
  toast: ReturnType<typeof useToast>
}

/**
 * 判断校验结果是否允许继续发起运行并按需提示用户。
 * @param outcome 校验结果状态
 * @param page 画布页面状态控制器
 * @param toast 轻提示工具
 */
function isRunnable(
  outcome: CheckOutcome,
  page: ReturnType<typeof useCanvasPage>,
  toast: ReturnType<typeof useToast>,
): boolean {
  if (outcome === 'aborted') toast.info('校验期间画布已发生变化，请重新校验。')
  if (outcome === 'invalid')
    toast.warning(
      page.issueViews.value[0]?.message ?? '工作流校验未通过，请修正后再运行。',
    )
  return outcome === 'valid'
}

/**
 * 按当前图快照顺序执行保存、校验与运行启动。
 * @param deps 保存、校验与运行依赖项
 */
async function runSnapshot(deps: RunDeps): Promise<ModelingRun | null> {
  const { page, id, isCurrent, isKeepingFrames, toast } = deps
  const snapshot = page.graph.graph.value
  if (page.graph.isDirty.value && !(await page.doc.save(snapshot))) return null
  if (!isCurrent()) return null
  page.graph.markSaved(snapshot)
  page.stopChecking()
  const outcome = await page.doc.validate(snapshot)
  if (!isCurrent() || !isRunnable(outcome, page, toast)) return null
  const started = await page.runner.start(
    id,
    isKeepingFrames(),
    deps.autoPublish,
  )
  if (!isCurrent()) return null
  await page.loadRuns(id)
  return isCurrent() ? started : null
}

/**
 * 保存当前图快照并在上下文仍有效时标记为已保存。
 * @param page 画布页面状态控制器
 * @param isCurrent 判断当前请求上下文是否仍然有效
 */
async function saveSnapshot(
  page: ReturnType<typeof useCanvasPage>,
  isCurrent: () => boolean,
): Promise<void> {
  if (page.doc.isSaving.value || !isCurrent()) return
  const snapshot = page.graph.graph.value
  if ((await page.doc.save(snapshot)) && isCurrent())
    page.graph.markSaved(snapshot)
}

/**
 * 管理保存与运行准备流程的有效性令牌及卸载取消。
 * @param page 画布页面状态控制器
 * @param pipelineId 读取当前流水线标识的函数
 * @param isPreparingRun 运行准备中状态引用
 */
function useSavingLifecycle(
  page: ReturnType<typeof useCanvasPage>,
  pipelineId: () => string,
  isPreparingRun: Ref<boolean>,
) {
  let generation = 0
  let isDisposed = false

  /** 作废当前进行中的保存后继动作并重置准备状态。 */
  function cancel(): void {
    generation += 1
    isPreparingRun.value = false
  }
  /**
   * 校验指定令牌与流水线标识是否仍对应当前有效页面。
   * @param token 请求发起时的代次令牌
   * @param id 请求对应的流水线标识
   */
  function isCurrent(token: number, id: string): boolean {
    return (
      !isDisposed &&
      !page.isOpening.value &&
      token === generation &&
      pipelineId() === id &&
      page.doc.pipeline.value?.id === id
    )
  }
  onBeforeUnmount(() => {
    isDisposed = true
    cancel()
  })
  return { token: () => generation, cancel, isCurrent }
}

/**
 * 串行管理画布工作流的保存与运行启动操作。
 * @param page 画布页面状态控制器
 * @param pipelineId 读取当前流水线标识的函数
 * @param isKeepingFrames 读取是否保留中间结果帧的函数
 * @param blockReason 返回阻止保存或运行原因的函数
 */
export function useCanvasSaving(
  page: ReturnType<typeof useCanvasPage>,
  pipelineId: () => string,
  isKeepingFrames: () => boolean,
  blockReason: () => string = () => '',
) {
  const toast = useToast()
  const isPreparingRun = ref(false)
  const lifecycle = useSavingLifecycle(page, pipelineId, isPreparingRun)

  /**
   * 保存当前快照并完成校验后启动运行。
   * @param autoPublish 运行成功后是否自动发布
   */
  async function run(autoPublish = false): Promise<ModelingRun | null> {
    if (blockReason()) {
      toast.warning(blockReason())
      return null
    }
    if (page.doc.isSaving.value || isPreparingRun.value) return null
    const token = lifecycle.token()
    const id = pipelineId()
    if (!lifecycle.isCurrent(token, id)) return null
    isPreparingRun.value = true
    try {
      return await runSnapshot({
        page,
        id,
        isCurrent: () => lifecycle.isCurrent(token, id),
        isKeepingFrames,
        autoPublish,
        toast,
      })
    } finally {
      if (token === lifecycle.token()) isPreparingRun.value = false
    }
  }

  return {
    isPreparingRun,
    save: () => {
      if (blockReason()) {
        toast.warning(blockReason())
        return Promise.resolve()
      }
      if (isPreparingRun.value) return Promise.resolve()
      const token = lifecycle.token()
      const id = pipelineId()
      return saveSnapshot(page, () => lifecycle.isCurrent(token, id))
    },
    run,
    cancel: lifecycle.cancel,
  }
}
