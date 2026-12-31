/**
 * @fileoverview 特效插件与工作台边界场景探测用例，覆盖资源释放、就地更新、版本匹配、脏态守卫与筛选参数保持。
 */
import type {
  EffectPlugin,
  EffectPluginDetail,
  EffectPluginVersion,
} from '@dt/contracts'
import type * as ThreeCore from '@dt/three-core'
import {
  createHeadlessRenderer,
  type HeadlessRenderer,
} from '@dt/three-core/testing'
import { DtButton, DtInput, DtModal } from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'

import type * as AssetsApi from '@/api/assets'
import type { Asset } from '@/api/assets'
import type * as EffectPluginsApi from '@/api/effectPlugins'
import EffectPluginCatalog from '@/pages/Assets/components/EffectPluginCatalog.vue'
import EffectPluginCover from '@/pages/Assets/components/EffectPluginCover.vue'
import EffectPluginStudioDialog from '@/pages/Assets/components/EffectPluginStudioDialog.vue'
import EffectWorkspaceDialog from '@/pages/Assets/components/EffectWorkspaceDialog.vue'
import EffectWorkspacePinnedBar from '@/pages/Assets/components/EffectWorkspacePinnedBar.vue'
import EffectWorkspaceStage from '@/pages/Assets/components/EffectWorkspaceStage.vue'
import ModelEffectStudioDialog from '@/pages/Assets/components/ModelEffectStudioDialog.vue'
import { useAssetFilters } from '@/pages/Assets/scripts/useAssetFilters'
import { useEffectPluginCatalog } from '@/pages/Assets/scripts/useEffectPluginCatalog'
import { useModelSlotManager } from '@/pages/Assets/scripts/useModelSlotManager'

const uiMocks = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  confirmAsk: vi.fn(),
}))

const apiMocks = vi.hoisted(() => ({
  listAssets: vi.fn<typeof AssetsApi.listAssets>(),
  createModelEffect: vi.fn<typeof AssetsApi.createModelEffect>(),
  updateModelEffect: vi.fn<typeof AssetsApi.updateModelEffect>(),
  getModelEffectDefinition: vi.fn<typeof AssetsApi.getModelEffectDefinition>(),
  listEffectPlugins: vi.fn<typeof EffectPluginsApi.listEffectPlugins>(),
  getEffectPlugin: vi.fn<typeof EffectPluginsApi.getEffectPlugin>(),
  fetchEffectPluginProtectedImage:
    vi.fn<typeof EffectPluginsApi.fetchEffectPluginProtectedImage>(),
}))

const threeSeam = vi.hoisted(() => ({
  createWebGLRenderer: vi.fn(),
  loadTwinModel: vi.fn(),
  previewMount: vi.fn<(...args: unknown[]) => Promise<void>>(),
  previewUpdateConfig: vi.fn<(...args: unknown[]) => Promise<void>>(),
  previewSetCoordTransform: vi.fn(),
  previewSetVariables: vi.fn(),
  previewUpdate: vi.fn(),
  previewClear: vi.fn(),
  previewDispose: vi.fn(),
  modelLoadFromDefinition: vi.fn<(...args: unknown[]) => Promise<void>>(),
  modelSetCoordTransform: vi.fn(),
  modelApplySlotConfig: vi.fn<(...args: unknown[]) => boolean>(),
  modelSetSlotVisible: vi.fn<(...args: unknown[]) => boolean>(),
  modelSetValues: vi.fn(),
  modelUpdate: vi.fn(),
  modelClear: vi.fn(),
  modelDispose: vi.fn(),
}))

vi.mock('@dt/ui', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useToast: () => ({
    success: uiMocks.toastSuccess,
    error: uiMocks.toastError,
    info: vi.fn(),
  }),
  useConfirm: () => ({ ask: uiMocks.confirmAsk }),
}))

vi.mock('@/api/assets', async (importOriginal) => ({
  ...(await importOriginal<typeof AssetsApi>()),
  listAssets: apiMocks.listAssets,
  createModelEffect: apiMocks.createModelEffect,
  updateModelEffect: apiMocks.updateModelEffect,
  getModelEffectDefinition: apiMocks.getModelEffectDefinition,
}))

vi.mock('@/api/effectPlugins', async (importOriginal) => ({
  ...(await importOriginal<typeof EffectPluginsApi>()),
  listEffectPlugins: apiMocks.listEffectPlugins,
  getEffectPlugin: apiMocks.getEffectPlugin,
}))

