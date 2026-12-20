/** @fileoverview 特效工作台舞台测试用例，覆盖模型加载中止与组件卸载后的资源释放契约。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'

/** 测试用模型根节点替身。 */
interface FakeRoot {
  name: string
  removeFromParent: () => void
}

const loadTwinModelSpy =
  vi.fn<(url: string, opts?: unknown) => Promise<{ root: FakeRoot }>>()
const disposeSceneGraphSpy = vi.fn<(root: unknown) => void>()
const disposeSceneSpy = vi.fn<(scene: unknown) => void>()
const singleMountSpy = vi.fn<() => Promise<void>>()
const singleDisposeSpy = vi.fn<() => void>()
const singleClearSpy = vi.fn<() => void>()
const modelLoadSpy = vi.fn<() => Promise<void>>()
const modelDisposeSpy = vi.fn<() => void>()
const modelClearSpy = vi.fn<() => void>()
const sceneModelRootAddSpy = vi.fn<(root: unknown) => void>()

vi.mock('@dt/three-core', async () => {
  const actual =
    await vi.importActual<Record<string, unknown>>('@dt/three-core')
  return {
    ...actual,
    createWebGLRenderer: () => ({
      domElement: document.createElement('canvas'),
    }),
    createSceneCore: () => ({
      modelRoot: {
        add: sceneModelRootAddSpy,
        remove: vi.fn(),
        children: [],
      },
      scene: { add: vi.fn(), remove: vi.fn() },
      camera: {
        position: { set: vi.fn(), x: 0, y: 0, z: 0 },
        fov: 45,
        updateProjectionMatrix: vi.fn(),
      },
      controls: {
        target: { set: vi.fn(), x: 0, y: 0, z: 0 },
        update: vi.fn(),
      },
    }),
    useRenderLoop: () => ({ start: vi.fn(), stop: vi.fn() }),
    loadTwinModel: (url: string, opts?: unknown) => loadTwinModelSpy(url, opts),
    disposeSceneGraph: (root: unknown) => disposeSceneGraphSpy(root),
    disposeScene: (scene: unknown) => disposeSceneSpy(scene),
    frameObject: vi.fn(),
    inspectModelStructure: () => ({
      nodeNames: [],
      meshCount: 0,
      animationClips: [],
    }),
    SinglePluginPreviewHost: class {
      mount = singleMountSpy
      clear = singleClearSpy
      dispose = singleDisposeSpy
      setCoordTransform = vi.fn()
      applyVariables = vi.fn()
      applyConfig = vi.fn()
      update = vi.fn()
    },
    ModelEffectHost: class {
      loadFromDefinition = modelLoadSpy
      clear = modelClearSpy
      dispose = modelDisposeSpy
      setCoordTransform = vi.fn()
      updateLive = vi.fn()
      update = vi.fn()
    },
  }
})

import EffectWorkspaceStage from '@/pages/Assets/components/EffectWorkspaceStage.vue'
import { resolveStageModelRoot } from '@/pages/Assets/scripts/workspaceStageHelpers'

/**
 * 构造测试用模型根节点替身。
 * @param name 根节点名称
 */
function makeFakeRoot(name: string): FakeRoot {
  return { name, removeFromParent: vi.fn() }
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
})

/** 验证舞台模型加载中止与卸载防护行为。 */
describe('舞台模型加载中止与卸载防护', () => {
  /** 验证请求完成前中止会释放已解析图元并返回空值。 */
  it('resolveStageModelRoot 在请求完成前中止时释放已解析的图元并返回 null', async () => {
    const controller = new AbortController()
    const fakeRoot = makeFakeRoot('aborted-chiller')
    let resolveLoad: ((asset: { root: FakeRoot }) => void) | undefined
    loadTwinModelSpy.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLoad = resolve
        }),
    )

    const pending = resolveStageModelRoot(
      '/assets/chiller.glb',
      undefined,
      controller.signal,
    )
    controller.abort()
    resolveLoad?.({ root: fakeRoot })

    expect(await pending).toBeNull()
    expect(disposeSceneGraphSpy).toHaveBeenCalledWith(fakeRoot)
  })

  /** 验证卸载后晚到的模型会立即释放且不挂载插件宿主。 */
  it('组件卸载后晚到的舞台模型不会挂进已销毁场景，也不会挂载插件宿主', async () => {
    const fakeRoot = makeFakeRoot('late-chiller')
    let resolveLoad: ((asset: { root: FakeRoot }) => void) | undefined
    loadTwinModelSpy.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLoad = resolve
        }),
    )

    const wrapper = mount(EffectWorkspaceStage, {
      props: {
        mode: 'single',
        modelUrl: '/assets/slow.glb',
        spec: {
          key: 'p1',
          label: '测试插件',
          pluginId: 'id-1',
          pluginSlug: 'builtin.test',
          pluginVersion: '1.0.0',
          defaultEnabled: true,
          runtime: 'declarative',
          entryFile: '',
          source: 'builtin',
          checksum: 'abc',
          files: [],
          config: {},
        },
        config: {},
        variables: {},
      },
    })
    await flushPromises()
    expect(loadTwinModelSpy).toHaveBeenCalledTimes(1)

    wrapper.unmount()
    resolveLoad?.({ root: fakeRoot })
    await flushPromises()

    expect(disposeSceneGraphSpy).toHaveBeenCalledWith(fakeRoot)
    expect(sceneModelRootAddSpy).not.toHaveBeenCalled()
    expect(singleMountSpy).not.toHaveBeenCalled()
    expect(modelLoadSpy).not.toHaveBeenCalled()
  })
})
