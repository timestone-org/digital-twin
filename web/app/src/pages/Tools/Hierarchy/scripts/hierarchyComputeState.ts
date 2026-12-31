/** @fileoverview 可取消且带超时的图纸计算状态与控制。 */
import { useRacedFetch } from '@/composables/useRacedFetch'
import { onBeforeUnmount, ref, shallowRef } from 'vue'
import type {
  ComputeRequest,
  ComputeResponse,
  ComputeResult,
} from './computeProtocol'
import { DomainError } from './graph'
import type { Issue } from './types'

/** 创建图纸计算的响应式状态容器。 */
export function createState() {
  const busy = ref(false),
    error = ref(''),
    issues = shallowRef<Issue[]>([])
  const request = useRacedFetch()
  return { busy, error, issues, request }
}

/** 管理图纸计算任务执行、取消与错误收敛的控制器。 */
export class Controller {
  /**
   * 绑定计算状态并注册卸载时的任务取消清理。
   * @param state 图纸计算响应式状态
   */
  constructor(readonly state: ReturnType<typeof createState>) {
    onBeforeUnmount(this.state.request.cancel)
  }
  /**
   * 在独立计算任务中执行请求并支持超时与中止信号。
   * @param input 计算请求载荷
   * @param signal 外部取消信号
   */
  runWorker = (
    input: ComputeRequest,
    signal: AbortSignal,
  ): Promise<ComputeResult> => {
    return new Promise((resolve, reject) => {
      const worker = new Worker(
        new URL('./computeWorker.ts', import.meta.url),
        { type: 'module' },
      )
      const timer = setTimeout(
        () => finish(new Error('计算超时，请减少图中元素后重试')),
        30000,
      )
      /** 清理本次计算的计时器、执行实例与中止监听。 */
      function cleanup() {
        clearTimeout(timer)
        worker.terminate()
        signal.removeEventListener('abort', abort)
      }
      /**
       * 结束本次计算并以指定原因失败返回。
       * @param reason 失败原因
       */
      function finish(reason: Error) {
        cleanup()
        reject(reason)
      }
      /** 响应外部取消信号并中止当前计算。 */
      function abort() {
        finish(new DOMException('计算已取消', 'AbortError'))
      }
      worker.onmessage = (event: MessageEvent<ComputeResponse>) => {
        cleanup()
        if (event.data.ok) resolve(event.data.result)
        else
          reject(
            new DomainError(event.data.message, 'COMPUTE', event.data.issues),
          )
      }
      worker.onerror = () => finish(new Error('图纸计算不可用，请刷新页面'))
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
      else worker.postMessage(input)
    })
  }
  /**
   * 发起图纸计算请求并同步加载状态与错误信息。
   * @param input 计算请求载荷
   */
  run = async (input: ComputeRequest): Promise<ComputeResult | null> => {
    this.state.busy.value = true
    this.state.error.value = ''
    this.state.issues.value = []
    let result: ComputeResult | null = null
    await this.state.request.run((signal) => this.runWorker(input, signal), {
      ok: (value) => {
        result = value
      },
      fail: (caught) => {
        this.state.error.value =
          caught instanceof Error ? caught.message : '计算失败'
        this.state.issues.value =
          caught instanceof DomainError ? caught.issues : []
      },
      settled: () => {
        this.state.busy.value = false
      },
    })
    return result
  }
}
