/**
 * @fileoverview 验证编辑器缩略图从独立首屏采集慢截图时的就绪等待、
 * 尺寸比例约束、后台暂停计时、WebGL 快照清理、串行去重上传与失败恢复契约。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, onMounted, ref } from 'vue'
import type { DashboardPayload } from '@dt/contracts'
import { emptyRuntimeData } from '@dt/runtime'
import { registerGlSnapshot } from '@dt/three-core/glCapture'
import { useEditorThumbnail } from '@/pages/DashboardEditor/scripts/editorThumbnail'

const toPng = vi.hoisted(() =>
  vi.fn<
    (stage: HTMLElement, options: Record<string, unknown>) => Promise<string>
  >(),
)
const saveDashboardThumbnail = vi.hoisted(() =>
  vi.fn<(id: string, data: string) => Promise<void>>(),
)
vi.mock('html-to-image', () => ({ toPng }))
vi.mock('@/api/dashboardThumbnail', () => ({ saveDashboardThumbnail }))

const stageMounted = vi.fn<(stage: HTMLElement, ready: () => void) => void>()
vi.mock('@/pages/DashboardEditor/components/EditorPreview.vue', () => ({
  default: defineComponent({
    inheritAttrs: false,
    props: { dashboardId: { type: String, required: true } },
    emits: ['captureReady'],
    /**
     * 挂载测试替身舞台并触发就绪回调。
     * @param props 组件属性
     */
    setup(props, { emit }) {
      const stage = ref<HTMLElement | null>(null)
      onMounted(() => {
        const element = stage.value
        if (!element) throw new Error('测试舞台尚未挂载')
        Object.defineProperties(element, {
          offsetWidth: { value: 1920, configurable: true },
          offsetHeight: { value: 1080, configurable: true },
        })
        stageMounted(element, () => emit('captureReady', element))
      })
      return () => h('div', { ref: stage }, props.dashboardId)
    },
  }),
}))

const dashboard: DashboardPayload = {
  id: 'db',
  projectId: 'p',
  name: '预览',
  description: null,
  designWidth: 1920,
  designHeight: 1080,
  themeJson: {},
  chromeJson: {},
  rowVersion: 1,
  schemaVersion: 2,
  isPublic: false,
  createdAt: '',
  updatedAt: '',
  nodes: [],
}
// 测试用缩略图数据地址
const PNG = 'data:image/png;base64,AA'

/** 挂载宿主组件并返回缩略图保存函数与包装器。 */
function setup() {
  let save: ReturnType<typeof useEditorThumbnail> | undefined
  const wrapper = mount(
    defineComponent({
      /** 初始化缩略图保存 composable。 */
      setup() {
        save = useEditorThumbnail(() => undefined, emptyRuntimeData())
        return () => h('div')
      },
    }),
  )
  if (!save) throw new Error('测试编辑器尚未挂载')
  return { save, wrapper }
}

beforeEach(() => {
  stageMounted.mockReset().mockImplementation((_stage, ready) => ready())
  toPng.mockReset().mockResolvedValue(PNG)
  saveDashboardThumbnail.mockReset().mockResolvedValue()
})

