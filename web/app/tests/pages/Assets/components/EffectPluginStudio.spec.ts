/** @fileoverview 特效插件试演舞台、配置台弹窗、槽位面板与模型特效编排台组件单测。 */
import type {
  EffectPlugin,
  EffectPluginDetail,
  EffectPluginVersion,
  ModelEffect,
  ModelEffectVariable,
} from '@dt/contracts'
import type * as ThreeCore from '@dt/three-core'
import type {
  EffectPluginDiagnostic,
  EffectPluginInstanceSpec,
} from '@dt/three-core'
import {
  createHeadlessRenderer,
  type HeadlessRenderer,
} from '@dt/three-core/testing'
import {
  DtButton,
  DtDisclosure,
  DtNumberInput,
  DtSegmented,
  DtSelect,
  DtSwitch,
} from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as AssetsApi from '@/api/assets'
import type { Asset } from '@/api/assets'
import type * as EffectPluginsApi from '@/api/effectPlugins'
import EffectConfigForm from '@/pages/Assets/components/EffectConfigForm.vue'
import EffectPluginMetaPanel from '@/pages/Assets/components/EffectPluginMetaPanel.vue'
import EffectPluginSimBar from '@/pages/Assets/components/EffectPluginSimBar.vue'
import EffectPluginStage from '@/pages/Assets/components/EffectPluginStage.vue'
import EffectPluginStudioDialog from '@/pages/Assets/components/EffectPluginStudioDialog.vue'
import EffectWorkspaceDialog from '@/pages/Assets/components/EffectWorkspaceDialog.vue'
import EffectWorkspacePinnedBar from '@/pages/Assets/components/EffectWorkspacePinnedBar.vue'
import EffectWorkspaceStage from '@/pages/Assets/components/EffectWorkspaceStage.vue'
import ModelEffectSlotsPanel from '@/pages/Assets/components/ModelEffectSlotsPanel.vue'
import ModelEffectStudioDialog from '@/pages/Assets/components/ModelEffectStudioDialog.vue'
import { buildModelEffectSlotSummaries } from '@/pages/Assets/scripts/effectPluginHelpers'
import {
  defaultCoordTransform,
  isPluginSlotModified,
  renamePluginSlot,
  reorderPluginSlots,
  resolvePluginVersionManifest,
  resolvePluginVersionMeta,
  type DraftPluginSlot,
} from '@/pages/Assets/scripts/modelEffectComposer'
import { useAuthStore } from '@/stores/auth'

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
  publishEffectPluginVersion:
    vi.fn<typeof EffectPluginsApi.publishEffectPluginVersion>(),
  deprecateEffectPluginVersion:
    vi.fn<typeof EffectPluginsApi.deprecateEffectPluginVersion>(),
  disableEffectPluginVersion:
    vi.fn<typeof EffectPluginsApi.disableEffectPluginVersion>(),
  deleteEffectPluginVersion:
    vi.fn<typeof EffectPluginsApi.deleteEffectPluginVersion>(),
  deleteEffectPlugin: vi.fn<typeof EffectPluginsApi.deleteEffectPlugin>(),
  uploadEffectPluginThumbnail:
    vi.fn<typeof EffectPluginsApi.uploadEffectPluginThumbnail>(),
}))

/** 测试用渲染循环回调选项。 */
interface RenderLoopOptions {
  core: () => ThreeCore.SceneCore | null
  element: () => HTMLElement | null
  onFrame?: (deltaS: number) => void
}

const threeSeam = vi.hoisted(() => ({
  createWebGLRenderer: vi.fn(),
  loadTwinModel: vi.fn(),
  frameObject: vi.fn(),
  captureSnapshotDataUrl: vi.fn(),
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
  onDiagnostic: null as ((diag: EffectPluginDiagnostic) => void) | null,
  onFrame: null as ((deltaS: number) => void) | null,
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
  publishEffectPluginVersion: apiMocks.publishEffectPluginVersion,
  deprecateEffectPluginVersion: apiMocks.deprecateEffectPluginVersion,
  disableEffectPluginVersion: apiMocks.disableEffectPluginVersion,
  deleteEffectPluginVersion: apiMocks.deleteEffectPluginVersion,
  deleteEffectPlugin: apiMocks.deleteEffectPlugin,
  uploadEffectPluginThumbnail: apiMocks.uploadEffectPluginThumbnail,
}))

