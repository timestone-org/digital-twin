/**
 * @fileoverview 报告编辑器内嵌图片的鉴权回填：正文 JSON 落库保持 `/api/v1/platform/report-assets/{key}`，
 * 浏览器渲染时用带 Bearer 的 `requestBytes` 拉取并换为 Blob URL，卸载时统一 revoke。
 */
import { onBeforeUnmount, type Ref } from 'vue'
import { downloadReportAsset } from '@/api/reports'
import { extractReportAssetKey } from './umoConfig'

/**
 * 监听编辑器容器内的 `<img>`，自动为需要鉴权的报告内嵌图片换上可显示的 Blob URL。
 * @param containerRef 编辑器外层 DOM 容器
 */
export function useReportAssetHydrator(containerRef: Ref<HTMLElement | null>) {
  const blobUrls = new Map<string, string>()
  const inflight = new Map<string, Promise<string | null>>()
  let observer: MutationObserver | null = null
  let controller: AbortController | null = null

  function cacheFile(url: string, blob: Blob): string {
    const key = extractReportAssetKey(url)
    const objectUrl = URL.createObjectURL(blob)
    if (key) {
      const previous = blobUrls.get(key)
      if (previous) URL.revokeObjectURL(previous)
      blobUrls.set(key, objectUrl)
    }
    return objectUrl
  }

  async function resolveBlobUrl(assetKey: string): Promise<string | null> {
    const cached = blobUrls.get(assetKey)
    if (cached) return cached
    const pending = inflight.get(assetKey)
    if (pending) return pending
    const task = (async () => {
      try {
        const blob = await downloadReportAsset(assetKey, controller?.signal)
        const url = URL.createObjectURL(blob)
        blobUrls.set(assetKey, url)
        return url
      } catch {
        return null
      } finally {
        inflight.delete(assetKey)
      }
    })()
    inflight.set(assetKey, task)
    return task
  }

  function hydrateImage(img: HTMLImageElement): void {
    const rawSrc = img.getAttribute('src') ?? ''
    const assetKey = extractReportAssetKey(rawSrc)
    if (!assetKey) return
    const cached = blobUrls.get(assetKey)
    if (cached) {
      if (img.src !== cached) img.src = cached
      return
    }
    void resolveBlobUrl(assetKey).then((resolved) => {
      if (!resolved) return
      const currentKey = extractReportAssetKey(img.getAttribute('src') ?? '')
      if (currentKey === assetKey) img.src = resolved
    })
  }

  function scan(): void {
    const root = containerRef.value
    if (!root) return
    const images = root.querySelectorAll('img')
    images.forEach((node) => {
      if (node instanceof HTMLImageElement) hydrateImage(node)
    })
  }

  function start(): void {
    stop()
    const root = containerRef.value
    if (!root) return
    controller = new AbortController()
    scan()
    observer = new MutationObserver(() => scan())
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src'],
    })
  }

  function stop(): void {
    observer?.disconnect()
    observer = null
    controller?.abort()
    controller = null
  }

  onBeforeUnmount(() => {
    stop()
    blobUrls.forEach((url) => URL.revokeObjectURL(url))
    blobUrls.clear()
    inflight.clear()
  })

  return { start, stop, scan, cacheFile }
}
