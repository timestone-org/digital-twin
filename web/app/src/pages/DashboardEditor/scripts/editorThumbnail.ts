/** @fileoverview 从已保存大屏的预览首屏生成缩略图，同一张屏按保存顺序上传。 */
import type { DashboardPayload } from '@dt/contracts'
import {
  designSize,
  provideRuntimeData,
  type GetModuleManifest,
  type RuntimeDataSource,
} from '@dt/runtime'
import { withGlSubstitutes } from '@dt/three-core/glCapture'
import { toPng } from 'html-to-image'
import {
  defineComponent,
  getCurrentInstance,
  h,
  render,
  type AppContext,
} from 'vue'

import { saveDashboardThumbnail } from '@/api/dashboardThumbnail'
import { compactThumbnail } from './compactThumbnail'
import EditorPreview from '../components/EditorPreview.vue'

const THUMBNAIL_SIZE_PX = 640
// 限制总像素，复杂图像的 PNG data URL 也能落在服务端 1.5 MiB 上限内。
const THUMBNAIL_MAX_PIXELS = 640 * 360
const CAPTURE_TIMEOUT_MS = 90_000
const captures = new Map<string, Promise<void>>()

interface PreviewContext {
  app: AppContext | undefined
  getManifest: GetModuleManifest
  data: RuntimeDataSource
}

/** 挂载独立的首屏预览，沿用应用的路由、权限与编辑器取数。 */
function mountPreview(
  host: HTMLElement,
  dashboard: DashboardPayload,
  context: PreviewContext,
  onCaptureReady: (stage: HTMLElement) => void,
): void {
  const preview = h(
    defineComponent({
      setup() {
        provideRuntimeData(context.data)
        return () =>
          h(EditorPreview, {
            thumbnail: true,
            dashboardId: dashboard.id,
            nodes: dashboard.nodes,
            design: designSize(dashboard.designWidth, dashboard.designHeight),
            getManifest: context.getManifest,
            themeJson: dashboard.themeJson,
            chromeJson: dashboard.chromeJson,
            onCaptureReady,
          })
      },
    }),
  )
  preview.appContext = context.app ?? null
  render(preview, host)
}

/** 只读取首屏舞台；长边限宽也覆盖竖向大屏。 */
async function encodeStage(
  stage: HTMLElement,
  signal: AbortSignal,
): Promise<string> {
  const width = stage.offsetWidth
  const height = stage.offsetHeight
  if (width === 0 || height === 0) throw new Error('预览舞台没有尺寸')
  return withGlSubstitutes(stage, () =>
    toPng(stage, {
      pixelRatio: Math.min(
        1,
        THUMBNAIL_SIZE_PX / Math.max(width, height),
        Math.sqrt(THUMBNAIL_MAX_PIXELS / (width * height)),
      ),
      fetchRequestInit: { signal },
      style: { transform: 'none' },
    }),
  )
}

async function renderThumbnail(
  dashboard: DashboardPayload,
  context: PreviewContext,
): Promise<string> {
  const host = document.createElement('div')
  host.inert = true
  host.setAttribute('aria-hidden', 'true')
  document.body.append(host)
  const request = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await new Promise<string>((resolve, reject) => {
      // 后台标签会暂停预览和图像解码所需的绘制帧。
      function armTimeout(): void {
        clearTimeout(timer)
        if (!document.hidden) {
          timer = setTimeout(
            () => reject(new Error('预览首屏截图超时')),
            CAPTURE_TIMEOUT_MS,
          )
        }
      }
      document.addEventListener('visibilitychange', armTimeout, {
        signal: request.signal,
      })
      armTimeout()
      mountPreview(host, dashboard, context, (stage) => {
        void encodeStage(stage, request.signal).then(resolve, reject)
      })
    })
  } finally {
    clearTimeout(timer)
    request.abort()
    render(null, host)
    host.remove()
  }
}

/** 为同一编辑会话装配缩略图生成器；页面切换后已保存的任务可继续完成。 */
export function useEditorThumbnail(
  getManifest: GetModuleManifest,
  data: RuntimeDataSource,
): (dashboard: DashboardPayload) => Promise<void> {
  const context = { app: getCurrentInstance()?.appContext, getManifest, data }
  return (dashboard) => {
    const previous = captures.get(dashboard.id)
    const work = (previous ?? Promise.resolve())
      .then(async () => {
        // 排队时若又保存，只渲染最后一版。
        if (captures.get(dashboard.id) !== work) return
        try {
          const url = await renderThumbnail(dashboard, context)
          await saveDashboardThumbnail(
            dashboard.id,
            await compactThumbnail(url),
          )
        } catch {
          // 保留已有缩略图，整屏保存已成功。
        }
      })
      .finally(() => {
        if (captures.get(dashboard.id) === work) captures.delete(dashboard.id)
      })
    captures.set(dashboard.id, work)
    return work
  }
}