vi.mock('@dt/three-core', async (importOriginal) => {
  const actual = await importOriginal<typeof ThreeCore>()
  /** 测试用单插件预览宿主替身。 */
  class MockSinglePluginPreviewHost {
    /**
     * 构造预览宿主替身并记录诊断回调。
     * @param onDiagnostic 诊断状态回调
     */
    constructor(onDiagnostic?: (diag: EffectPluginDiagnostic) => void) {
      threeSeam.onDiagnostic = onDiagnostic ?? null
    }
    /**
     * 挂载单插件预览实例。
     * @param args 挂载参数列表
     */
    mount(...args: unknown[]): Promise<void> {
      return threeSeam.previewMount(...args)
    }
    /**
     * 更新当前插件配置。
     * @param cfg 插件配置对象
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
    captureSnapshotDataUrl: threeSeam.captureSnapshotDataUrl,
    frameObject: (...args: Parameters<typeof actual.frameObject>) => {
      threeSeam.frameObject(...args)
      return actual.frameObject(...args)
    },
    SinglePluginPreviewHost: MockSinglePluginPreviewHost,
    ModelEffectHost: MockModelEffectHost,
    useRenderLoop: (opts: RenderLoopOptions) => ({
      start: () => {
        opts.core()
        opts.element()
        threeSeam.onFrame = opts.onFrame ?? null
      },
      stop: vi.fn(),
    }),
  }
})

// 示例三维模型素材
const SAMPLE_ASSET: Asset = {
  id: '0192f0aa-0000-7000-8000-000000000001',
  ref: 'asset:0192f0aa-0000-7000-8000-000000000001',
  kind: 'model',
  name: '空调机组1.glb',
  contentType: 'model/gltf-binary',
  sizeBytes: 4096,
  checksum: 'chk-1',
  createdAt: '2026-12-16T00:00:00Z',
  createdBy: 'admin',
  variants: [],
}

// 示例数值模拟变量
const SAMPLE_VAR: ModelEffectVariable = {
  key: 'level',
  label: '液位',
  unit: '%',
  kind: 'number',
  defaultValue: 60,
  min: 0,
  max: 100,
  step: 1,
  description: '',
  options: [],
}

/**
 * 构造示例特效插件版本记录。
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
    entryFile: 'shader.json',
    packageSizeBytes: 1024,
    checksum: 'sha-1',
    manifest: {
      entry: 'shader.json',
      variables: [SAMPLE_VAR],
      configSchema: {
        groups: [],
        fields: [
          { key: 'color', label: '颜色', type: 'color', default: '#00e5ff' },
        ],
      },
      presets: [
        {
          key: 'high',
          label: '高液位',
          description: '',
          config: { color: '#ff3355' },
          variableValues: { level: 90 },
        },
        {
          key: 'colorOnly',
          label: '仅配色',
          description: '',
          config: { color: '#00ff88' },
        },
      ],
    },
    files: [
      {
        path: 'shader.json',
        sizeBytes: 256,
        contentType: 'application/json',
        sha256: 'deadbeef',
      },
    ],
    releaseNotes: '初版',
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

/**
 * 构造示例特效插件详情记录。
 * @param versions 插件版本列表
 * @param overrides 需要覆盖的详情字段
 */
function makeDetail(
  versions: EffectPluginVersion[] = [makeVersion()],
  overrides: Partial<EffectPluginDetail> = {},
): EffectPluginDetail {
  return {
    ...makePlugin(),
    versions,
    ...overrides,
  }
}

/**
 * 构造示例插件运行实例配置。
 * @param overrides 需要覆盖的实例字段
 */
function makeSpec(
  overrides: Partial<EffectPluginInstanceSpec> = {},
): EffectPluginInstanceSpec {
  return {
    key: 'preview_instance',
    label: '储罐液位',
    pluginId: 'p-1',
    pluginSlug: 'industrial.tank-level',
    pluginVersion: '1.0.0',
    runtime: 'shader',
    entryFile: 'shader.json',
    checksum: 'sha-1',
    source: 'uploaded',
    defaultEnabled: true,
    config: { color: '#00e5ff' },
    files: [],
    ...overrides,
  }
}

/**
 * 构造示例模型特效方案记录。
 * @param overrides 需要覆盖的方案字段
 */
function makeModelEffect(overrides: Partial<ModelEffect> = {}): ModelEffect {
  return {
    id: 'efx-1',
    assetId: SAMPLE_ASSET.id,
    name: '空调组合方案',
    description: '测试说明',
    schemaVersion: 2,
    sizeBytes: 512,
    checksum: 'sum-1',
    createdAt: '2026-12-16T00:00:00Z',
    updatedAt: '2026-12-16T00:00:00Z',
    createdBy: 'admin',
    manifest: {
      variables: [SAMPLE_VAR],
      themes: [],
      layers: [],
      hasXray: false,
      cameraPresets: [],
      scenarios: [],
    },
    ...overrides,
  }
}

/** 构造测试用基础几何舞台模型对象。 */
async function createRealModelStub() {
  const core = await import('@dt/three-core')
  return { root: core.buildPreviewStageModel('box', [2, 2, 2]), clips: [] }
}

let renderer: HeadlessRenderer

beforeEach(() => {
  setActivePinia(createPinia())
  renderer = createHeadlessRenderer()
  threeSeam.createWebGLRenderer.mockReturnValue(renderer)
  threeSeam.loadTwinModel.mockReset()
  threeSeam.frameObject.mockReset()
  threeSeam.captureSnapshotDataUrl.mockReset()
  threeSeam.captureSnapshotDataUrl.mockReturnValue(null)
  threeSeam.previewMount.mockResolvedValue(undefined)
  threeSeam.previewUpdateConfig.mockResolvedValue(undefined)
  threeSeam.previewSetCoordTransform.mockReset()
  threeSeam.previewSetVariables.mockReset()
  threeSeam.previewUpdate.mockReset()
  threeSeam.previewClear.mockReset()
  threeSeam.previewDispose.mockReset()
  threeSeam.modelLoadFromDefinition.mockResolvedValue(undefined)
  threeSeam.modelSetCoordTransform.mockReset()
  threeSeam.modelApplySlotConfig.mockReturnValue(true)
  threeSeam.modelSetSlotVisible.mockReturnValue(true)
  threeSeam.modelSetValues.mockReset()
  threeSeam.modelUpdate.mockReset()
  threeSeam.modelClear.mockReset()
  threeSeam.modelDispose.mockReset()
  threeSeam.onDiagnostic = null
  threeSeam.onFrame = null
})

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

/** 验证单插件三维试演舞台的渲染、鉴权、诊断与资源管理。 */
describe('EffectPluginStage', () => {
  /** 验证缺少 WebGL 环境时展示不可用提示且不挂载插件。 */
  it('无 WebGL 时展示环境不可用提示且不挂载插件', async () => {
    threeSeam.createWebGLRenderer.mockReturnValue(null)
    const wrapper = mount(EffectPluginStage, {
      props: {
        spec: makeSpec(),
        config: {},
        variables: {},
      },
    })
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('WebGL')
    expect(threeSeam.previewMount).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  /** 验证默认几何舞台的相机设置、鉴权挂载、防抖更新与诊断状态。 */
  it('默认几何舞台应用预览相机、携带鉴权头挂载草稿插件、响应配置防抖与诊断状态', async () => {
    vi.useFakeTimers()
    const auth = useAuthStore()
    auth.accessToken = 'jwt-token-1'

    const spec = makeSpec({
      baseUrl: '/api/v1/platform/effect-plugins/p-1/versions/1.0.0/files/',
    })
    const wrapper = mount(EffectPluginStage, {
      props: {
        spec,
        previewSpec: {
          stageGeometry: 'cylinder',
          stageSize: [2, 3, 2],
          camera: { position: [5, 4, 6], target: [0, 1, 0], fov: 45 },
        },
        config: { color: '#00e5ff' },
        variables: { level: 60 },
      },
    })
    await flushPromises()

    expect(threeSeam.frameObject).not.toHaveBeenCalled()
    expect(wrapper.emitted('coordTransform')?.at(-1)).toEqual([null])
    expect(wrapper.emitted('structure')).toHaveLength(1)
    expect(threeSeam.previewMount).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ config: { color: '#00e5ff' } }),
      { level: 60 },
      { Authorization: 'Bearer jwt-token-1' },
      undefined,
    )

    threeSeam.onFrame?.(0)
    expect(threeSeam.previewUpdate).not.toHaveBeenCalled()
    threeSeam.onFrame?.(0.016)
    expect(threeSeam.previewUpdate).toHaveBeenCalledWith(0.016)

    await wrapper.findComponent(DtButton).trigger('click')

    threeSeam.onDiagnostic?.({ key: 'k', slug: 's', status: 'loading' })
    await flushPromises()
    expect(wrapper.text()).toContain('加载中')

    threeSeam.onDiagnostic?.({ key: 'k', slug: 's', status: 'active' })
    await flushPromises()
    expect(wrapper.text()).toContain('运行中')

    threeSeam.onDiagnostic?.({
      key: 'k',
      slug: 's',
      status: 'error',
      error: '着色器编译异常',
    })
    await flushPromises()
    expect(wrapper.text()).toContain('渲染异常')
    expect(wrapper.get('[role="alert"]').text()).toContain('着色器编译异常')

    threeSeam.onDiagnostic?.({ key: 'k', slug: 's', status: 'error' })
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('特效运行时发生错误')

    await wrapper.setProps({ config: { color: '#111111' } })
    await wrapper.setProps({ config: { color: '#222222' } })
    vi.advanceTimersByTime(80)
    await flushPromises()
    expect(threeSeam.previewUpdateConfig).toHaveBeenCalledTimes(1)
    expect(threeSeam.previewUpdateConfig).toHaveBeenCalledWith({
      color: '#222222',
    })

    await wrapper.setProps({ variables: { level: 95 } })
    expect(threeSeam.previewSetVariables).toHaveBeenCalledWith({ level: 95 })

    await wrapper.setProps({ spec: makeSpec({ pluginVersion: '2.0.0' }) })
    await flushPromises()
    expect(threeSeam.previewMount).toHaveBeenCalledTimes(2)

    await wrapper.setProps({ spec: null })
    await flushPromises()
    expect(threeSeam.previewClear).toHaveBeenCalled()

    await wrapper.setProps({ config: { color: '#333333' } })
    wrapper.unmount()
    vi.advanceTimersByTime(80)
    expect(threeSeam.previewUpdateConfig).toHaveBeenCalledTimes(1)
    expect(threeSeam.previewDispose).toHaveBeenCalledOnce()
    expect(renderer.disposeCount).toBeGreaterThan(0)
  })

  /** 验证真实模型加载、坐标变换计算、异常处理及并发切换中止。 */
  it('加载真实三维模型、自动计算坐标变换并处理加载异常与并发切换中止', async () => {
    threeSeam.loadTwinModel.mockResolvedValueOnce(await createRealModelStub())
    const wrapper = mount(EffectPluginStage, {
      props: {
        spec: makeSpec(),
        modelUrl: '/oss/models/a1/original',
        config: {},
        variables: {},
      },
    })
    await flushPromises()

    expect(threeSeam.loadTwinModel).toHaveBeenCalledWith(
      '/oss/models/a1/original',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(threeSeam.frameObject).toHaveBeenCalled()
    expect(wrapper.emitted('coordTransform')?.at(-1)?.[0]).not.toBeNull()

    threeSeam.loadTwinModel.mockRejectedValueOnce(new Error('模型下载超时'))
    await wrapper.setProps({ modelUrl: '/oss/models/a2/original' })
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('模型下载超时')

    threeSeam.loadTwinModel.mockRejectedValueOnce('raw-fail')
    await wrapper.setProps({ modelUrl: '/oss/models/a3/original' })
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('加载预览舞台失败')

    /** 完成已中止模型加载请求的回调。 */
    let resolveAborted: (v: unknown) => void = () => undefined
    threeSeam.loadTwinModel.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveAborted = resolve
        }),
    )
    await wrapper.setProps({ modelUrl: '/oss/models/slow/original' })

    threeSeam.loadTwinModel.mockResolvedValueOnce(await createRealModelStub())
    await wrapper.setProps({ modelUrl: '/oss/models/fast/original' })
    await flushPromises()
    resolveAborted(await createRealModelStub())
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

/** 验证特效工作台舞台的空间定位、辅助线开关与封面上传。 */
describe('EffectWorkspaceStage', () => {
  /** 验证空间贴合、锚点预设、辅助线切换与封面截取上传流程。 */
  it('支持空间定位一键贴合、锚点预设、坐标轴/包围盒开关与封面截取上传', async () => {
    threeSeam.loadTwinModel.mockResolvedValue(await createRealModelStub())
    threeSeam.captureSnapshotDataUrl.mockReturnValue(
      'data:image/webp;base64,ZmFrZQ==',
    )
    apiMocks.uploadEffectPluginThumbnail.mockResolvedValueOnce(
      makePlugin({ thumbnailUrl: '/oss/effect-plugins/p-1/cover.webp' }),
    )

    const wrapper = mount(EffectWorkspaceStage, {
      props: {
        mode: 'single',
        spec: makeSpec(),
        modelUrl: '/oss/models/a1/original',
        config: { color: '#00e5ff' },
        variables: { level: 60 },
        coverPluginId: 'p-1',
        canCaptureCover: true,
      },
    })
    await flushPromises()

    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().trim() === '一键贴合模型')
      ?.trigger('click')
    expect(threeSeam.previewSetCoordTransform).toHaveBeenCalled()

    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().trim() === '顶部')
      ?.trigger('click')
    expect(threeSeam.previewSetCoordTransform).toHaveBeenCalledTimes(2)

    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().trim() === '坐标轴')
      ?.trigger('click')
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().trim() === '包围盒')
      ?.trigger('click')
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().trim() === '截取封面')
      ?.trigger('click')
    await flushPromises()

    expect(apiMocks.uploadEffectPluginThumbnail).toHaveBeenCalledWith(
      'p-1',
      'data:image/webp;base64,ZmFrZQ==',
    )
    expect(wrapper.emitted('coverUpdated')).toEqual([
      ['p-1', '/oss/effect-plugins/p-1/cover.webp'],
    ])
    expect(uiMocks.toastSuccess).toHaveBeenCalledWith('已更新特效封面')

    const disclosure = wrapper.findComponent(DtDisclosure)
    expect(disclosure.props('defaultOpen')).toBe(false)
    wrapper.unmount()
  })
})

