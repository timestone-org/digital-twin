/** @fileoverview 将运行态孪生的 WebGL、空间信息牌与标签合成为屏幕分辨率的 PNG。 */
import { withGlSubstitutes } from '@dt/three-core/glCapture'
import { toBlob } from 'html-to-image'

const MAX_EDGE = 3840
const MAX_PIXELS = 3840 * 2160
const TIMEOUT_MS = 20_000

export async function exportTwinScene(
  stage: HTMLElement,
  layers: readonly HTMLElement[],
): Promise<Blob> {
  const width = stage.offsetWidth
  const height = stage.offsetHeight
  if (width === 0 || height === 0) throw new Error('场景没有可导出的画面')
  const pixelRatio = Math.min(
    (stage.getBoundingClientRect().width / width) * window.devicePixelRatio,
    MAX_EDGE / Math.max(width, height),
    Math.sqrt(MAX_PIXELS / (width * height)),
  )
  if (pixelRatio <= 0) throw new Error('场景当前不可见')
  return withGlSubstitutes(stage, async (copies) => {
    if (copies.length === 0) throw new Error('无法读取三维画布')
    const visible = new Set<Element>([
      ...copies,
      ...layers.filter((layer) => !(layer instanceof HTMLCanvasElement)),
    ])
    const abort = new AbortController()
    let timer = 0
    const deadline = new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => {
        abort.abort()
        reject(new Error('合成超时，请重新导出'))
      }, TIMEOUT_MS)
    })
    try {
      const blob = await Promise.race([
        deadline,
        toBlob(stage, {
          pixelRatio,
          preferredFontFormat: 'woff2',
          fetchRequestInit: { signal: abort.signal },
          style: { transform: 'none' },
          filter: (element) =>
            element.parentElement !== stage || visible.has(element),
        }),
      ])
      if (blob === null) throw new Error('浏览器未能生成 PNG')
      return blob
    } finally {
      window.clearTimeout(timer)
    }
  })
}
