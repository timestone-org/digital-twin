/** @fileoverview 浏览器表单直传对象存储公共封装，支持上传进度回调与取消控制。 */
import { TransportError } from './client'

const HTTP_OK = 200 // HTTP 2xx 成功状态码起始值
const HTTP_REDIRECT = 300 // HTTP 重定向状态码起始值

/** 单次上传的进度信息，总字节数为 0 表示未知总长度。 */
export interface UploadProgress {
  loaded: number
  total: number
}

/** 表单上传的可选控制参数。 */
export interface UploadOptions {
  name?: string | undefined // 可选显示名称
  signal?: AbortSignal | undefined // 上传取消信号
  onProgress?: ((progress: UploadProgress) => void) | undefined
}

/** 构造表示上传已取消的异常对象。 */
function abortError(): DOMException {
  return new DOMException('上传已取消', 'AbortError')
}

/**
 * 提交上传表单并监听进度与取消事件。
 * @param url 上传目标地址
 * @param form 待提交的表单数据
 * @param options 取消信号与进度回调选项
 */
function postForm(
  url: string,
  form: FormData,
  options: UploadOptions,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const { signal, onProgress } = options
    if (signal?.aborted === true) {
      reject(abortError())
      return
    }
    const xhr = new XMLHttpRequest()
    /** 响应外部取消信号以中止当前上传请求。 */
    const onAbort = (): void => xhr.abort()
    /**
     * 清理取消监听并完成上传结算回调。
     * @param finish 结束 Promise 状态的回调
     */
    const settle = (finish: () => void): void => {
      signal?.removeEventListener('abort', onAbort)
      finish()
    }
    xhr.upload.addEventListener('progress', (event) => {
      onProgress?.({
        loaded: event.loaded,
        total: event.lengthComputable ? event.total : 0,
      })
    })
    xhr.addEventListener('load', () =>
      settle(() =>
        xhr.status >= HTTP_OK && xhr.status < HTTP_REDIRECT
          ? resolve()
          : reject(new TransportError(xhr.status, '上传失败，请重试')),
      ),
    )
    xhr.addEventListener('error', () =>
      settle(() =>
        reject(new TransportError(0, '无法连接对象存储，请检查网络')),
      ),
    )
    xhr.addEventListener('abort', () => settle(() => reject(abortError())))
    signal?.addEventListener('abort', onAbort, { once: true })
    xhr.open('POST', url)
    xhr.send(form)
  })
}

/**
 * 将预签名表单字段与待上传文件直接提交至对象存储，文件字段始终置于表单末尾。
 * @param url 存储端上传地址
 * @param fields 预签名表单字段集合
 * @param file 待上传文件
 * @param options 取消信号与进度回调选项
 */
export function postUploadForm(
  url: string,
  fields: Record<string, string>,
  file: File,
  options: UploadOptions = {},
): Promise<void> {
  const form = new FormData()
  for (const [key, value] of Object.entries(fields)) {
    form.append(key, value)
  }
  form.append('file', file)
  return postForm(url, form, options)
}