/** 验证单插件试演配置台弹窗的加载、编辑、发布与删除流程。 */
describe('EffectPluginStudioDialog', () => {
  /** 验证详情加载、安全警告、恢复默认、保存应用、版本管理与脏态关闭。 */
  it('加载插件详情、展示安全警告、支持恢复默认确认与发布应用后跳转模型', async () => {
    const v1 = makeVersion({ version: '1.0.0', status: 'published' })
    const v2 = makeVersion({ version: '2.0.0', status: 'draft' })
    const detail = makeDetail([v1, v2], { latestVersion: '1.0.0' })

    /** 完成插件详情加载请求的回调。 */
    let resolveDetail: (v: EffectPluginDetail) => void = () => undefined
    apiMocks.getEffectPlugin.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDetail = resolve
        }),
    )
    apiMocks.listAssets.mockResolvedValue([SAMPLE_ASSET])
    threeSeam.loadTwinModel.mockResolvedValue(await createRealModelStub())

    const wrapper = mount(EffectPluginStudioDialog, {
      props: {
        modelValue: true,
        pluginId: 'p-1',
        canManagePlugins: true,
        canManageAssets: true,
        securityWarnings: ['检测到动态材质写入，请复核'],
      },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('正在加载特效信息与预览舞台')

    resolveDetail(detail)
    await flushPromises()
    expect(wrapper.text()).toContain('储罐液位 · 特效预览与配置台')
    expect(wrapper.text()).toContain('检测到动态材质写入，请复核')

    await wrapper.get('button[aria-label="忽略安全提示"]').trigger('click')
    expect(wrapper.text()).not.toContain('检测到动态材质写入，请复核')

    const simBar = wrapper.findComponent(EffectPluginSimBar)
    simBar.vm.$emit('applyPreset', v1.manifest.presets?.[0])
    simBar.vm.$emit('applyPreset', v1.manifest.presets?.[1])
    simBar.vm.$emit('update:modelValue', { level: 77 })

    wrapper
      .findComponent(EffectConfigForm)
      .vm.$emit('update:modelValue', { color: '#abcdef' })
    uiMocks.confirmAsk.mockResolvedValueOnce(false)
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().trim() === '恢复默认')
      ?.trigger('click')
    await flushPromises()
    expect(wrapper.findComponent(EffectConfigForm).props('modelValue')).toEqual(
      { color: '#abcdef' },
    )

    uiMocks.confirmAsk.mockResolvedValueOnce(true)
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().trim() === '恢复默认')
      ?.trigger('click')
    await flushPromises()
    expect(wrapper.findComponent(EffectConfigForm).props('modelValue')).toEqual(
      { color: '#00e5ff' },
    )

    const pinnedBar = wrapper.findComponent(EffectWorkspacePinnedBar)
    pinnedBar.vm.$emit('update:selectedModelId', SAMPLE_ASSET.id)
    await flushPromises()

    apiMocks.createModelEffect.mockRejectedValueOnce(new Error('方案重名'))
    pinnedBar.vm.$emit('save')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('方案重名')

    apiMocks.createModelEffect.mockRejectedValueOnce('raw-save-err')
    pinnedBar.vm.$emit('save')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain(
      '保存模型特效方案失败',
    )

    apiMocks.createModelEffect.mockResolvedValueOnce(makeModelEffect())
    pinnedBar.vm.$emit('update:schemeName', '我的液位方案')
    pinnedBar.vm.$emit('save')
    await flushPromises()
    expect(apiMocks.createModelEffect).toHaveBeenLastCalledWith(
      SAMPLE_ASSET.id,
      expect.objectContaining({ name: '我的液位方案' }),
    )
    expect(uiMocks.toastSuccess).toHaveBeenCalledWith(
      '已保存为模型「空调机组1.glb」的特效方案「我的液位方案」',
    )
    expect(wrapper.emitted('changed')).toHaveLength(1)

    const jumpBtn = wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().trim() === '查看该模型特效')
    expect(jumpBtn).toBeDefined()
    await jumpBtn?.trigger('click')
    expect(wrapper.emitted('openModel')).toEqual([[SAMPLE_ASSET.id]])

    const versionSelect = wrapper.findAllComponents(DtSelect)[0]
    versionSelect?.vm.$emit('update:modelValue', '2.0.0')
    await flushPromises()
    wrapper
      .findComponent(EffectConfigForm)
      .vm.$emit('update:modelValue', { color: '#ff8800' })
    await flushPromises()

    const v2Published = makeVersion({ version: '2.0.0', status: 'published' })
    const detailAfterPub = makeDetail([v1, v2Published], {
      latestVersion: '2.0.0',
    })
    apiMocks.publishEffectPluginVersion.mockResolvedValueOnce(v2Published)
    apiMocks.getEffectPlugin.mockResolvedValueOnce(detailAfterPub)
    apiMocks.createModelEffect.mockResolvedValueOnce(makeModelEffect())
    const draftPinnedBar = wrapper.findComponent(EffectWorkspacePinnedBar)
    draftPinnedBar.vm.$emit('update:schemeName', '草稿一键发布方案')
    draftPinnedBar.vm.$emit('publishAndSave')
    await flushPromises()
    expect(apiMocks.publishEffectPluginVersion).toHaveBeenCalledWith(
      'p-1',
      '2.0.0',
    )
    expect(wrapper.findComponent(EffectConfigForm).props('modelValue')).toEqual(
      { color: '#ff8800' },
    )

    const segmented = wrapper.findComponent(DtSegmented)
    segmented.vm.$emit('update:modelValue', 'versions')
    await flushPromises()
    apiMocks.getEffectPlugin.mockResolvedValue(detail)
    apiMocks.publishEffectPluginVersion.mockResolvedValueOnce(v2)
    apiMocks.deprecateEffectPluginVersion.mockResolvedValueOnce(v1)
    apiMocks.disableEffectPluginVersion.mockResolvedValueOnce(v1)
    apiMocks.deleteEffectPluginVersion.mockResolvedValue(undefined)

    const metaPanel = wrapper.findComponent(EffectPluginMetaPanel)
    metaPanel.vm.$emit('action', 'publish')
    await flushPromises()
    metaPanel.vm.$emit('action', 'deprecate')
    await flushPromises()
    metaPanel.vm.$emit('action', 'disable')
    await flushPromises()
    uiMocks.confirmAsk.mockResolvedValueOnce(true)
    metaPanel.vm.$emit('action', 'delete')
    await flushPromises()
    expect(apiMocks.deleteEffectPluginVersion).toHaveBeenCalledTimes(1)

    const wholeDelBtn = wrapper.get('button[aria-label="删除该特效"]')
    uiMocks.confirmAsk.mockResolvedValueOnce(true)
    apiMocks.deleteEffectPlugin.mockResolvedValueOnce(undefined)
    await wholeDelBtn.trigger('click')
    await flushPromises()
    expect(apiMocks.deleteEffectPlugin).toHaveBeenCalledWith('p-1')

    wrapper.findComponent(DtSegmented).vm.$emit('update:modelValue', 'config')
    await flushPromises()
    wrapper
      .findComponent(EffectConfigForm)
      .vm.$emit('update:modelValue', { color: '#123456' })
    await flushPromises()
    uiMocks.confirmAsk.mockResolvedValueOnce(false)
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().trim() === '关闭')
      ?.trigger('click')
    await flushPromises()
    const closedCountBefore =
      wrapper.emitted('update:modelValue')?.filter((e) => e[0] === false)
        .length ?? 0

    uiMocks.confirmAsk.mockResolvedValueOnce(true)
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().trim() === '关闭')
      ?.trigger('click')
    await flushPromises()
    const closedCountAfter =
      wrapper.emitted('update:modelValue')?.filter((e) => e[0] === false)
        .length ?? 0
    expect(closedCountAfter).toBe(closedCountBefore + 1)
    wrapper.unmount()
  })

  /** 验证无素材管理权限时隐藏应用入口及详情加载失败提示。 */
  it('无素材管理权限时隐藏应用按钮，加载失败时记录错误提示', async () => {
    apiMocks.getEffectPlugin.mockRejectedValueOnce(new Error('详情读取失败'))
    apiMocks.listAssets.mockResolvedValueOnce([])
    const wrapper = mount(EffectPluginStudioDialog, {
      props: {
        modelValue: true,
        pluginId: 'p-bad',
        canManagePlugins: false,
        canManageAssets: false,
      },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('详情读取失败')
    expect(wrapper.text()).not.toContain('应用到模型')

    apiMocks.getEffectPlugin.mockRejectedValueOnce('raw-detail-err')
    apiMocks.listAssets.mockResolvedValueOnce([])
    await wrapper.setProps({ pluginId: 'p-bad-2' })
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('加载特效详情失败')
    wrapper.unmount()
  })
})

