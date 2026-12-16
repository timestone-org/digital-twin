/**
 * @fileoverview 特效插件 3D 试演舞台、插件试演配置台弹窗、模型特效槽位面板与模型特效编排台组件单测。
 */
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
  DtIconButton,
  DtInput,
  DtModal,
  DtNumberInput,
  DtSegmented,
  DtSelect,
  DtSwitch,
} from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'

import type * as AssetsApi from '@/api/assets'
import type { Asset } from '@/api/assets'
import type * as EffectPluginsApi from '@/api/effectPlugins'
import EffectConfigForm from '@/pages/Assets/components/EffectConfigForm.vue'
import EffectPluginMetaPanel from '@/pages/Assets/components/EffectPluginMetaPanel.vue'
import EffectPluginSaveCard from '@/pages/Assets/components/EffectPluginSaveCard.vue'
import EffectPluginSimBar from '@/pages/Assets/components/EffectPluginSimBar.vue'
import EffectPluginStage from '@/pages/Assets/components/EffectPluginStage.vue'
import EffectPluginStudioDialog from '@/pages/Assets/components/EffectPluginStudioDialog.vue'
import ModelEffectSlotsPanel from '@/pages/Assets/components/ModelEffectSlotsPanel.vue'
import ModelEffectStudioDialog from '@/pages/Assets/components/ModelEffectStudioDialog.vue'
import {
  defaultCoordTransform,
  type DraftPluginSlot,
} from '@/pages/Assets/scripts/modelEffectComposer'
import { useAuthStore } from '@/stores/auth'

const uiMocks = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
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
}))

interface RenderLoopOptions {
  core: () => ThreeCore.SceneCore | null
  element: () => HTMLElement | null
  onFrame?: (deltaS: number) => void
}

const threeSeam = vi.hoisted(() => ({
  createWebGLRenderer: vi.fn(),
  loadTwinModel: vi.fn(),
  frameObject: vi.fn(),
  previewMount: vi.fn<(...args: unknown[]) => Promise<void>>(),
  previewUpdateConfig: vi.fn<(...args: unknown[]) => Promise<void>>(),
  previewSetVariables: vi.fn(),
  previewUpdate: vi.fn(),
  previewClear: vi.fn(),
  previewDispose: vi.fn(),
  onDiagnostic: null as ((diag: EffectPluginDiagnostic) => void) | null,
  onFrame: null as ((deltaS: number) => void) | null,
}))

vi.mock('@dt/ui', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useToast: () => ({ success: uiMocks.toastSuccess, info: vi.fn() }),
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
}))