/** 验证缩略图首屏采集、串行上传与异常恢复。 */
describe('保存首屏缩略图', () => {
  /** 验证等待首屏就绪并在编辑器卸载后仍完成上传与清理。 */
  it('等候首屏就绪，即使编辑器已关闭也会完成上传并卸载舞台', async () => {
    const { save, wrapper } = setup()
    stageMounted.mockImplementationOnce(() => {})
    const work = save(dashboard)
    await flushPromises()
    expect(toPng).not.toHaveBeenCalled()

    const mounted = stageMounted.mock.calls[0]
    if (!mounted) throw new Error('没有挂载首屏')
    const [stage, ready] = mounted
    expect(stage.closest('[aria-hidden="true"]')).not.toBeNull()
    wrapper.unmount()
    ready()
    await work

    expect(toPng).toHaveBeenCalledWith(stage, {
      pixelRatio: 640 / 1920,
      fetchRequestInit: { signal: expect.any(AbortSignal) },
      style: { transform: 'none' },
    })
    expect(saveDashboardThumbnail).toHaveBeenCalledWith(dashboard.id, PNG)
    expect(stage.isConnected).toBe(false)
  })

  /** 验证方形大屏按面积约束缩放比例且保持原始宽高比。 */
  it('方形屏按面积约束 PNG 体积且保留设计比例', async () => {
    const { save, wrapper } = setup()
    stageMounted.mockImplementationOnce((stage, ready) => {
      Object.defineProperty(stage, 'offsetWidth', { value: 1080 })
      ready()
    })
    await save(dashboard)
    expect(toPng.mock.calls[0]?.[1].pixelRatio).toBeCloseTo(480 / 1080)
    wrapper.unmount()
  })

  /** 验证耗时较长的截图完成后仍正常上传。 */
  it('慢机器四秒后才得到的截图仍会上传', async () => {
    vi.useFakeTimers()
    const { save, wrapper } = setup()
    try {
      toPng.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            setTimeout(() => resolve(PNG), 4000)
          }),
      )
      const work = save(dashboard)
      await vi.advanceTimersByTimeAsync(4000)
      await work
      expect(saveDashboardThumbnail).toHaveBeenCalledWith(dashboard.id, PNG)
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  /** 验证页面切入后台期间不耗尽截图超时预算。 */
  it('后台标签暂停绘制时不耗尽截图预算，回到前台仍可完成首屏', async () => {
    vi.useFakeTimers()
    const { save, wrapper } = setup()
    const visibility = vi
      .spyOn(document, 'hidden', 'get')
      .mockReturnValue(false)
    stageMounted.mockImplementationOnce(() => {})
    try {
      const work = save(dashboard)
      await vi.advanceTimersByTimeAsync(100)
      visibility.mockReturnValue(true)
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(120_000)
      const mounted = stageMounted.mock.calls[0]
      if (!mounted) throw new Error('没有挂载首屏')
      expect(mounted[0].isConnected).toBe(true)
      visibility.mockReturnValue(false)
      document.dispatchEvent(new Event('visibilitychange'))
      mounted[1]()
      await work
      expect(saveDashboardThumbnail).toHaveBeenCalledWith(dashboard.id, PNG)
    } finally {
      visibility.mockRestore()
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  /** 验证截图期间插入 WebGL 快照并在结束后移除。 */
  it('截图期间放入 WebGL 快照，完成后清理', async () => {
    const { save, wrapper } = setup()
    const canvas = document.createElement('canvas')
    const copy = document.createElement('canvas')
    const unregister = registerGlSnapshot({
      host: canvas,
      snapshot: () => copy,
    })
    try {
      stageMounted.mockImplementationOnce((stage, ready) => {
        stage.append(canvas)
        ready()
      })
      toPng.mockImplementationOnce(() => {
        expect(canvas.nextSibling).toBe(copy)
        return Promise.resolve(PNG)
      })
      await save(dashboard)
      expect(saveDashboardThumbnail).toHaveBeenCalledOnce()
      expect(canvas.nextSibling).toBeNull()
    } finally {
      unregister()
      wrapper.unmount()
    }
  })

  /** 验证同屏多次保存串行执行并跳过已被取代的中间版本。 */
  it('同一张屏串行写入，跳过等待期间已被取代的版本', async () => {
    const { save, wrapper } = setup()
    /** 结束首次上传请求的占位回调。 */
    let finishUpload = () => {}
    saveDashboardThumbnail.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishUpload = resolve
        }),
    )
    toPng.mockResolvedValueOnce('first').mockResolvedValueOnce('last')
    const first = save(dashboard)
    await flushPromises()
    const second = save({ ...dashboard, rowVersion: 2 })
    const last = save({ ...dashboard, rowVersion: 3 })
    await flushPromises()
    expect(toPng).toHaveBeenCalledTimes(1)

    finishUpload()
    await Promise.all([first, second, last])
    expect(saveDashboardThumbnail.mock.calls).toEqual([
      ['db', 'first'],
      ['db', 'last'],
    ])
    wrapper.unmount()
  })

  /** 验证超时后释放预览且不再上传过期截图。 */
  it('等待超时释放预览且不会在事后上传过期截图', async () => {
    vi.useFakeTimers()
    const { save, wrapper } = setup()
    try {
      /** 结束延迟截图编码的占位回调。 */
      let finish = () => {}
      toPng.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve(PNG)
          }),
      )
      const work = save(dashboard)
      await vi.runAllTimersAsync()
      await work
      expect(stageMounted.mock.calls[0]?.[0].isConnected).toBe(false)
      finish()
      await vi.advanceTimersByTimeAsync(0)
      expect(saveDashboardThumbnail).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  /** 验证编码或上传失败后后续保存仍可继续执行。 */
  it('编码或上传失败仍可重新保存', async () => {
    const { save, wrapper } = setup()
    toPng.mockRejectedValueOnce(new Error('canvas 失败'))
    saveDashboardThumbnail.mockRejectedValueOnce(new Error('上传失败'))
    await save(dashboard)
    await save(dashboard)
    await save(dashboard)
    expect(saveDashboardThumbnail).toHaveBeenCalledTimes(2)
    expect(stageMounted.mock.calls.every(([stage]) => !stage.isConnected)).toBe(
      true,
    )
    wrapper.unmount()
  })
})