/** 验证模型特效槽位面板的编排、撤回与坐标微调交互。 */
describe('ModelEffectSlotsPanel', () => {
  /** 验证槽位空态引导、重命名、排序、显隐切换、撤回与坐标编辑。 */
  it('支持空槽位引导、自定义重命名、上下排序、激活与显隐指示、撤回横幅及折叠微调', async () => {
    const emptyW = mount(ModelEffectSlotsPanel, {
      props: {
        slots: [],
        activeSlotKey: '',
        addPluginSlug: '',
        addPluginOptions: [
          { value: '', label: '请选择' },
          { value: 'industrial.tank-level', label: '储罐液位' },
        ],
        coordTransform: defaultCoordTransform(),
      },
    })
    expect(emptyW.text()).toContain('请选择上方任意已发布特效并点击「添加」')
    emptyW
      .findComponent(DtSelect)
      .vm.$emit('update:modelValue', 'industrial.tank-level')
    expect(emptyW.emitted('update:addPluginSlug')).toEqual([
      ['industrial.tank-level'],
    ])

    const slot1: DraftPluginSlot = {
      key: 'slot_1',
      label: '储罐液位',
      pluginId: 'p-1',
      pluginSlug: 'industrial.tank-level',
      pluginVersion: '1.0.0',
      defaultEnabled: true,
      config: {},
    }
    const slot2: DraftPluginSlot = {
      key: 'slot_2',
      label: '风道粒子',
      pluginId: 'p-2',
      pluginSlug: 'builtin.airflow',
      pluginVersion: '1.0.0',
      defaultEnabled: false,
      config: {},
    }
    const wrapper = mount(ModelEffectSlotsPanel, {
      props: {
        slots: [slot1, slot2],
        activeSlotKey: 'slot_1',
        addPluginSlug: 'industrial.tank-level',
        addPluginOptions: [
          { value: 'industrial.tank-level', label: '储罐液位' },
        ],
        coordTransform: { position: [1, 2, 3], rotation: [0, 0, 0], scale: 2 },
        undoSlot: slot2,
      },
    })

    expect(wrapper.text()).toContain('当前编辑')
    expect(wrapper.text()).toContain('默认显示')
    expect(wrapper.text()).toContain('默认隐藏')
    expect(wrapper.get('[aria-current="true"]').text()).toContain('储罐液位')
    expect(wrapper.findComponent(DtDisclosure).props('defaultOpen')).toBe(false)

    await wrapper
      .findAll('button[aria-label="重命名槽位"]')[0]
      ?.trigger('click')
    await wrapper.get('input[aria-label="槽位名称"]').setValue('主风道液位')
    await wrapper.get('button[aria-label="确认槽位名称"]').trigger('click')
    expect(wrapper.emitted('rename')).toEqual([['slot_1', '主风道液位']])

    await wrapper
      .findAll('button[aria-label="下移效果槽位"]')[0]
      ?.trigger('click')
    await wrapper
      .findAll('button[aria-label="上移效果槽位"]')[1]
      ?.trigger('click')
    expect(wrapper.emitted('reorder')).toEqual([
      ['slot_1', 'down'],
      ['slot_2', 'up'],
    ])

    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().trim() === '添加')
      ?.trigger('click')
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().trim() === '储罐液位')
      ?.trigger('click')
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().trim() === '撤销')
      ?.trigger('click')
    wrapper.findComponent(DtSwitch).vm.$emit('update:modelValue', false)
    await wrapper.findAll('button[aria-label="移除特效"]')[0]?.trigger('click')

    expect(wrapper.emitted('add')).toEqual([[]])
    expect(wrapper.emitted('update:activeSlotKey')).toEqual([['slot_1']])
    expect(wrapper.emitted('undoRemove')).toEqual([[]])
    expect(wrapper.emitted('toggle')).toEqual([['slot_1', false]])
    expect(wrapper.emitted('remove')).toEqual([['slot_1']])

    const numInputs = wrapper.findAllComponents(DtNumberInput)
    numInputs[0]?.vm.$emit('update:modelValue', 4)
    numInputs[1]?.vm.$emit('update:modelValue', undefined)
    numInputs[2]?.vm.$emit('update:modelValue', 6)
    numInputs[3]?.vm.$emit('update:modelValue', undefined)
    expect(wrapper.emitted('update:coordTransform')).toEqual([
      [{ position: [4, 2, 3], rotation: [0, 0, 0], scale: 2 }],
      [{ position: [1, 0, 3], rotation: [0, 0, 0], scale: 2 }],
      [{ position: [1, 2, 6], rotation: [0, 0, 0], scale: 2 }],
      [{ position: [1, 2, 3], rotation: [0, 0, 0], scale: 1 }],
    ])
    wrapper.unmount()
  })
})

