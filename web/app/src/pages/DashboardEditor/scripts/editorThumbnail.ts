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

const THUMBNAIL_SIZE_PX = 640 // 缩略图长边像素上限
const THUMBNAIL_MAX_PIXELS = 640 * 360 // 缩略图总像素上限
const CAPTURE_TIMEOUT_MS = 90_000 // 单次截图超时毫秒数
const captures = new Map<string, Promise<void>>()

/** 离屏首屏预览所需的上下文依赖。 */
interface PreviewContext {
  app: AppContext | undefined
  getManifest: GetModuleManifest
  data: RuntimeDataSource
}

/**
 * 挂载独立的首屏预览组件并通知截图就绪。
 * @param host 预览挂载容器
 * @param dashboard 目标大屏数据
 * @param context 应用与运行时上下文
 * @param onCaptureReady 预览舞台就绪回调
 */
function mountPreview(
  host: HTMLElement,
  dashboard: DashboardPayload,
  context: PreviewContext,
  onCaptureReady: (stage: HTMLElement) => void,
): void {
  const preview = h(
    defineComponent({
      /** 提供运行时数据源并返回首屏预览渲染函数。 */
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

/**
 * 将预览舞台编码为满足尺寸限制的图片数据地址。
 * @param stage 预览舞台元素
 * @param signal 取消信号
 */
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

/**
 * 离屏渲染大屏首屏并生成缩略图数据地址。
 * @param dashboard 目标大屏数据
 * @param context 应用与运行时上下文
 */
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
      /** 在页面可见时启动或重置截图超时计时。 */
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

/**
 * 为当前编辑会话创建大屏缩略图生成与上传函数。
 * @param getManifest 模块清单读取函数
 * @param data 运行时数据源
 */
export function useEditorThumbnail(
  getManifest: GetModuleManifest,
  data: RuntimeDataSource,
): (dashboard: DashboardPayload) => Promise<void> {
  const context = { app: getCurrentInstance()?.appContext, getManifest, data }
  return (dashboard) => {
    const previous = captures.get(dashboard.id)
    const work = (previous ?? Promise.resolve())
      .then(async () => {
        if (captures.get(dashboard.id) !== work) return
        try {
          const url = await renderThumbnail(dashboard, context)
          await saveDashboardThumbnail(
            dashboard.id,
            await compactThumbnail(url),
          )
          // eslint-disable-next-line no-empty
        } catch {}
      })
      .finally(() => {
        if (captures.get(dashboard.id) === work) captures.delete(dashboard.id)
      })
    captures.set(dashboard.id, work)
    return work
  }
}