vi.mock('@dt/three-core', async (importOriginal) => {
  const actual = await importOriginal<typeof ThreeCore>()
  /** 测试用单插件预览宿主替身。 */
  class MockSinglePluginPreviewHost {
    /**
     * 挂载单插件预览实例。
     * @param args 挂载参数列表
     */
    mount(...args: unknown[]): Promise<void> {
      return threeSeam.previewMount(...args)
    }
    /**
     * 更新当前插件配置。
     * @param cfg 插件配置参数
     */
    updateConfig(cfg: Readonly<Record<string, unknown>>): Promise<void> {
      return threeSeam.previewUpdateConfig(cfg)
    }
    /**
     * 设置预览坐标变换。
     * @param ct 坐标变换参数
     */
    setCoordTransform(ct: ThreeCore.StageCoordTransform): void {
      threeSeam.previewSetCoordTransform(ct)
    }
    /**
     * 同步预览模拟变量。
     * @param vars 变量键值表
     */
    setVariables(vars: Readonly<Record<string, number>>): void {
      threeSeam.previewSetVariables(vars)
    }
    /**
     * 推进预览帧更新。
     * @param deltaS 帧间隔秒数
     */
    update(deltaS: number): void {
      threeSeam.previewUpdate(deltaS)
    }
    /** 清空当前预览内容。 */
    clear(): void {
      threeSeam.previewClear()
    }
    /** 释放预览宿主资源。 */
    dispose(): void {
      threeSeam.previewDispose()
    }
  }
  /** 测试用模型特效宿主替身。 */
  class MockModelEffectHost {
    /**
     * 从特效定义加载模型特效。
     * @param args 加载参数列表
     */
    loadFromDefinition(...args: unknown[]): Promise<void> {
      return threeSeam.modelLoadFromDefinition(...args)
    }
    /**
     * 设置模型特效坐标变换。
     * @param ct 坐标变换参数
     */
    setCoordTransform(ct: ThreeCore.StageCoordTransform): void {
      threeSeam.modelSetCoordTransform(ct)
    }
    /**
     * 就地应用指定槽位的配置。
     * @param slotKey 槽位标识
     * @param config 槽位配置对象
     */
    applySlotConfig(
      slotKey: string,
      config: Readonly<Record<string, unknown>>,
    ): boolean {
      return threeSeam.modelApplySlotConfig(slotKey, config)
    }
    /**
     * 切换指定槽位的显示状态。
     * @param slotKey 槽位标识
     * @param visible 是否可见
     */
    setSlotVisible(slotKey: string, visible: boolean): boolean {
      return threeSeam.modelSetSlotVisible(slotKey, visible)
    }
    /**
     * 更新模型特效运行变量值。
     * @param args 变量更新参数列表
     */
    setValues(...args: unknown[]): void {
      threeSeam.modelSetValues(...args)
    }
    /**
     * 推进模型特效帧更新。
     * @param deltaS 帧间隔秒数
     */
    update(deltaS: number): void {
      threeSeam.modelUpdate(deltaS)
    }
    /** 清空当前模型特效内容。 */
    clear(): void {
      threeSeam.modelClear()
    }
    /** 释放模型特效宿主资源。 */
    dispose(): void {
      threeSeam.modelDispose()
    }
  }
  return {
    ...actual,
    createWebGLRenderer: threeSeam.createWebGLRenderer,
    loadTwinModel: threeSeam.loadTwinModel,
    SinglePluginPreviewHost: MockSinglePluginPreviewHost,
    ModelEffectHost: MockModelEffectHost,
    useRenderLoop: () => ({ start: vi.fn(), stop: vi.fn() }),
  }
})

// 示例模型素材
const SAMPLE_ASSET: Asset = {
  id: '0192f0aa-0000-7000-8000-000000000001',
  ref: 'asset:0192f0aa-0000-7000-8000-000000000001',
  kind: 'model',
  name: '冷水机组.glb',
  contentType: 'model/gltf-binary',
  sizeBytes: 4096,
  checksum: 'chk-1',
  createdAt: '2026-12-16T00:00:00Z',
  createdBy: 'admin',
  variants: [],
}

/**
 * 构造示例特效插件版本数据。
 * @param overrides 需要覆盖的版本字段
 */
