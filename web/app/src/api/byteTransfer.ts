/** @fileoverview 文件传输按响应等待与相邻数据块之间的空闲时间计时。 */
/** 控制单次文件传输的响应头、续期与流式读取空闲超时。 */
export class ByteTransfer {
  readonly signal: AbortSignal
  private readonly controller = new AbortController()
  private timer: ReturnType<typeof setTimeout> | undefined

  /**
   * 创建文件传输计时控制器。
   * @param timeoutMs 响应或相邻数据块之间的超时毫秒数
   * @param caller 外部传入的取消信号
   */
  constructor(
    private readonly timeoutMs: number,
    caller?: AbortSignal,
  ) {
    this.signal = caller
      ? AbortSignal.any([caller, this.controller.signal])
      : this.controller.signal
  }

  /**
   * 在空闲超时保护下等待响应头返回。
   * @param send 接收传输信号并发送请求的回调
   */
  async headers(
    send: (signal: AbortSignal) => Promise<Response>,
  ): Promise<Response> {
    this.arm()
    try {
      return await send(this.signal)
    } finally {
      this.clear()
    }
  }

  /**
   * 在空闲超时与取消信号保护下执行会话续期操作。
   * @param action 异步续期回调
   */
  async refresh(action: () => Promise<boolean>): Promise<boolean> {
    this.arm()
    const { signal } = this
    let stop: (() => void) | undefined
    try {
      return await new Promise<boolean>((resolve, reject) => {
        stop = () => {
          const reason: unknown = signal.reason
          reject(
            reason instanceof Error
              ? reason
              : new DOMException('文件下载已取消', 'AbortError'),
          )
        }
        signal.addEventListener('abort', stop, { once: true })
        void action().then(resolve, reject)
      })
    } finally {
      if (stop) signal.removeEventListener('abort', stop)
      this.clear()
    }
  }

  /**
   * 包装响应体以在收到新数据块时重置空闲计时。
   * @param response 原始 HTTP 响应
   */
  monitor(response: Response): Response {
    this.arm()
    if (response.body === null) return response
    const body = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform: (bytes, output) => {
          if (bytes.byteLength) this.arm()
          output.enqueue(bytes)
        },
      }),
      { signal: this.signal },
    )
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    })
  }

  /** 清除当前的空闲超时定时器。 */
  clear(): void {
    clearTimeout(this.timer)
    this.timer = undefined
  }

  /** 重置空闲超时定时器并在已中止时抛出异常。 */
  private arm(): void {
    this.signal.throwIfAborted()
    this.clear()
    this.timer = setTimeout(() => {
      this.controller.abort(
        new DOMException('等待文件数据超时', 'TimeoutError'),
      )
    }, this.timeoutMs)
  }
}