vi.mock('@dt/three-core', async (importOriginal) => {
  const actual = await importOriginal<typeof ThreeCore>()
  class MockSinglePluginPreviewHost {
    constructor(onDiagnostic?: (diag: EffectPluginDiagnostic) => void) {
      threeSeam.onDiagnostic = onDiagnostic ?? null
    }
    mount(...args: unknown[]): Promise<void> {
      return threeSeam.previewMount(...args)
    }
    updateConfig(cfg: Readonly<Record<string, unknown>>): Promise<void> {
      return threeSeam.previewUpdateConfig(cfg)
    }
    setVariables(vars: Readonly<Record<string, number>>): void {
      threeSeam.previewSetVariables(vars)
    }
    update(deltaS: number): void {
      threeSeam.previewUpdate(deltaS)
    }
    clear(): void {
      threeSeam.previewClear()
    }
    dispose(): void {
      threeSeam.previewDispose()
    }
  }
  return {
    ...actual,
    createWebGLRenderer: threeSeam.createWebGLRenderer,
    loadTwinModel: threeSeam.loadTwinModel,
    frameObject: (...args: Parameters<typeof actual.frameObject>) => {
      threeSeam.frameObject(...args)
      return actual.frameObject(...args)
    },
    SinglePluginPreviewHost: MockSinglePluginPreviewHost,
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

const ViewerStub = defineComponent({
  name: 'AssetModelViewer',
  props: {
    url: { type: String, required: true },
    inlineDefinition: {
      type: Object as () => Record<string, unknown> | null,
      default: null,
    },
    simulationVars: {
      type: Object as () => Readonly<Record<string, number>>,
      default: () => ({}),
    },
  },
  emits: ['structure'],
  template: '<div data-test="viewer-stub" />',
})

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
  threeSeam.previewMount.mockResolvedValue(undefined)
  threeSeam.previewUpdateConfig.mockResolvedValue(undefined)
  threeSeam.previewSetVariables.mockReset()
  threeSeam.previewUpdate.mockReset()
  threeSeam.previewClear.mockReset()
  threeSeam.previewDispose.mockReset()
  threeSeam.onDiagnostic = null
  threeSeam.onFrame = null
})

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('EffectPluginStage', () => {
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

    // 帧循环仅在 deltaS > 0 时驱动更新
    threeSeam.onFrame?.(0)
    expect(threeSeam.previewUpdate).not.toHaveBeenCalled()
    threeSeam.onFrame?.(0.016)
    expect(threeSeam.previewUpdate).toHaveBeenCalledWith(0.016)

    // 重置视角按钮触发 camera 复原
    await wrapper.findComponent(DtButton).trigger('click')

    // 诊断状态依次切换 loading -> active -> error（带消息与缺省消息）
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
    expect(wrapper.text()).toContain('已熔断')
    expect(wrapper.get('[role="alert"]').text()).toContain('着色器编译异常')

    threeSeam.onDiagnostic?.({ key: 'k', slug: 's', status: 'error' })
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('特效运行时发生错误')

    // 配置变更走 60ms 防抖：连续改两次仅触发一次 updateConfig
    await wrapper.setProps({ config: { color: '#111111' } })
    await wrapper.setProps({ config: { color: '#222222' } })
    vi.advanceTimersByTime(80)
    await flushPromises()
    expect(threeSeam.previewUpdateConfig).toHaveBeenCalledTimes(1)
    expect(threeSeam.previewUpdateConfig).toHaveBeenCalledWith({
      color: '#222222',
    })

    // 变量变更实时推送
    await wrapper.setProps({ variables: { level: 95 } })
    expect(threeSeam.previewSetVariables).toHaveBeenCalledWith({ level: 95 })

    // 切换插件版本与清空 spec
    await wrapper.setProps({ spec: makeSpec({ pluginVersion: '2.0.0' }) })
    await flushPromises()
    expect(threeSeam.previewMount).toHaveBeenCalledTimes(2)

    await wrapper.setProps({ spec: null })
    await flushPromises()
    expect(threeSeam.previewClear).toHaveBeenCalled()

    // 触发未到期的配置防抖后立即卸载，验证清理定时器与 GPU 资源
    await wrapper.setProps({ config: { color: '#333333' } })
    wrapper.unmount()
    vi.advanceTimersByTime(80)
    expect(threeSeam.previewUpdateConfig).toHaveBeenCalledTimes(1)
    expect(threeSeam.previewDispose).toHaveBeenCalledOnce()
    expect(renderer.disposeCount).toBeGreaterThan(0)
  })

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

    // 加载失败（Error 与非 Error 两条分支）
    threeSeam.loadTwinModel.mockRejectedValueOnce(new Error('模型下载超时'))
    await wrapper.setProps({ modelUrl: '/oss/models/a2/original' })
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('模型下载超时')

    threeSeam.loadTwinModel.mockRejectedValueOnce('raw-fail')
    await wrapper.setProps({ modelUrl: '/oss/models/a3/original' })
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('加载预览舞台失败')

    // 快速连续切换 modelUrl：前一次被中止后不论 resolve 还是 reject 均被丢弃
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

describe('EffectPluginStudioDialog', () => {
  it('加载插件详情、支持预设/参数重置/版本切换与保存到真实模型', async () => {
    const v1 = makeVersion({ version: '1.0.0', status: 'published' })
    const v2 = makeVersion({ version: '2.0.0', status: 'draft' })
    const detail = makeDetail([v1, v2], { latestVersion: '1.0.0' })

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
      },
      global: { stubs: { teleport: true } },
    })
    expect(wrapper.text()).toContain('正在加载插件信息与预览舞台')

    resolveDetail(detail)
    await flushPromises()
    expect(wrapper.text()).toContain('储罐液位 · 特效试演与配置台')

    // 应用预设（含 variableValues 与不含 variableValues 两种）与参数重置
    const simBar = wrapper.findComponent(EffectPluginSimBar)
    simBar.vm.$emit('applyPreset', v1.manifest.presets?.[0])
    simBar.vm.$emit('applyPreset', v1.manifest.presets?.[1])
    simBar.vm.$emit('update:modelValue', { level: 77 })

    wrapper
      .findComponent(EffectConfigForm)
      .vm.$emit('update:modelValue', { color: '#abcdef' })
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().trim() === '恢复默认')
      ?.trigger('click')
    await flushPromises()

    // 切换承载对象为真实三维模型，测试保存失败（Error / 非 Error）与保存成功
    const selects = wrapper.findAllComponents(DtSelect)
    selects[0]?.vm.$emit('update:modelValue', SAMPLE_ASSET.id)
    await flushPromises()

    const saveCard = wrapper.findComponent(EffectPluginSaveCard)
    saveCard.vm.$emit('update:schemeName', '   ')

    apiMocks.createModelEffect.mockRejectedValueOnce(new Error('方案重名'))
    saveCard.vm.$emit('save')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('方案重名')

    apiMocks.createModelEffect.mockRejectedValueOnce('raw-save-err')
    saveCard.vm.$emit('save')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain(
      '保存模型特效方案失败',
    )

    apiMocks.createModelEffect.mockResolvedValueOnce(makeModelEffect())
    saveCard.vm.$emit('update:schemeName', '我的液位方案')
    saveCard.vm.$emit('save')
    await flushPromises()
    expect(apiMocks.createModelEffect).toHaveBeenLastCalledWith(
      SAMPLE_ASSET.id,
      expect.objectContaining({ name: '我的液位方案' }),
    )
    expect(uiMocks.toastSuccess).toHaveBeenCalledWith(
      '已保存为模型「空调机组1.glb」的特效方案「我的液位方案」',
    )
    expect(wrapper.emitted('changed')).toHaveLength(1)

    // 切换预览版本（v2 draft）并切换右侧面板至版本治理、插件清单
    selects[1]?.vm.$emit('update:modelValue', '2.0.0')
    await flushPromises()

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
    expect(apiMocks.publishEffectPluginVersion).toHaveBeenCalledWith(
      'p-1',
      '2.0.0',
    )

    metaPanel.vm.$emit('action', 'deprecate')
    await flushPromises()
    expect(apiMocks.deprecateEffectPluginVersion).toHaveBeenCalled()

    metaPanel.vm.$emit('action', 'disable')
    await flushPromises()
    expect(apiMocks.disableEffectPluginVersion).toHaveBeenCalled()

    // 删除确认取消 -> 不调用删除；确认删除多版本之一 -> 重新加载不关闭
    uiMocks.confirmAsk.mockResolvedValueOnce(false)
    metaPanel.vm.$emit('action', 'delete')
    await flushPromises()
    expect(apiMocks.deleteEffectPluginVersion).not.toHaveBeenCalled()

    uiMocks.confirmAsk.mockResolvedValueOnce(true)
    metaPanel.vm.$emit('action', 'delete')
    await flushPromises()
    expect(apiMocks.deleteEffectPluginVersion).toHaveBeenCalledTimes(1)

    // 版本操作失败（Error 与非 Error）
    apiMocks.disableEffectPluginVersion.mockRejectedValueOnce(
      new Error('禁止操作'),
    )
    metaPanel.vm.$emit('action', 'disable')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('禁止操作')

    apiMocks.disableEffectPluginVersion.mockRejectedValueOnce('raw-err')
    metaPanel.vm.$emit('action', 'disable')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('版本操作失败')

    // 仅剩 1 个版本时删除成功后关闭弹窗
    apiMocks.getEffectPlugin.mockResolvedValueOnce(makeDetail([v1]))
    await wrapper.setProps({ modelValue: false })
    await wrapper.setProps({ modelValue: true, pluginId: 'p-1' })
    await flushPromises()
    wrapper.findComponent(DtSegmented).vm.$emit('update:modelValue', 'versions')
    await flushPromises()
    uiMocks.confirmAsk.mockResolvedValueOnce(true)
    wrapper.findComponent(EffectPluginMetaPanel).vm.$emit('action', 'delete')
    await flushPromises()
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([false])

    // 切换到插件清单与点击页脚关闭
    wrapper.findComponent(DtSegmented).vm.$emit('update:modelValue', 'info')
    await flushPromises()
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().trim() === '关闭')
      ?.trigger('click')
    wrapper.findComponent(DtModal).vm.$emit('update:modelValue', false)
    expect(
      wrapper.emitted('update:modelValue')?.filter((e) => e[0] === false)
        .length,
    ).toBeGreaterThanOrEqual(2)
    wrapper.unmount()
  })

  it('无素材管理权限时隐藏保存卡片，加载失败时记录错误提示', async () => {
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
    expect(wrapper.findComponent(EffectPluginSaveCard).exists()).toBe(false)

    apiMocks.getEffectPlugin.mockRejectedValueOnce('raw-detail-err')
    apiMocks.listAssets.mockResolvedValueOnce([])
    await wrapper.setProps({ pluginId: 'p-bad-2' })
    await flushPromises()
    expect(wrapper.findComponent(EffectPluginSaveCard).exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('ModelEffectSlotsPanel', () => {
  it('覆盖空槽位引导、添加/切换/开关/移除插件与四项坐标变换输入', async () => {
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
    expect(emptyW.text()).toContain('请选择上方任意已发布插件并点击「添加」')
    emptyW
      .findComponent(DtSelect)
      .vm.$emit('update:modelValue', 'industrial.tank-level')
    expect(emptyW.emitted('update:addPluginSlug')).toEqual([
      ['industrial.tank-level'],
    ])

    const slot: DraftPluginSlot = {
      key: 'slot_1',
      label: '储罐液位',
      pluginId: 'p-1',
      pluginSlug: 'industrial.tank-level',
      pluginVersion: '1.0.0',
      defaultEnabled: true,
      config: {},
    }
    const wrapper = mount(ModelEffectSlotsPanel, {
      props: {
        slots: [slot],
        activeSlotKey: 'slot_1',
        addPluginSlug: 'industrial.tank-level',
        addPluginOptions: [
          { value: 'industrial.tank-level', label: '储罐液位' },
        ],
        coordTransform: { position: [1, 2, 3], rotation: [0, 0, 0], scale: 2 },
      },
    })

    const buttons = wrapper.findAllComponents(DtButton)
    await buttons.find((b) => b.text().trim() === '添加')?.trigger('click')
    await buttons.find((b) => b.text().trim() === '储罐液位')?.trigger('click')
    wrapper.findComponent(DtSwitch).vm.$emit('update:modelValue', false)
    await wrapper.findComponent(DtIconButton).get('button').trigger('click')

    expect(wrapper.emitted('add')).toEqual([[]])
    expect(wrapper.emitted('update:activeSlotKey')).toEqual([['slot_1']])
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
  })
})

describe('ModelEffectStudioDialog', () => {
  it('可视化新建 v2 方案：校验名称与槽位、增删改槽位、保存成功与异常处理', async () => {
    const pluginA = makePlugin()
    const pluginB = makePlugin({
      id: 'p-2',
      slug: 'builtin.airflow',
      name: '风道粒子',
      status: 'deprecated',
    })
    const draftPlugin = makePlugin({
      id: 'p-3',
      slug: 'draft.only',
      status: 'draft',
    })
    apiMocks.listEffectPlugins.mockResolvedValue({
      items: [pluginA, pluginB, draftPlugin],
      page: 1,
      size: 200,
      total: 3,
      esmEnabled: true,
    })

    const wrapper = mount(ModelEffectStudioDialog, {
      props: { modelValue: true, asset: SAMPLE_ASSET, effect: null },
      global: {
        stubs: {
          teleport: true,
          AssetModelViewer: ViewerStub,
        },
      },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('可视化新建模型特效 · 空调机组1.glb')

    const inputs = wrapper.findAllComponents(DtInput)
    expect(inputs[0]?.props('modelValue')).toBe('空调机组1 特效方案')

    const saveBtn = () =>
      wrapper
        .findAllComponents(DtButton)
        .find((b) => b.text().includes('保存特效方案'))

    // 空名称拦截
    await wrapper.findAllComponents(DtInput)[0]?.get('input').setValue('   ')
    await saveBtn()?.trigger('click')
    expect(wrapper.get('[role="alert"]').text()).toContain('请填写特效方案名称')

    // 无槽位拦截
    const freshInputs = wrapper.findAllComponents(DtInput)
    await freshInputs[0]?.get('input').setValue('空调新方案')
    await freshInputs[1]?.get('input').setValue('主风道叠加液位')
    expect(wrapper.findAllComponents(DtInput)[0]?.props('modelValue')).toBe(
      '空调新方案',
    )
    await saveBtn()?.trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain(
      '请至少添加一个已发布的特效插件',
    )

    // 接收模型结构、添加两个槽位、调整配置/开关/坐标变换并移除槽位
    wrapper.findComponent(ViewerStub).vm.$emit('structure', {
      nodeNames: ['Fan_1'],
      materialNames: ['Body_Mat'],
    })
    const slotsPanel = wrapper.findComponent(ModelEffectSlotsPanel)
    // 无效 slug 不添加
    slotsPanel.vm.$emit('update:addPluginSlug', 'nonexistent')
    slotsPanel.vm.$emit('add')
    expect(slotsPanel.props('slots')).toHaveLength(0)

    // 添加 pluginA 与 pluginB
    slotsPanel.vm.$emit('update:addPluginSlug', pluginA.slug)
    slotsPanel.vm.$emit('add')
    slotsPanel.vm.$emit('update:addPluginSlug', pluginB.slug)
    slotsPanel.vm.$emit('add')
    await flushPromises()
    expect(slotsPanel.props('slots')).toHaveLength(2)

    // 修改当前激活槽位配置、开关与坐标变换
    wrapper
      .findComponent(EffectConfigForm)
      .vm.$emit('update:modelValue', { color: '#ff9900' })
    const secondKey = 'builtin_airflow'
    expect(slotsPanel.props('activeSlotKey')).toBe(secondKey)
    slotsPanel.vm.$emit('toggle', secondKey, false)
    slotsPanel.vm.$emit('update:coordTransform', {
      position: [1, 0, 0],
      rotation: [0, 0, 0],
      scale: 1.5,
    })
    wrapper
      .findComponent(EffectPluginSimBar)
      .vm.$emit('update:modelValue', { level: 88 })

    // 删除当前激活槽位后自动选中剩余槽位
    slotsPanel.vm.$emit('remove', secondKey)
    await flushPromises()
    expect(slotsPanel.props('slots')).toHaveLength(1)

    // 保存失败（Error / 非 Error）与成功
    apiMocks.createModelEffect.mockRejectedValueOnce(new Error('写入失败'))
    await saveBtn()?.trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('写入失败')

    apiMocks.createModelEffect.mockRejectedValueOnce('raw-err')
    await saveBtn()?.trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain(
      '保存模型特效方案失败',
    )

    const created = makeModelEffect({ id: 'efx-new', name: '空调新方案' })
    apiMocks.createModelEffect.mockResolvedValueOnce(created)
    await saveBtn()?.trigger('click')
    await flushPromises()
    expect(apiMocks.createModelEffect).toHaveBeenLastCalledWith(
      SAMPLE_ASSET.id,
      expect.objectContaining({
        name: '空调新方案',
        description: '主风道叠加液位',
        definition: expect.objectContaining({ schemaVersion: 2 }),
      }),
    )
    expect(uiMocks.toastSuccess).toHaveBeenCalledWith(
      '已保存模型特效方案「空调新方案」',
    )
    expect(wrapper.emitted('saved')).toEqual([[created]])
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([false])

    // 取消按钮与弹窗关闭事件
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().trim() === '取消')
      ?.trigger('click')
    wrapper.findComponent(DtModal).vm.$emit('update:modelValue', false)
    wrapper.unmount()
  })

  it('编辑既有 v2 与存量 v1 方案并覆盖初始化异常分支', async () => {
    const plugin = makePlugin()
    apiMocks.listEffectPlugins.mockResolvedValue({
      items: [plugin],
      page: 1,
      size: 200,
      total: 1,
      esmEnabled: true,
    })

    // 编辑 v2 方案
    const v2Effect = makeModelEffect({ id: 'efx-v2', schemaVersion: 2 })
    apiMocks.getModelEffectDefinition.mockResolvedValueOnce({
      schemaVersion: 2,
      coordTransform: { position: [0, 1, 0], rotation: [0, 0, 0], scale: 2 },
      plugins: [
        {
          key: 'tank_slot',
          label: '储罐液位',
          pluginId: plugin.id,
          pluginSlug: plugin.slug,
          pluginVersion: '1.0.0',
          defaultEnabled: true,
          config: { color: '#00e5ff' },
        },
      ],
    })
    const savedV2 = makeModelEffect({ id: 'efx-v2', name: '空调组合方案' })
    apiMocks.updateModelEffect.mockResolvedValueOnce(savedV2)

    const wrapper = mount(ModelEffectStudioDialog, {
      props: { modelValue: true, asset: SAMPLE_ASSET, effect: v2Effect },
      global: {
        stubs: { teleport: true, AssetModelViewer: ViewerStub },
      },
    })
    await flushPromises()
    expect(
      wrapper.findComponent(ModelEffectSlotsPanel).props('slots'),
    ).toHaveLength(1)
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().includes('保存特效方案'))
      ?.trigger('click')
    await flushPromises()
    expect(apiMocks.updateModelEffect).toHaveBeenLastCalledWith(
      SAMPLE_ASSET.id,
      'efx-v2',
      expect.objectContaining({
        definition: expect.objectContaining({ schemaVersion: 2 }),
      }),
    )

    // 切换编辑存量 v1 方案：仅保存元信息不传 definition
    const v1Effect = makeModelEffect({ id: 'efx-v1', schemaVersion: 1 })
    apiMocks.getModelEffectDefinition.mockResolvedValueOnce({
      schemaVersion: 1,
      layers: [],
    })
    apiMocks.updateModelEffect.mockResolvedValueOnce(v1Effect)
    await wrapper.setProps({ effect: v1Effect })
    await flushPromises()
    expect(wrapper.text()).toContain('存量声明式 v1 特效包')
    expect(wrapper.findComponent(ModelEffectSlotsPanel).exists()).toBe(false)

    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().includes('保存特效方案'))
      ?.trigger('click')
    await flushPromises()
    const lastUpdatePayload = apiMocks.updateModelEffect.mock.calls.at(-1)?.[2]
    expect(lastUpdatePayload).toEqual({
      name: v1Effect.name,
      description: v1Effect.description,
    })

    // 初始化失败（Error 与非 Error）
    apiMocks.listEffectPlugins.mockRejectedValueOnce(new Error('目录拉取失败'))
    await wrapper.setProps({ effect: makeModelEffect({ id: 'efx-err-1' }) })
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('目录拉取失败')

    apiMocks.listEffectPlugins.mockRejectedValueOnce('raw-init-err')
    await wrapper.setProps({ effect: makeModelEffect({ id: 'efx-err-2' }) })
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain(
      '初始化特效配置台失败',
    )
    wrapper.unmount()
  })
})