function makeVersion(
  overrides: Partial<EffectPluginVersion> = {},
): EffectPluginVersion {
  return {
    id: 'v-1',
    pluginId: 'p-1',
    version: '1.0.0',
    apiVersion: 1,
    runtime: 'shader',
    status: 'published',
    entryFile: 'shader-v1.json',
    packageSizeBytes: 1024,
    checksum: 'sha-1',
    manifest: {
      entry: 'shader-v1.json',
      variables: [],
      configSchema: {
        groups: [],
        fields: [
          {
            key: 'legacyField',
            label: '旧版专属参数',
            type: 'string',
            default: 'v1',
          },
        ],
      },
      presets: [],
    },
    files: [],
    releaseNotes: '',
    publicBaseUrl: '/oss/effect-plugins/p-1/1.0.0',
    referenceCount: 0,
    publishedAt: '2026-12-16T00:00:00Z',
    createdAt: '2026-12-16T00:00:00Z',
    updatedAt: '2026-12-16T00:00:00Z',
    createdBy: 'admin',
    ...overrides,
  }
}

/**
 * 构造示例特效插件记录。
 * @param overrides 需要覆盖的插件字段
 */
function makePlugin(overrides: Partial<EffectPlugin> = {}): EffectPlugin {
  return {
    id: 'p-1',
    slug: 'industrial.tank-level',
    name: '储罐液位',
    description: '三维液位着色器',
    category: 'fluid',
    source: 'uploaded',
    runtime: 'shader',
    status: 'published',
    latestVersion: '1.0.0',
    tags: [],
    thumbnailUrl: '',
    referenceCount: 0,
    latestManifest: makeVersion().manifest,
    createdAt: '2026-12-16T00:00:00Z',
    updatedAt: '2026-12-16T00:00:00Z',
    createdBy: 'admin',
    ...overrides,
  }
}

let renderer: HeadlessRenderer

beforeEach(() => {
  setActivePinia(createPinia())
  renderer = createHeadlessRenderer()
  threeSeam.createWebGLRenderer.mockReturnValue(renderer)
  threeSeam.loadTwinModel.mockReset()
  threeSeam.previewMount.mockResolvedValue(undefined)
  threeSeam.previewUpdateConfig.mockResolvedValue(undefined)
  threeSeam.previewSetCoordTransform.mockReset()
  threeSeam.modelLoadFromDefinition.mockResolvedValue(undefined)
  threeSeam.modelSetCoordTransform.mockReset()
  threeSeam.modelApplySlotConfig.mockReturnValue(true)
  threeSeam.modelSetSlotVisible.mockReturnValue(true)
})

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
  vi.restoreAllMocks()
})