/** 验证模型特效编排台弹窗的就地更新、版本匹配与保存校验。 */
describe('ModelEffectStudioDialog', () => {
  /** 验证方案就地更新、历史版本匹配、移除撤回与更新保存。 */
  it('重命名方案零重挂载闪烁、就地更新槽位与坐标、5秒撤回及版本清单精准匹配', async () => {
    vi.useFakeTimers()
    const v1 = makeVersion({
      version: '1.0.0',
      status: 'deprecated',
      manifest: {
        entry: 'shader-v1.json',
        variables: [SAMPLE_VAR],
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
      status: 'published',
      manifest: {
        entry: 'shader-v2.json',
        variables: [SAMPLE_VAR],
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
      latestVersion: '2.0.0',
      latestManifest: v2.manifest,
    })
    const pluginB = makePlugin({
      id: 'p-2',
      slug: 'builtin.airflow',
      name: '风道粒子',
      status: 'published',
    })
    apiMocks.listEffectPlugins.mockResolvedValue({
      items: [pluginA, pluginB],
      page: 1,
      size: 200,
      total: 2,
      esmEnabled: true,
    })
    apiMocks.getEffectPlugin.mockResolvedValue(
      makeDetail([v1, v2], { latestVersion: '2.0.0' }),
    )
    threeSeam.loadTwinModel.mockResolvedValue(await createRealModelStub())

    const v2Effect = makeModelEffect({ id: 'efx-v2', schemaVersion: 2 })
    apiMocks.getModelEffectDefinition.mockResolvedValueOnce({
      schemaVersion: 2,
      coordTransform: { position: [0, 1, 0], rotation: [0, 0, 0], scale: 2 },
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
        effect: v2Effect,
        returnToModelId: SAMPLE_ASSET.id,
      },
      attachTo: document.body,
    })
    await flushPromises()

    expect(document.body.textContent).toContain('旧版专属参数')
    expect(document.body.textContent).not.toContain('新版参数')

    const initialLoadCount = threeSeam.modelLoadFromDefinition.mock.calls.length
    expect(initialLoadCount).toBe(1)

    const pinnedBar = wrapper.findComponent(EffectWorkspacePinnedBar)
    pinnedBar.vm.$emit('update:schemeName', '连续键入新名称不闪烁')
    await flushPromises()
    expect(threeSeam.modelLoadFromDefinition).toHaveBeenCalledTimes(
      initialLoadCount,
    )

    const slotsPanel = wrapper.findComponent(ModelEffectSlotsPanel)
    slotsPanel.vm.$emit('rename', 'tank_slot', '自定义液位槽')
    await flushPromises()
    expect(threeSeam.modelLoadFromDefinition).toHaveBeenCalledTimes(
      initialLoadCount,
    )

    wrapper
      .findComponent(EffectConfigForm)
      .vm.$emit('update:modelValue', { legacyField: 'updated' })
    expect(threeSeam.modelApplySlotConfig).toHaveBeenCalledWith('tank_slot', {
      legacyField: 'updated',
    })
    expect(threeSeam.modelLoadFromDefinition).toHaveBeenCalledTimes(
      initialLoadCount,
    )

    slotsPanel.vm.$emit('toggle', 'tank_slot', false)
    expect(threeSeam.modelSetSlotVisible).toHaveBeenCalledWith(
      'tank_slot',
      false,
    )
    expect(threeSeam.modelLoadFromDefinition).toHaveBeenCalledTimes(
      initialLoadCount,
    )

    slotsPanel.vm.$emit('remove', 'tank_slot')
    await flushPromises()
    expect(
      wrapper.findComponent(ModelEffectSlotsPanel).props('slots'),
    ).toHaveLength(0)
    expect(document.body.textContent).toContain('已移除「自定义液位槽」')

    slotsPanel.vm.$emit('undoRemove')
    await flushPromises()
    expect(
      wrapper.findComponent(ModelEffectSlotsPanel).props('slots'),
    ).toHaveLength(1)

    uiMocks.confirmAsk.mockResolvedValueOnce(true)
    pinnedBar.vm.$emit('returnToModel')
    await flushPromises()
    expect(wrapper.emitted('returnToModel')).toEqual([[]])

    apiMocks.updateModelEffect.mockResolvedValueOnce(
      makeModelEffect({ id: 'efx-v2', name: '连续键入新名称不闪烁' }),
    )
    pinnedBar.vm.$emit('save')
    await flushPromises()
    expect(apiMocks.updateModelEffect).toHaveBeenLastCalledWith(
      SAMPLE_ASSET.id,
      'efx-v2',
      expect.objectContaining({
        name: '连续键入新名称不闪烁',
        definition: expect.objectContaining({
          schemaVersion: 2,
          plugins: expect.arrayContaining([
            expect.objectContaining({
              label: '自定义液位槽',
              pluginVersion: '1.0.0',
            }),
          ]),
        }),
      }),
    )
    wrapper.unmount()
  })

  /** 验证新建表单必填校验、旧版方案保存及初始化失败提示。 */
  it('校验新建必填与存量 v1 方案保存及初始化失败分支', async () => {
    const plugin = makePlugin()
    apiMocks.listEffectPlugins.mockResolvedValue({
      items: [plugin],
      page: 1,
      size: 200,
      total: 1,
      esmEnabled: true,
    })
    threeSeam.loadTwinModel.mockResolvedValue(await createRealModelStub())

    const wrapper = mount(ModelEffectStudioDialog, {
      props: { modelValue: true, asset: SAMPLE_ASSET, effect: null },
      attachTo: document.body,
    })
    await flushPromises()
    expect(document.body.textContent).toContain('新建模型特效 · 空调机组1.glb')

    const pinnedBar = wrapper.findComponent(EffectWorkspacePinnedBar)
    pinnedBar.vm.$emit('update:schemeName', '   ')
    pinnedBar.vm.$emit('save')
    await flushPromises()
    expect(
      document.body.querySelector('[role="alert"]')?.textContent,
    ).toContain('请填写特效方案名称')

    pinnedBar.vm.$emit('update:schemeName', '新建v2')
    pinnedBar.vm.$emit('save')
    await flushPromises()
    expect(
      document.body.querySelector('[role="alert"]')?.textContent,
    ).toContain('请至少添加一个已发布的特效')

    const v1Effect = makeModelEffect({ id: 'efx-v1', schemaVersion: 1 })
    apiMocks.getModelEffectDefinition.mockResolvedValueOnce({
      schemaVersion: 1,
      layers: [],
    })
    apiMocks.updateModelEffect.mockResolvedValueOnce(v1Effect)
    await wrapper.setProps({ effect: v1Effect })
    await flushPromises()
    expect(document.body.textContent).toContain('早期声明式 v1 特效配置')
    expect(wrapper.findComponent(ModelEffectSlotsPanel).exists()).toBe(false)

    wrapper.findComponent(EffectWorkspacePinnedBar).vm.$emit('save')
    await flushPromises()
    expect(apiMocks.updateModelEffect.mock.calls.at(-1)?.[2]).toEqual({
      name: v1Effect.name,
      description: v1Effect.description,
    })

    apiMocks.listEffectPlugins.mockRejectedValueOnce(new Error('目录拉取失败'))
    await wrapper.setProps({ effect: makeModelEffect({ id: 'efx-err-1' }) })
    await flushPromises()
    expect(
      document.body.querySelector('[role="alert"]')?.textContent,
    ).toContain('目录拉取失败')

    apiMocks.listEffectPlugins.mockRejectedValueOnce('raw-init-err')
    await wrapper.setProps({ effect: makeModelEffect({ id: 'efx-err-2' }) })
    await flushPromises()
    expect(
      document.body.querySelector('[role="alert"]')?.textContent,
    ).toContain('初始化特效配置台失败')
    expect(wrapper.findComponent(EffectWorkspaceDialog).exists()).toBe(true)
    wrapper.unmount()
  })
})

/** 验证槽位编排纯逻辑助手函数的排序、重命名与摘要行为。 */
describe('M4 纯逻辑助手（槽位排序/重命名/版本清单匹配/列表摘要）', () => {
  /** 验证槽位移动边界、空名忽略、版本匹配、变更判定与摘要生成。 */
  it('支持槽位上下移动边界、重命名空值忽略、按版本匹配清单与修改判定及槽位摘要生成', () => {
    const slotA: DraftPluginSlot = {
      key: 'a',
      label: '储罐液位',
      pluginId: 'p-1',
      pluginSlug: 'industrial.tank-level',
      pluginVersion: '1.0.0',
      defaultEnabled: true,
      config: { color: '#00e5ff' },
    }
    const slotB: DraftPluginSlot = {
      key: 'b',
      label: '风道粒子',
      pluginId: 'p-2',
      pluginSlug: 'builtin.airflow',
      pluginVersion: '1.0.0',
      defaultEnabled: false,
      config: {},
    }

    expect(reorderPluginSlots([slotA, slotB], 'a', 'up')).toEqual([
      slotA,
      slotB,
    ])
    expect(reorderPluginSlots([slotA, slotB], 'b', 'down')).toEqual([
      slotA,
      slotB,
    ])
    expect(
      reorderPluginSlots([slotA, slotB], 'a', 'down').map((s) => s.key),
    ).toEqual(['b', 'a'])
    expect(
      reorderPluginSlots([slotA, slotB], 'b', 'up').map((s) => s.key),
    ).toEqual(['b', 'a'])

    expect(renamePluginSlot([slotA], 'a', '  主罐液位  ')[0]?.label).toBe(
      '主罐液位',
    )
    expect(renamePluginSlot([slotA], 'a', '   ')[0]?.label).toBe('储罐液位')

    const v1 = makeVersion({
      version: '1.0.0',
      runtime: 'shader',
      entryFile: 'v1.json',
    })
    const v2 = makeVersion({
      version: '2.0.0',
      runtime: 'esm',
      entryFile: 'v2.js',
    })
    const plugin = makePlugin({
      latestVersion: '2.0.0',
      latestManifest: v2.manifest,
    })
    const detail = makeDetail([v1, v2], { latestVersion: '2.0.0' })

    expect(resolvePluginVersionManifest(plugin, detail, '1.0.0')).toEqual(
      v1.manifest,
    )
    expect(resolvePluginVersionManifest(plugin, detail, '9.9.9')).toEqual(
      v2.manifest,
    )
    expect(resolvePluginVersionMeta(plugin, detail, '1.0.0')).toMatchObject({
      runtime: 'shader',
      entryFile: 'v1.json',
    })
    expect(resolvePluginVersionMeta(plugin, undefined, '1.0.0')).toMatchObject({
      runtime: 'shader',
      entryFile: 'shader.json',
    })

    expect(isPluginSlotModified(slotA, plugin, detail)).toBe(false)
    expect(
      isPluginSlotModified({ ...slotA, label: '改名后' }, plugin, detail),
    ).toBe(true)
    expect(
      isPluginSlotModified(
        { ...slotA, config: { color: '#ff0000' } },
        plugin,
        detail,
      ),
    ).toBe(true)

    const summaryEffect = makeModelEffect({
      manifest: {
        variables: [],
        themes: [],
        layers: [
          {
            key: 'l1',
            label: '  主液位  ',
            kind: 'airflow',
            defaultEnabled: true,
          },
          { key: 'l2', label: '   ', kind: 'thermal', defaultEnabled: false },
        ],
        hasXray: false,
        cameraPresets: [],
        scenarios: [],
      },
    })
    expect(buildModelEffectSlotSummaries(summaryEffect)).toEqual([
      { key: 'l1', label: '主液位', defaultEnabled: true },
      { key: 'l2', label: '特效图层', defaultEnabled: false },
    ])
  })
})
