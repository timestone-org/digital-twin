/**
 * @fileoverview 报告编辑器内嵌图片的鉴权加载与本地预览地址管理。
 */
import { onBeforeUnmount, type Ref } from 'vue'
import { downloadReportAsset } from '@/api/reports'
import { extractReportAssetKey } from './umoConfig'

/**
 * 自动解析并回填编辑器容器内需要鉴权的报告图片地址。
 * @param containerRef 编辑器外层容器引用
 */
export function useReportAssetHydrator(containerRef: Ref<HTMLElement | null>) {
  const blobUrls = new Map<string, string>()
  const inflight = new Map<string, Promise<string | null>>()
  let observer: MutationObserver | null = null
  let controller: AbortController | null = null

  /**
   * 登记图片文件的本地预览地址并返回。
   * @param url 原始图片地址
   * @param blob 图片文件内容
   */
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

  /**
   * 获取指定资源键对应的本地预览地址。
   * @param assetKey 报告图片资源键
   */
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

  /**
   * 将单个图片元素的受保护地址替换为可显示地址。
   * @param img 目标图片元素
   */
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

  /** 扫描容器内全部图片并触发鉴权地址回填。 */
  function scan(): void {
    const root = containerRef.value
    if (!root) return
    const images = root.querySelectorAll('img')
    images.forEach((node) => {
      if (node instanceof HTMLImageElement) hydrateImage(node)
    })
  }

  /** 启动容器图片监听并执行首次扫描。 */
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

  /** 停止容器监听并取消进行中的图片加载。 */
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
