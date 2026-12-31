/** @fileoverview 控制缩略图预览在可见内容与首帧资源就绪后通知外部执行截图。 */
import {
  provideRuntimeData,
  useRuntimeData,
  type RuntimeDataSource,
} from '@dt/runtime'
import { nextTick, onBeforeUnmount, type Ref } from 'vue'

/**
 * 判断预览舞台内是否仍有图表或三维模型尚未完成首帧渲染。
 * @param stage 预览舞台根元素
 */
function waitingForPaint(stage: HTMLElement): boolean {
  if (stage.querySelector('.twin-overlay__progress')) return true
  return Array.from(stage.querySelectorAll('.dt-chart__body')).some(
    (chart) => !chart.querySelector('canvas, .dt-chart__empty'),
  )
}

/**
 * 等待预览舞台中的字体与图片资源解码完成。
 * @param stage 预览舞台根元素
 */
function decodeAssets(stage: HTMLElement): Promise<unknown> {
  const images = Array.from(stage.querySelectorAll('img'))
  return Promise.allSettled([
    document.fonts?.ready,
    ...images.map((image) => {
      image.loading = 'eager'
      return image.decode?.()
    }),
  ])
}

const INITIAL_DATA_WAIT_MS = 10_000 // 等待首屏数据就绪的最大毫秒数

/**
 * 判断预览舞台中的报告及内嵌图表是否仍在等待绘制。
 * @param stage 预览舞台根元素
 */
function waitingForReport(stage: HTMLElement): boolean {
  if (
    stage.querySelector(
      '.report-host .dt-spinner, .report-host__body:not(:has(.report-document))',
    ) !== null
  ) {
    return true
  }
  return Array.from(
    stage.querySelectorAll('.report-document [data-report-chart]'),
  ).some(
    (slot) =>
      slot.querySelector('canvas, .report-document__chart-fallback') === null,
  )
}

/**
 * 跟踪首屏可见绑定数据与报告的加载状态，并在超时后结束等待。
 * @param schedule 状态变化时触发重检的回调
 */
function useInitialData(schedule: () => void) {
  const source = useRuntimeData()
  const pendingScalars = new Set<string>()
  const pendingSeries = new Set<string>()
  let expired = false
  let timer: ReturnType<typeof setTimeout> | undefined
  onBeforeUnmount(() => clearTimeout(timer))

  /**
   * 登记单个节点的序列与标量绑定等待状态并返回清理函数。
   * @param id 节点标识
   * @param bindings 节点数据绑定列表
   * @param series 节点时序槽位映射
   */
  const observe: NonNullable<RuntimeDataSource['observeSeries']> = (
    id,
    bindings,
    series,
  ) => {
    if (Array.from(series.values()).some((slot) => slot.state === 'pending'))
      pendingSeries.add(id)
    const read = source.readBinding()
    if (
      bindings.some(
        (binding) =>
          !series.has(binding.fieldKey) &&
          (binding.sourceKind === 'opcua' ||
            binding.sourceKind === 'dataset') &&
          read(binding, {}).state === 'pending',
      )
    )
      pendingScalars.add(id)
    schedule()
    return () => {
      pendingSeries.delete(id)
      pendingScalars.delete(id)
      schedule()
    }
  }
  provideRuntimeData({ ...source, observeSeries: observe })

  return (stage: HTMLElement): boolean => {
    if (pendingSeries.size > 0) return true
    if (expired || (pendingScalars.size === 0 && !waitingForReport(stage)))
      return false
    timer ??= setTimeout(() => {
      expired = true
      schedule()
    }, INITIAL_DATA_WAIT_MS)
    return true
  }
}

/**
 * 在缩略图预览模式下监听舞台内容就绪状态并在完成首帧绘制后触发截图回调。
 * @param forThumbnail 判断当前是否处于缩略图预览模式
 * @param stage 预览舞台根元素引用
 * @param ready 舞台就绪后的截图回调
 */
export function usePreviewCapture(
  forThumbnail: () => boolean,
  stage: Ref<HTMLElement | null>,
  ready: (element: HTMLElement) => void,
): (() => Promise<void>) | undefined {
  if (!forThumbnail()) return undefined
  const waitingForData = useInitialData(schedule)
  let observer: MutationObserver | undefined
  let frame = 0
  let disposed = false

  /** 调度一次就绪检查并在满足条件后触发截图回调。 */
  function schedule(): void {
    if (observer === undefined || frame !== 0) return
    frame = requestAnimationFrame(() => {
      frame = 0
      const root = stage.value
      if (root === null || waitingForPaint(root) || waitingForData(root)) return
      observer?.disconnect()
      observer = undefined
      void decodeAssets(root).then(() => {
        if (disposed) return
        frame = requestAnimationFrame(() => ready(root))
      })
    })
  }

  onBeforeUnmount(() => {
    disposed = true
    observer?.disconnect()
    observer = undefined
    cancelAnimationFrame(frame)
  })

  return async () => {
    await nextTick()
    if (disposed || stage.value === null) return
    observer = new MutationObserver(schedule)
    observer.observe(stage.value, { childList: true, subtree: true })
    schedule()
  }
}