/** 验证特效插件与工作台的边界条件与异常防护行为。 */
describe('Gate 2 Challenger Probes', () => {
  /** 验证受保护封面快速切换与卸载时正确回收对象 URL。 */
  it('Probe 1: EffectPluginCover 快速切换受保护封面并卸载时不会泄漏 blob URL', async () => {
    let seq = 0
    const createdUrls: string[] = []
    const revokedUrls: string[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const url = `blob:probe-${++seq}`
      createdUrls.push(url)
      return url
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => {
      revokedUrls.push(url)
    })

    const fetchMock = vi.spyOn(globalThis, 'fetch')
    /** 拒绝首次封面请求的回调。 */
    let rejectFirst: (err: unknown) => void = () => undefined
    /** 完成第二次封面请求的回调。 */
    let resolveSecond: (res: Response) => void = () => undefined
    fetchMock
      .mockImplementationOnce(
        (_input, init) =>
          new Promise<Response>((_resolve, reject) => {
            rejectFirst = reject
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError')),
            )
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveSecond = resolve
          }),
      )

    const wrapper = mount(EffectPluginCover, {
      props: {
        plugin: makePlugin({
          thumbnailUrl:
            '/api/v1/platform/effect-plugins/p-1/versions/1.0.0/files/a.png',
        }),
      },
    })

    await wrapper.setProps({
      plugin: makePlugin({
        thumbnailUrl:
          '/api/v1/platform/effect-plugins/p-1/versions/1.0.0/files/b.png',
      }),
    })
    resolveSecond(
      new Response(new Blob(['webp'], { type: 'image/webp' }), { status: 200 }),
    )
    await flushPromises()
    expect(wrapper.get('img').attributes('src')).toBe('blob:probe-1')

    await wrapper.setProps({
      plugin: makePlugin({
        thumbnailUrl: '/oss/effect-plugins/p-1/cover.webp',
      }),
    })
    expect(revokedUrls).toEqual(['blob:probe-1'])

    fetchMock.mockResolvedValueOnce(
      new Response(new Blob(['png'], { type: 'image/png' }), { status: 200 }),
    )
    await wrapper.setProps({
      plugin: makePlugin({
        thumbnailUrl:
          '/api/v1/platform/effect-plugins/p-1/versions/1.0.0/files/c.png',
      }),
    })
    await flushPromises()
    wrapper.unmount()
    expect(revokedUrls).toEqual(createdUrls)
    expect(rejectFirst).toBeTypeOf('function')
  })

  /** 验证连续删除槽位与卸载时正确重置并清理撤回定时器。 */
  it('Probe 2: useModelSlotManager 连续快速删除与卸载时清理 5s 撤回定时器', () => {
    vi.useFakeTimers()
    const pluginA = makePlugin({ id: 'p-1', slug: 'slug.a', name: '特效A' })
    const pluginB = makePlugin({ id: 'p-2', slug: 'slug.b', name: '特效B' })
    apiMocks.getEffectPlugin.mockResolvedValue({ ...pluginA, versions: [] })

    let mgr!: ReturnType<typeof useModelSlotManager>
    const Host = defineComponent({
      /** 初始化槽位管理器实例。 */
      setup() {
        mgr = useModelSlotManager({
          onStructuralChange: vi.fn(),
          onSlotConfigChange: vi.fn(),
          onSlotVisibilityChange: vi.fn(),
          onVariablesSync: vi.fn(),
        })
        return () => null
      },
    })
    const wrapper = mount(Host)
    mgr.pluginsCatalog.value = [pluginA, pluginB]
    mgr.resetSlots(
      [
        {
          key: 's1',
          label: '特效A-改名',
          pluginId: 'p-1',
          pluginSlug: 'slug.a',
          pluginVersion: '1.0.0',
          defaultEnabled: true,
          config: {},
        },
        {
          key: 's2',
          label: '特效B-改名',
          pluginId: 'p-2',
          pluginSlug: 'slug.b',
          pluginVersion: '1.0.0',
          defaultEnabled: true,
          config: {},
        },
      ],
      { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
      true,
    )

    mgr.removeSlot('s1')
    expect(mgr.undoEntry.value?.slot.key).toBe('s1')
    vi.advanceTimersByTime(3000)
    mgr.removeSlot('s2')
    expect(mgr.undoEntry.value?.slot.key).toBe('s2')

    vi.advanceTimersByTime(2500)
    expect(mgr.undoEntry.value?.slot.key).toBe('s2')

    wrapper.unmount()
    expect(mgr.undoEntry.value).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  /** 验证关闭辅助线与卸载舞台时释放几何与材质资源。 */
  it('Probe 3: EffectWorkspaceStage 坐标轴与包围盒辅助线关闭及卸载时释放 GPU geometry/material', async () => {
    const core = await import('@dt/three-core')
    const geomDispose = vi.spyOn(
      core.SAFE_THREE_API.BufferGeometry.prototype,
      'dispose',
    )
    const matDispose = vi.spyOn(
      core.SAFE_THREE_API.LineBasicMaterial.prototype,
      'dispose',
    )
    threeSeam.loadTwinModel.mockResolvedValue({
      root: core.buildPreviewStageModel('box', [2, 2, 2]),
      clips: [],
    })

    const wrapper = mount(EffectWorkspaceStage, {
      props: {
        mode: 'single',
        modelUrl: '/oss/models/a1/original',
        variables: {},
      },
    })
    await flushPromises()

    geomDispose.mockClear()
    matDispose.mockClear()

    /** 查找坐标轴切换按钮组件。 */
    const axesBtn = () =>
      wrapper
        .findAllComponents(DtButton)
        .find((b) => b.text().trim() === '坐标轴')
    await axesBtn()?.trigger('click')
    await axesBtn()?.trigger('click')
    expect(geomDispose).toHaveBeenCalled()
    expect(matDispose).toHaveBeenCalled()

    geomDispose.mockClear()
    matDispose.mockClear()

    await axesBtn()?.trigger('click')
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().trim() === '包围盒')
      ?.trigger('click')
    geomDispose.mockClear()
    matDispose.mockClear()
    wrapper.unmount()
    expect(geomDispose.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(matDispose.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  /** 验证修改方案信息不重载特效且空间变换采用就地更新。 */
  it('Probe 4: useModelEffectWorkspace 修改方案名称与说明不重挂载且空间变换走就地更新', async () => {
    const plugin = makePlugin()
    apiMocks.listEffectPlugins.mockResolvedValue({
      items: [plugin],
      page: 1,
      size: 200,
      total: 1,
      esmEnabled: true,
    })
    apiMocks.getEffectPlugin.mockResolvedValue({
      ...plugin,
      versions: [makeVersion()],
    })
    const core = await import('@dt/three-core')
    threeSeam.loadTwinModel.mockResolvedValue({
      root: core.buildPreviewStageModel('box', [2, 2, 2]),
      clips: [],
    })
    apiMocks.getModelEffectDefinition.mockResolvedValueOnce({
      schemaVersion: 2,
      coordTransform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
      plugins: [
        {
          key: 's1',
          label: '储罐液位',
          pluginId: plugin.id,
          pluginSlug: plugin.slug,
          pluginVersion: '1.0.0',
          defaultEnabled: true,
          config: {},
        },
      ],
    })
    const wrapper = mount(ModelEffectStudioDialog, {
      props: {
        modelValue: true,
        asset: SAMPLE_ASSET,
        effect: {
          id: 'efx-1',
          assetId: SAMPLE_ASSET.id,
          name: '原方案',
          description: '原说明',
          schemaVersion: 2,
          sizeBytes: 100,
          checksum: 'sum',
          createdAt: '2026-12-16T00:00:00Z',
          updatedAt: '2026-12-16T00:00:00Z',
          createdBy: 'admin',
          manifest: {
            variables: [],
            themes: [],
            layers: [],
            hasXray: false,
            cameraPresets: [],
            scenarios: [],
          },
        },
      },
      attachTo: document.body,
    })
    expect(EffectWorkspaceDialog).toBeDefined()
    await flushPromises()
    await flushPromises()
    expect(threeSeam.modelLoadFromDefinition).toHaveBeenCalledTimes(1)

    wrapper
      .findComponent(EffectWorkspacePinnedBar)
      .vm.$emit('update:schemeName', '新方案名')
    const descInput = wrapper
      .findAllComponents(DtInput)
      .find((i) => i.props('label') === '方案说明（可选）')
    descInput?.vm.$emit('update:modelValue', '新方案说明')
    expect(EffectWorkspaceDialog).toBeDefined()
    await flushPromises()
    await flushPromises()
    expect(threeSeam.modelLoadFromDefinition).toHaveBeenCalledTimes(1)

    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().trim() === '一键贴合模型')
      ?.trigger('click')
    expect(threeSeam.modelSetCoordTransform).toHaveBeenCalled()
    expect(threeSeam.modelLoadFromDefinition).toHaveBeenCalledTimes(1)

    uiMocks.confirmAsk.mockResolvedValueOnce(false)
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().trim() === '取消')
      ?.trigger('click')
    await flushPromises()
    expect(uiMocks.confirmAsk).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    wrapper.unmount()
  })

  /** 验证旧版本槽位在详情返回后匹配对应历史版本清单与运行配置。 */
  it('Probe 5: 旧版本槽位（v1.0.0 vs latest v2.0.0）异步水合后 3D 定义与运行态是否匹配 v1.0.0', async () => {
    const v1 = makeVersion({
      version: '1.0.0',
      runtime: 'shader',
      entryFile: 'shader-v1.json',
      manifest: {
        entry: 'shader-v1.json',
        variables: [
          {
            key: 'v1_temp',
            label: '旧版温度',
            unit: 'C',
            kind: 'number',
            defaultValue: 20,
            min: 0,
            max: 100,
            step: 1,
            description: '',
            options: [],
          },
        ],
        configSchema: {
          groups: [],
          fields: [
            {
              key: 'legacyField',
              label: '旧版专属参数',
              type: 'string',
              default: 'v1',
            },
          ],
        },
      },
    })
    const v2 = makeVersion({
      version: '2.0.0',
      runtime: 'esm',
      entryFile: 'entry-v2.mjs',
      manifest: {
        entry: 'entry-v2.mjs',
        variables: [
          {
            key: 'v2_flow',
            label: '新版流量',
            unit: 'm3/h',
            kind: 'number',
            defaultValue: 50,
            min: 0,
            max: 200,
            step: 1,
            description: '',
            options: [],
          },
        ],
        configSchema: {
          groups: [],
          fields: [
            {
              key: 'newField',
              label: '新版参数',
              type: 'string',
              default: 'v2',
            },
          ],
        },
      },
    })
    const pluginA = makePlugin({
      id: 'p-ver',
      latestVersion: '2.0.0',
      runtime: 'esm',
      latestManifest: v2.manifest,
    })
    apiMocks.listEffectPlugins.mockResolvedValue({
      items: [pluginA],
      page: 1,
      size: 200,
      total: 1,
      esmEnabled: true,
    })
    /** 完成插件详情拉取的回调。 */
    let resolveDetail: (d: EffectPluginDetail) => void = () => undefined
    apiMocks.getEffectPlugin.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDetail = resolve
        }),
    )
    const core = await import('@dt/three-core')
    threeSeam.loadTwinModel.mockResolvedValue({
      root: core.buildPreviewStageModel('box', [2, 2, 2]),
      clips: [],
    })
    apiMocks.getModelEffectDefinition.mockResolvedValueOnce({
      schemaVersion: 2,
      coordTransform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
      plugins: [
        {
          key: 'tank_slot',
          label: '储罐液位',
          pluginId: pluginA.id,
          pluginSlug: pluginA.slug,
          pluginVersion: '1.0.0',
          defaultEnabled: true,
          config: { legacyField: 'custom-v1' },
        },
      ],
    })

    const wrapper = mount(ModelEffectStudioDialog, {
      props: {
        modelValue: true,
        asset: SAMPLE_ASSET,
        effect: {
          id: 'efx-ver',
          assetId: SAMPLE_ASSET.id,
          name: '版本锁定方案',
          description: '',
          schemaVersion: 2,
          sizeBytes: 100,
          checksum: 'sum',
          createdAt: '2026-12-16T00:00:00Z',
          updatedAt: '2026-12-16T00:00:00Z',
          createdBy: 'admin',
          manifest: {
            variables: [],
            themes: [],
            layers: [],
            hasXray: false,
            cameraPresets: [],
            scenarios: [],
          },
        },
      },
      attachTo: document.body,
    })
    await flushPromises()
    await flushPromises()

    resolveDetail({ ...pluginA, versions: [v1, v2] })
    await flushPromises()

    expect(document.body.textContent).toContain('旧版专属参数')

    const lastCall = threeSeam.modelLoadFromDefinition.mock.calls.at(-1)
    const defn = lastCall?.[1] as {
      plugins?: Array<{ runtime?: string; entryFile?: string }>
    }
    expect(defn.plugins?.[0]?.runtime).toBe('shader')
    expect(defn.plugins?.[0]?.entryFile).toBe('shader-v1.json')
    wrapper.unmount()
  })

  /** 验证单插件模式仅修改方案名称时关闭也会触发脏态确认。 */
  it('Probe 6: 仅修改方案名称时单插件模式关闭必须触发 confirm.ask 脏守卫', async () => {
    const plugin = makePlugin()
    apiMocks.getEffectPlugin.mockResolvedValue({
      ...plugin,
      versions: [makeVersion()],
    })
    apiMocks.listAssets.mockResolvedValue([SAMPLE_ASSET])
    const wrapper = mount(EffectPluginStudioDialog, {
      props: {
        modelValue: true,
        pluginId: 'p-1',
        canManagePlugins: true,
        canManageAssets: true,
      },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()
    await flushPromises()

    wrapper
      .findComponent(EffectWorkspacePinnedBar)
      .vm.$emit('update:schemeName', '只改了方案名')
    await flushPromises()

    uiMocks.confirmAsk.mockResolvedValueOnce(false)
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().trim() === '关闭')
      ?.trigger('click')
    await flushPromises()
    expect(uiMocks.confirmAsk).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()

    uiMocks.confirmAsk.mockResolvedValueOnce(true)
    wrapper.findComponent(DtModal).vm.$emit('update:modelValue', false)
    await flushPromises()
    expect(uiMocks.confirmAsk).toHaveBeenCalledTimes(2)
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]])
    wrapper.unmount()
  })

  /** 验证筛选状态切换时保留特效查询参数并清除无效模型标识。 */
  it('Probe 7: useAssetFilters 跨页签保留 effect_* 且切离 model 时清除 assetId', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/assets', name: 'assets', component: { template: '<div />' } },
      ],
    })
    await router.push({
      name: 'assets',
      query: {
        kind: 'model',
        assetId: 'm-123',
        effect_q: '风道',
        effect_status: 'published',
        effect_page: '3',
        effect_size: '24',
      },
    })
    const reload = vi.fn().mockResolvedValue(undefined)
    const keyword = ref('')
    let filters!: ReturnType<typeof useAssetFilters>
    const Host = defineComponent({
      /** 初始化素材筛选组合式函数。 */
      setup() {
        filters = useAssetFilters({ reload, keyword })
        return () => null
      },
    })
    const w = mount(Host, { global: { plugins: [router] } })
    await flushPromises()

    filters.selectKind('image')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({
      effect_q: '风道',
      effect_status: 'published',
      effect_page: '3',
      effect_size: '24',
    })

    filters.selectKind('effect-plugin')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({
      kind: 'effect-plugin',
      effect_q: '风道',
      effect_status: 'published',
      effect_page: '3',
      effect_size: '24',
    })
    w.unmount()
  })

  /** 验证初始槽位详情拉取未完成时新增槽位不会中断现有请求。 */
  it('Probe 8: useModelSlotManager 初始槽位水合未完成时新增槽位不应中止已有槽位详情拉取', async () => {
    const v1 = makeVersion({
      version: '1.0.0',
      manifest: {
        entry: 'v1.json',
        variables: [],
        configSchema: {
          groups: [],
          fields: [
            {
              key: 'legacyField',
              label: '旧版专属参数',
              type: 'string',
              default: 'v1',
            },
          ],
        },
      },
    })
    const v2 = makeVersion({
      version: '2.0.0',
      manifest: {
        entry: 'v2.json',
        variables: [],
        configSchema: {
          groups: [],
          fields: [
            {
              key: 'newField',
              label: '新版参数',
              type: 'string',
              default: 'v2',
            },
          ],
        },
      },
    })
    const pluginA = makePlugin({
      id: 'p-a',
      slug: 'slug.a',
      name: '特效A',
      latestVersion: '2.0.0',
      latestManifest: v2.manifest,
    })
    const pluginB = makePlugin({
      id: 'p-b',
      slug: 'slug.b',
      name: '特效B',
      latestVersion: '1.0.0',
    })
    apiMocks.getEffectPlugin.mockImplementation((id) =>
      Promise.resolve(
        id === 'p-a'
          ? { ...pluginA, versions: [v1, v2] }
          : { ...pluginB, versions: [makeVersion({ pluginId: 'p-b' })] },
      ),
    )

    let mgr!: ReturnType<typeof useModelSlotManager>
    const Host = defineComponent({
      /** 初始化槽位管理器用于并发新增场景。 */
      setup() {
        mgr = useModelSlotManager({
          onStructuralChange: vi.fn(),
          onSlotConfigChange: vi.fn(),
          onSlotVisibilityChange: vi.fn(),
          onVariablesSync: vi.fn(),
        })
        return () => null
      },
    })
    const wrapper = mount(Host)
    mgr.pluginsCatalog.value = [pluginA, pluginB]
    mgr.resetSlots(
      [
        {
          key: 's1',
          label: '特效A',
          pluginId: 'p-a',
          pluginSlug: 'slug.a',
          pluginVersion: '1.0.0',
          defaultEnabled: true,
          config: {},
        },
      ],
      { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
      true,
    )
    mgr.addPluginSlug.value = 'slug.b'
    mgr.addSelectedPlugin()
    await flushPromises()

    mgr.activeSlotKey.value = 's1'
    await flushPromises()
    expect(mgr.activeManifest.value?.configSchema?.fields[0]?.key).toBe(
      'legacyField',
    )
    wrapper.unmount()
  })

  /** 验证无路由环境下目录组件不产生告警且忽略非法查询参数。 */
  it('Probe 9: 无路由环境下 EffectPluginCatalog 与 useEffectPluginCatalog 零告警并安全忽略非法查询参数', async () => {
    const warnSpy = vi
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined)
    apiMocks.listEffectPlugins.mockResolvedValue({
      items: [],
      page: 1,
      size: 12,
      total: 0,
      esmEnabled: true,
    })
    const wrapper = mount(EffectPluginCatalog, {
      props: { canManagePlugins: false, canManageAssets: false },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()
    expect(warnSpy).not.toHaveBeenCalled()
    wrapper.unmount()

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/assets', name: 'assets', component: { template: '<div />' } },
      ],
    })
    await router.push({
      name: 'assets',
      query: {
        kind: 'effect-plugin',
        effect_category: 'invalid_cat',
        effect_source: 'unknown',
        effect_status: 'bogus',
        effect_page: '-3',
        effect_size: '999',
      },
    })
    let cat!: ReturnType<typeof useEffectPluginCatalog>
    const Host = defineComponent({
      /** 初始化特效插件目录筛选状态。 */
      setup() {
        cat = useEffectPluginCatalog()
        return () => null
      },
    })
    const hw = mount(Host, { global: { plugins: [router] } })
    expect(cat.category.value).toBe('')
    expect(cat.source.value).toBe('')
    expect(cat.status.value).toBe('')
    expect(cat.page.value).toBe(1)
    expect(cat.size.value).toBe(12)
    expect(warnSpy).not.toHaveBeenCalled()
    hw.unmount()
  })

  /** 验证重置槽位与卸载时中止在途详情请求并丢弃过期结果。 */
  it('Probe 10: useModelSlotManager resetSlots 与 unmount 中止在途水合且不写入过期详情', async () => {
    const pluginA = makePlugin({ id: 'p-a', slug: 'slug.a', name: '特效A' })
    const pluginB = makePlugin({ id: 'p-b', slug: 'slug.b', name: '特效B' })
    const abortedSignals: boolean[] = []
    /** 完成首个插件详情拉取的回调。 */
    let resolveA: (d: EffectPluginDetail) => void = () => undefined

    apiMocks.getEffectPlugin.mockImplementation((id, signal) => {
      if (id === 'p-a') {
        signal?.addEventListener('abort', () => abortedSignals.push(true))
        return new Promise((resolve) => {
          resolveA = resolve
        })
      }
      return Promise.resolve({
        ...pluginB,
        versions: [makeVersion({ pluginId: 'p-b' })],
      })
    })

    let mgr!: ReturnType<typeof useModelSlotManager>
    const Host = defineComponent({
      /** 初始化槽位管理器用于请求中止测试。 */
      setup() {
        mgr = useModelSlotManager({
          onStructuralChange: vi.fn(),
          onSlotConfigChange: vi.fn(),
          onSlotVisibilityChange: vi.fn(),
          onVariablesSync: vi.fn(),
        })
        return () => null
      },
    })
    const wrapper = mount(Host)
    mgr.pluginsCatalog.value = [pluginA, pluginB]

    mgr.resetSlots(
      [
        {
          key: 's1',
          label: '特效A',
          pluginId: 'p-a',
          pluginSlug: 'slug.a',
          pluginVersion: '1.0.0',
          defaultEnabled: true,
          config: {},
        },
      ],
      { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
      true,
    )
    mgr.resetSlots(
      [
        {
          key: 's2',
          label: '特效B',
          pluginId: 'p-b',
          pluginSlug: 'slug.b',
          pluginVersion: '1.0.0',
          defaultEnabled: true,
          config: {},
        },
      ],
      { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
      true,
    )
    await flushPromises()

    expect(abortedSignals).toEqual([true])
    expect(mgr.pluginDetailsById.value.has('p-b')).toBe(true)

    resolveA({ ...pluginA, versions: [makeVersion({ pluginId: 'p-a' })] })
    await flushPromises()
    expect(mgr.pluginDetailsById.value.has('p-a')).toBe(false)

    mgr.resetSlots(
      [
        {
          key: 's1',
          label: '特效A',
          pluginId: 'p-a',
          pluginSlug: 'slug.a',
          pluginVersion: '1.0.0',
          defaultEnabled: true,
          config: {},
        },
      ],
      { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
      true,
    )
    wrapper.unmount()
    expect(abortedSignals).toEqual([true, true])
    resolveA({ ...pluginA, versions: [makeVersion({ pluginId: 'p-a' })] })
    await flushPromises()
    expect(mgr.pluginDetailsById.value.has('p-a')).toBe(false)
  })
})
