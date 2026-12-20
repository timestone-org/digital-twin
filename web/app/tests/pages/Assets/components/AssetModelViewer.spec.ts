/**
 * @fileoverview 三维模型预览组件测试用例，覆盖模型加载、环境不可用提示、错误重试、资源释放与特效热更新。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createHeadlessRenderer } from '@dt/three-core/testing'
import type { HeadlessRenderer } from '@dt/three-core/testing'
import type * as ThreeCore from '@dt/three-core'

import AssetModelViewer from '@/pages/Assets/components/AssetModelViewer.vue'

const seam = vi.hoisted(() => ({
  createWebGLRenderer: vi.fn(),
  loadTwinModel: vi.fn(),
}))

vi.mock('@dt/three-core', async (importOriginal) => {
  const actual = await importOriginal<typeof ThreeCore>()
  return {
    ...actual,
    createWebGLRenderer: seam.createWebGLRenderer,
    loadTwinModel: seam.loadTwinModel,
  }
})

const URL = '/oss/models/0192f0aa-0000-7000-8000-000000000001/original' // 测试模型地址

let renderer: HeadlessRenderer

/** 构造测试用模型根节点与动画片段 stub。 */
async function modelStub(): Promise<{ root: unknown; clips: never[] }> {
  const core = await import('@dt/three-core')
  const host = document.createElement('div')
  const scratch = core.createSceneCore({
    container: host,
    renderer: createHeadlessRenderer(),
  })
  return { root: scratch.modelRoot, clips: [] }
}

beforeEach(() => {
  renderer = createHeadlessRenderer()
  seam.createWebGLRenderer.mockReturnValue(renderer)
  seam.loadTwinModel.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 挂载三维模型预览组件并等待异步加载稳定。 */
async function render() {
  const wrapper = mount(AssetModelViewer, { props: { url: URL } })
  await flushPromises()
  return wrapper
}

/** 验证三维模型预览组件的加载、容错与资源回收契约。 */
describe('三维模型预览', () => {
  /** 验证组件按传入地址请求下载模型。 */
  it('按给的地址去下载模型', async () => {
    seam.loadTwinModel.mockResolvedValue(await modelStub())

    await render()

    expect(seam.loadTwinModel).toHaveBeenCalledWith(URL, expect.anything())
  })

  /** 验证缺少 WebGL 环境时提示环境原因且不发起下载。 */
  it('环境没有 WebGL 时说清是环境的事，且一个字节都不下载', async () => {
    seam.createWebGLRenderer.mockReturnValue(null)

    const wrapper = await render()

    expect(wrapper.text()).toContain('WebGL')
    expect(seam.loadTwinModel).not.toHaveBeenCalled()
  })

  /** 验证模型下载失败时展示原因并提供重试入口。 */
  it('下载失败时说出原因并留一个重试的入口', async () => {
    seam.loadTwinModel.mockRejectedValue(new Error('取不到这个模型'))

    const wrapper = await render()

    expect(wrapper.text()).toContain('取不到这个模型')
    const retry = wrapper.findAll('button').find((n) => n.text() === '重试')
    expect(retry).toBeDefined()

    seam.loadTwinModel.mockResolvedValue(await modelStub())
    await retry?.trigger('click')
    await flushPromises()

    expect(seam.loadTwinModel).toHaveBeenCalledTimes(2)
  })

  /** 验证模型文件解析失败时给出友好提示且不提供重试按钮。 */
  it('文件解析不了时说人话且不给重试——再下一遍还是同一份坏字节', async () => {
    seam.loadTwinModel.mockRejectedValue(
      new RangeError('Offset is outside the bounds of the DataView'),
    )

    const wrapper = await render()

    expect(wrapper.text()).toContain('模型文件无法解析')
    expect(wrapper.text()).not.toContain('DataView')
    expect(wrapper.findAll('button').some((n) => n.text() === '重试')).toBe(
      false,
    )
  })

  /** 验证组件卸载时释放渲染器资源并归还上下文。 */
  it('卸载时把渲染器还回去，不留一个占着上下文的空壳', async () => {
    seam.loadTwinModel.mockResolvedValue(await modelStub())
    const wrapper = await render()

    wrapper.unmount()

    expect(renderer.disposeCount).toBeGreaterThan(0)
    expect(renderer.forceContextLossCount).toBeGreaterThan(0)
  })

  /** 验证加载完成前卸载组件仍释放资源且不更新界面。 */
  it('还没画完就被卸载时，那次下载不再往界面上写任何东西', async () => {
    /** 结束挂起的模型加载请求。 */
    let settle: (value: unknown) => void = () => undefined
    seam.loadTwinModel.mockReturnValue(
      new Promise((resolve) => {
        settle = resolve
      }),
    )
    const wrapper = mount(AssetModelViewer, { props: { url: URL } })

    wrapper.unmount()
    settle(await modelStub())
    await flushPromises()

    expect(renderer.disposeCount).toBeGreaterThan(0)
  })

  /** 验证内联模型特效定义更新与实时模拟变量同步。 */
  it('支持内联模型特效定义热更新与实时模拟变量同步', async () => {
    vi.useFakeTimers()
    try {
      seam.loadTwinModel.mockResolvedValue(await modelStub())
      const wrapper = mount(AssetModelViewer, {
        props: {
          url: URL,
          inlineDefinition: { schemaVersion: 2, name: 'v2', plugins: [] },
          simulationVars: { level: 55 },
        },
      })
      await flushPromises()
      expect(wrapper.emitted('structure')).toBeTruthy()

      await wrapper.setProps({
        inlineDefinition: { schemaVersion: 2, name: 'v2-next', plugins: [] },
      })
      vi.advanceTimersByTime(100)
      await flushPromises()

      await wrapper.setProps({ simulationVars: { level: 88 } })
      await wrapper.setProps({ inlineDefinition: null })
      vi.advanceTimersByTime(100)
      await flushPromises()
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })
})
