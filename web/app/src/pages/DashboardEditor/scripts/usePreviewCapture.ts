/** @fileoverview 缩略图预览在可见模块、历史序列、图表、模型和图片首帧就绪后交出舞台。 */
import {
  provideRuntimeData,
  useRuntimeData,
  type RuntimeDataSource,
} from '@dt/runtime'
import { nextTick, onBeforeUnmount, type Ref } from 'vue'

/** 图表的画布、空态或错误态，以及三维模型加载进度，都由对应模块在挂载后更新。 */
function waitingForPaint(stage: HTMLElement): boolean {
  if (stage.querySelector('.twin-overlay__progress')) return true
  return Array.from(stage.querySelectorAll('.dt-chart__body')).some(
    (chart) => !chart.querySelector('canvas, .dt-chart__empty'),
  )
}

/** 离屏预览也要加载首屏内的懒加载图片；坏图沿用模块自身的错误态。 */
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

const INITIAL_DATA_WAIT_MS = 10_000

/** 报告经历取原件、载入渲染组件、绘制文档与内嵌图表四个阶段；空态和错误态都可直接截图。 */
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

/** 等可见绑定的首值和报告；离线点位或缓慢文档在等待期结束后按预览现状取图。 */
function useInitialData(schedule: () => void) {
  const source = useRuntimeData()
  const pendingScalars = new Set<string>()
  const pendingSeries = new Set<string>()
  let expired = false
  let timer: ReturnType<typeof setTimeout> | undefined
  onBeforeUnmount(() => clearTimeout(timer))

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
  // 截图树独立跟踪同名节点的加载状态，编辑器发布给助手的序列快照由原树维护。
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

/** 只由独立截图预览安装；返回 Suspense 解析完可见模块树后的入口。 */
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
    // Suspense 的 resolve 先于内部组件的 mounted，图表与模型在 mounted 才开始建。
    await nextTick()
    if (disposed || stage.value === null) return
    observer = new MutationObserver(schedule)
    observer.observe(stage.value, { childList: true, subtree: true })
    schedule()
  }
}
