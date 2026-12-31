/**
 * @fileoverview 捕获包含三维画布在内的当前工作面画面，供助手查看。
 */
import { withGlSubstitutes } from '@dt/three-core/glCapture'
import { toPng } from 'html-to-image'

const CAPTURE_TIMEOUT_MS = 8000 // 画面捕获超时毫秒数

const CAPTURE_WIDTH_PX = 1280 // 导出画面目标宽度像素

/**
 * 捕获指定工作面元素画面并返回 PNG data URL，失败或超时时抛出错误。
 * @param stage 待捕获的工作面元素
 */
export async function captureCanvas(
  stage: HTMLElement | null,
): Promise<string> {
  if (stage === null) throw new Error('画布尚未就绪，无法生成截图。')
  const width = stage.offsetWidth
  if (width === 0) throw new Error('画布宽度为零，无法生成截图。')
  const dataUrl = await withTimeout(
    withGlSubstitutes(stage, () =>
      toPng(stage, {
        pixelRatio: Math.min(1, CAPTURE_WIDTH_PX / width),
        cacheBust: true,
        style: { transform: 'none' },
      }),
    ),
    CAPTURE_TIMEOUT_MS,
  )
  return dataUrl
}

/**
 * 为异步任务附加超时限制。
 * @param work 待执行的异步任务
 * @param ms 超时毫秒数
 */
function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('截图超时，画布上的东西太多了'))
    }, ms)
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error instanceof Error ? error : new Error(String(error)))
      },
    )
  })
}
