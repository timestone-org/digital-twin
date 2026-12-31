/** @fileoverview 特效插件目录、封面、引用浮层、删除弹窗、元数据面板、保存卡与模拟栏单测。 */
import {
  EFFECT_PLUGIN_CATEGORIES,
  type EffectPlugin,
  type EffectPluginDetail,
  type EffectPluginImportResult,
  type EffectPluginPreset,
  type EffectPluginVersion,
  type ModelEffectVariable,
} from '@dt/contracts'
import {
  DtButton,
  DtInput,
  DtModal,
  DtPagination,
  DtPopover,
  DtSelect,
  DtSlider,
  DtSwitch,
} from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'

import type * as EffectPluginsApi from '@/api/effectPlugins'
import EffectPluginCatalog from '@/pages/Assets/components/EffectPluginCatalog.vue'
import EffectPluginCover from '@/pages/Assets/components/EffectPluginCover.vue'
import EffectPluginDeleteDialog from '@/pages/Assets/components/EffectPluginDeleteDialog.vue'
import EffectPluginImportDialog from '@/pages/Assets/components/EffectPluginImportDialog.vue'
import EffectPluginMetaPanel from '@/pages/Assets/components/EffectPluginMetaPanel.vue'
import EffectPluginRefsPopover from '@/pages/Assets/components/EffectPluginRefsPopover.vue'
import EffectPluginSaveCard from '@/pages/Assets/components/EffectPluginSaveCard.vue'
import EffectPluginSimBar from '@/pages/Assets/components/EffectPluginSimBar.vue'
import { useAssetFilters } from '@/pages/Assets/scripts/useAssetFilters'

const mocks = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  toastError: vi.fn(),
  confirmAsk: vi.fn(),
  listEffectPlugins: vi.fn<typeof EffectPluginsApi.listEffectPlugins>(),
  listEffectPluginReferences:
    vi.fn<typeof EffectPluginsApi.listEffectPluginReferences>(),
  importEffectPlugin: vi.fn<typeof EffectPluginsApi.importEffectPlugin>(),
  deleteEffectPlugin: vi.fn<typeof EffectPluginsApi.deleteEffectPlugin>(),
  fetchEffectPluginProtectedImage:
    vi.fn<typeof EffectPluginsApi.fetchEffectPluginProtectedImage>(),
}))

vi.mock('@dt/ui', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useToast: () => ({
    success: mocks.toastSuccess,
    warning: mocks.toastWarning,
    error: mocks.toastError,
    info: vi.fn(),
  }),
  useConfirm: () => ({ ask: mocks.confirmAsk }),
}))

vi.mock('@/api/effectPlugins', async (importOriginal) => ({
  ...(await importOriginal<typeof EffectPluginsApi>()),
  listEffectPlugins: mocks.listEffectPlugins,
  listEffectPluginReferences: mocks.listEffectPluginReferences,
  importEffectPlugin: mocks.importEffectPlugin,
  deleteEffectPlugin: mocks.deleteEffectPlugin,
  fetchEffectPluginProtectedImage: mocks.fetchEffectPluginProtectedImage,
}))

const StudioStub = defineComponent({
  name: 'EffectPluginStudioDialog',
  props: {
    modelValue: { type: Boolean, required: true },
    pluginId: { type: String, default: null },
    canManagePlugins: { type: Boolean, required: true },
    canManageAssets: { type: Boolean, required: true },
    securityWarnings: { type: Array, default: () => [] },
  },
  emits: ['update:modelValue', 'changed', 'coverUpdated', 'openModel'],
  template:
    '<div data-test="studio-stub" :data-plugin-id="pluginId ?? \'\'" :data-warnings="JSON.stringify(securityWarnings)" />',
})

vi.mock('@/pages/Assets/components/EffectPluginStudioDialog.vue', () => ({
  __esModule: true,
  default: StudioStub,
}))

/**
 * 构造示例特效插件记录。
 * @param overrides 需要覆盖的插件字段
 */
function makePlugin(overrides: Partial<EffectPlugin> = {}): EffectPlugin {
  return {
    id: 'p-1',
    slug: 'industrial.tank-level',
    name: '液位着色器',
    description: '三维液位柱效果',
    category: 'fluid',
    source: 'uploaded',
    runtime: 'shader',
    status: 'published',
    latestVersion: '1.0.0',
    tags: ['液位'],
    thumbnailUrl: '',
    referenceCount: 2,
    latestManifest: { entry: 'shader.json' },
    createdAt: '2026-12-16T00:00:00Z',
    updatedAt: '2026-12-16T00:00:00Z',
    createdBy: 'admin',
    ...overrides,
  }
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
    status: 'draft',
    entryFile: 'shader.json',
    packageSizeBytes: 2048,
    checksum: 'sha256-deadbeef',
    manifest: {
      author: 'dt-team',
      license: 'MIT',
    },
    files: [
      {
        path: 'shader.json',
        sizeBytes: 512,
        contentType: 'application/json',
        sha256: 'deadbeef',
      },
    ],
    releaseNotes: '首次提交草稿',
    publicBaseUrl: '',
    referenceCount: 0,
    publishedAt: null,
    createdAt: '2026-12-16T00:00:00Z',
    updatedAt: '2026-12-16T00:00:00Z',
    createdBy: 'admin',
    ...overrides,
  }
}

afterEach(() => {
  vi.resetAllMocks()
  vi.restoreAllMocks()
  localStorage.clear()
})

/** 验证特效插件封面的加载、回收与视觉兜底逻辑。 */
describe('EffectPluginCover', () => {
  /** 验证公开与受保护封面的渲染、资源回收与异常回退。 */
  it('优先渲染公开与受保护封面并在卸载或异常时安全回收与回退', async () => {
    const revokeSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => undefined)

    const pubWrapper = mount(EffectPluginCover, {
      props: {
        plugin: makePlugin({
          thumbnailUrl: '/oss/effect-plugins/p-1/cover.webp',
        }),
      },
    })
    expect(pubWrapper.get('img').attributes('src')).toBe(
      '/oss/effect-plugins/p-1/cover.webp',
    )
    await pubWrapper.trigger('click')
    expect(pubWrapper.emitted('open')).toEqual([[]])
    await pubWrapper.get('img').trigger('error')
    expect(pubWrapper.find('img').exists()).toBe(false)
    expect(pubWrapper.text()).toContain('流体风道')
    pubWrapper.unmount()

    mocks.fetchEffectPluginProtectedImage.mockResolvedValueOnce(
      'blob:protected-cover-1',
    )
    const draftWrapper = mount(EffectPluginCover, {
      props: {
        plugin: makePlugin({
          thumbnailUrl:
            '/api/v1/platform/effect-plugins/p-1/versions/1.0.0/files/thumb.png',
        }),
      },
    })
    await flushPromises()
    expect(mocks.fetchEffectPluginProtectedImage).toHaveBeenCalledWith(
      '/api/v1/platform/effect-plugins/p-1/versions/1.0.0/files/thumb.png',
      expect.any(AbortSignal),
    )
    expect(draftWrapper.get('img').attributes('src')).toBe(
      'blob:protected-cover-1',
    )
    draftWrapper.unmount()
    expect(revokeSpy).toHaveBeenCalledWith('blob:protected-cover-1')

    mocks.fetchEffectPluginProtectedImage.mockRejectedValueOnce(
      new Error('401'),
    )
    const failBuiltin = mount(EffectPluginCover, {
      props: {
        plugin: makePlugin({
          slug: 'builtin.airflow',
          source: 'builtin',
          thumbnailUrl:
            '/api/v1/platform/effect-plugins/b-1/versions/1.0.0/files/thumb.png',
        }),
        clickable: false,
      },
    })
    await flushPromises()
    expect(failBuiltin.find('svg').exists()).toBe(true)
    failBuiltin.unmount()
  })

  /** 验证内置特效专属图形与全部分类兜底图形的渲染。 */
  it('为 5 个内置特效渲染专属 SVG，为全部 8 个分类渲染兜底图元', () => {
    const builtinSlugs = [
      'builtin.airflow',
      'builtin.thermal',
      'builtin.mechanics',
      'builtin.holo-floor',
      'builtin.material-theme-xray',
    ]
    for (const slug of builtinSlugs) {
      const w = mount(EffectPluginCover, {
        props: {
          plugin: makePlugin({ slug, source: 'builtin', thumbnailUrl: '' }),
        },
      })
      expect(w.find('.dt-effect-cover__visual svg').exists()).toBe(true)
      w.unmount()
    }

    for (const category of EFFECT_PLUGIN_CATEGORIES) {
      const w = mount(EffectPluginCover, {
        props: {
          plugin: makePlugin({
            slug: `custom.${category}`,
            category,
            thumbnailUrl: '',
          }),
        },
      })
      expect(w.find('.dt-effect-cover__fallback').exists()).toBe(true)
      w.unmount()
    }
  })
})

/** 验证特效插件目录的展示、筛选、分页、引用与删除交互。 */
describe('EffectPluginCatalog', () => {
  /** 验证封面列表、双视图切换、筛选分页与导入工作台联动。 */
  it('加载 16:9 封面、状态筛选、分页与双视图，支持导入警告透传与工作台事件联动', async () => {
    const uploaded = makePlugin({
      thumbnailUrl: '/oss/effect-plugins/p-1/cover.webp',
    })
    const builtin = makePlugin({
      id: 'p-2',
      slug: 'builtin.airflow',
      name: '内置风道',
      description: '',
      source: 'builtin',
      runtime: 'declarative',
      status: 'published',
      referenceCount: 0,
    })
    mocks.listEffectPlugins.mockResolvedValue({
      items: [uploaded, builtin],
      page: 1,
      size: 12,
      total: 25,
      esmEnabled: true,
    })

    const warnSpy = vi
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined)
    const wrapper = mount(EffectPluginCatalog, {
      props: { canManagePlugins: true, canManageAssets: true },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()
    expect(warnSpy).not.toHaveBeenCalled()

    expect(wrapper.text()).toContain('共 25 个特效')
    expect(wrapper.text()).toContain('液位着色器')
    expect(wrapper.text()).toContain('暂无特效说明')
    expect(wrapper.findAllComponents(EffectPluginCover)).toHaveLength(2)

    await wrapper.findComponent(EffectPluginCover).trigger('click')
    await flushPromises()
    const studio = wrapper.findComponent(StudioStub)
    expect(studio.props('modelValue')).toBe(true)
    expect(studio.props('pluginId')).toBe('p-1')

    studio.vm.$emit('coverUpdated', 'p-2', '/oss/effect-plugins/p-2/cover.webp')
    await flushPromises()
    expect(
      wrapper.findAllComponents(EffectPluginCover)[1]?.props('plugin')
        .thumbnailUrl,
    ).toBe('/oss/effect-plugins/p-2/cover.webp')

    studio.vm.$emit('changed')
    studio.vm.$emit('update:modelValue', false)
    await flushPromises()
    expect(studio.props('modelValue')).toBe(false)

    const pager = wrapper.findComponent(DtPagination)
    expect(pager.exists()).toBe(true)
    pager.vm.$emit('update:page', 2)
    await flushPromises()
    expect(mocks.listEffectPlugins).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 2, size: 12 }),
      expect.any(AbortSignal),
    )

    pager.vm.$emit('update:size', 24)
    await flushPromises()
    expect(mocks.listEffectPlugins).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, size: 24 }),
      expect.any(AbortSignal),
    )

    await wrapper.get('button[aria-label="表格视图"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('预览与配置')
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().trim() === '液位着色器')
      ?.trigger('click')
    await flushPromises()
    expect(studio.props('pluginId')).toBe('p-1')

    const searchInput = wrapper.findComponent(DtInput)
    searchInput.vm.$emit('update:modelValue', '风道')
    searchInput.vm.$emit('enter')
    await flushPromises()

    const selects = wrapper.findAllComponents(DtSelect)
    selects[0]?.vm.$emit('update:modelValue', 'fluid')
    selects[1]?.vm.$emit('update:modelValue', 'uploaded')
    selects[2]?.vm.$emit('update:modelValue', 'draft')
    await flushPromises()
    expect(mocks.listEffectPlugins).toHaveBeenLastCalledWith(
      expect.objectContaining({
        q: '风道',
        category: 'fluid',
        source: 'uploaded',
        status: 'draft',
        page: 1,
        size: 24,
      }),
      expect.any(AbortSignal),
    )

    mocks.listEffectPlugins.mockResolvedValueOnce({
      items: [],
      page: 1,
      size: 24,
      total: 0,
      esmEnabled: true,
    })
    await wrapper.get('button[aria-label="刷新特效列表"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('未找到匹配的特效')

    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().includes('清空筛选'))
      ?.trigger('click')
    await flushPromises()
    expect(mocks.listEffectPlugins).toHaveBeenLastCalledWith(
      expect.objectContaining({
        q: undefined,
        category: undefined,
        source: undefined,
        status: undefined,
        page: 1,
      }),
      expect.any(AbortSignal),
    )

    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().includes('导入特效'))
      ?.trigger('click')
    const importDlg = wrapper.findComponent(EffectPluginImportDialog)
    expect(importDlg.props('modelValue')).toBe(true)
    const importedClean: EffectPluginImportResult = {
      plugin: makePlugin({ id: 'p-new', name: '新特效' }),
      version: makeVersion({ pluginId: 'p-new' }),
      securityWarnings: [],
    }
    importDlg.vm.$emit('imported', importedClean)
    await flushPromises()
    expect(studio.props('pluginId')).toBe('p-new')
    expect(studio.props('securityWarnings')).toEqual([])

    importDlg.vm.$emit('openStudio', {
      pluginId: 'p-warn',
      warnings: ['自定义脚本需人工复核'],
    })
    await flushPromises()
    expect(studio.props('pluginId')).toBe('p-warn')
    expect(studio.props('securityWarnings')).toEqual(['自定义脚本需人工复核'])

    studio.vm.$emit('update:modelValue', false)
    await flushPromises()
    expect(studio.props('securityWarnings')).toEqual([])
    wrapper.unmount()
  })

  /** 验证引用浮层加载及打开模型跳转联动。 */
  it('点击「N 个模型在用」加载引用浮层并在点击打开模型时更新路由与派发事件', async () => {
    const usedPlugin = makePlugin({
      id: 'p-used',
      name: '冷机羽流',
      referenceCount: 2,
    })
    mocks.listEffectPlugins.mockResolvedValue({
      items: [usedPlugin],
      page: 1,
      size: 12,
      total: 1,
      esmEnabled: true,
    })
    mocks.listEffectPluginReferences.mockResolvedValue([
      {
        assetId: 'model-99',
        assetName: '冷机主机.glb',
        effectId: 'eff-1',
        effectName: '冷凝散热方案',
      },
    ])

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          path: '/assets',
          name: 'assets',
          component: { template: '<div />' },
        },
      ],
    })
    await router.push({ name: 'assets', query: { kind: 'effect-plugin' } })

    const wrapper = mount(EffectPluginCatalog, {
      props: { canManagePlugins: true, canManageAssets: true },
      global: {
        plugins: [router],
        stubs: { teleport: true },
      },
    })
    await flushPromises()

    const refTrigger = wrapper.get('.dt-plugin-refs__trigger')
    expect(refTrigger.text()).toContain('2 个模型在用')
    await refTrigger.trigger('click')
    await flushPromises()

    expect(mocks.listEffectPluginReferences).toHaveBeenCalledWith(
      'p-used',
      expect.any(AbortSignal),
    )
    const popover = wrapper.findComponent(EffectPluginRefsPopover)
    expect(popover.findComponent(DtPopover).exists()).toBe(true)
    expect(wrapper.text()).toContain('冷机主机.glb')
    expect(wrapper.text()).toContain('冷凝散热方案')

    const openModelBtn = wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().trim() === '打开模型')
    await openModelBtn?.trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.query).toMatchObject({
      kind: 'model',
      assetId: 'model-99',
    })
    expect(wrapper.emitted('openModel')).toEqual([['model-99']])
    wrapper.unmount()
  })

  /** 验证被引用插件阻塞删除及空闲插件确认删除流程。 */
  it('删除弹窗前置列出占用模型并禁用确认删除，空闲插件确认后删除', async () => {
    const idleUploaded = makePlugin({
      id: 'p-del-1',
      name: '待删光环',
      source: 'uploaded',
      referenceCount: 0,
    })
    const usedUploaded = makePlugin({
      id: 'p-del-2',
      name: '占用液位',
      source: 'uploaded',
      referenceCount: 1,
    })
    const builtin = makePlugin({
      id: 'p-builtin',
      name: '内置风道',
      source: 'builtin',
      referenceCount: 0,
    })
    mocks.listEffectPlugins.mockResolvedValue({
      items: [idleUploaded, usedUploaded, builtin],
      page: 1,
      size: 12,
      total: 3,
      esmEnabled: true,
    })
    mocks.listEffectPluginReferences.mockImplementation((pluginId) =>
      Promise.resolve(
        pluginId === 'p-del-2'
          ? [
              {
                assetId: 'm-2',
                assetName: '换热器.glb',
                effectId: 'e-2',
                effectName: '液位方案',
              },
            ]
          : [],
      ),
    )
    mocks.deleteEffectPlugin.mockResolvedValue(undefined)

    const wrapper = mount(EffectPluginCatalog, {
      props: { canManagePlugins: true, canManageAssets: true },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()

    const deleteButtons = wrapper
      .findAll('button')
      .filter((b) => (b.attributes('aria-label') ?? '').startsWith('删除特效'))
    expect(deleteButtons).toHaveLength(2)

    await wrapper
      .get('button[aria-label="删除特效（正被 1 个模型使用）"]')
      .trigger('click')
    await flushPromises()

    const deleteDlg = wrapper.findComponent(EffectPluginDeleteDialog)
    expect(deleteDlg.props('modelValue')).toBe(true)
    expect(deleteDlg.text()).toContain('换热器.glb')
    expect(deleteDlg.text()).toContain('液位方案')
    expect(deleteDlg.text()).toContain(
      '请先从上方模型的特效方案中移除此插件，再执行删除',
    )
    /** 查找删除弹窗内的确认删除按钮。 */
    const confirmBtn = () =>
      deleteDlg
        .findAllComponents(DtButton)
        .find((b) => b.text().trim() === '确认删除')
    expect(confirmBtn()?.props('disabled')).toBe(true)

    await deleteDlg
      .findAllComponents(DtButton)
      .find((b) => b.text().trim() === '查看模型')
      ?.trigger('click')
    await flushPromises()
    expect(wrapper.emitted('openModel')).toEqual([['m-2']])
    expect(deleteDlg.props('modelValue')).toBe(false)

    await deleteButtons[0]?.trigger('click')
    await flushPromises()
    expect(confirmBtn()?.props('disabled')).toBe(false)
    await confirmBtn()?.trigger('click')
    await flushPromises()
    expect(mocks.deleteEffectPlugin).toHaveBeenCalledWith('p-del-1')
    expect(mocks.toastSuccess).toHaveBeenCalledWith('已删除特效「待删光环」')
    wrapper.unmount()
  })

  /** 验证 URL 查询参数初始化及页签切换时的参数保留与清理。 */
  it('URL 查询参数在刷新初始化与页签往返切换时保持 effect_* 并清理离开模型后的 assetId', async () => {
    mocks.listEffectPlugins.mockResolvedValue({
      items: [makePlugin()],
      page: 2,
      size: 24,
      total: 40,
      esmEnabled: true,
    })

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          path: '/assets',
          name: 'assets',
          component: { template: '<div />' },
        },
      ],
    })
    await router.push({
      name: 'assets',
      query: {
        kind: 'effect-plugin',
        effect_q: '热力',
        effect_category: 'thermal',
        effect_source: 'builtin',
        effect_status: 'published',
        effect_page: '2',
        effect_size: '24',
      },
    })

    const wrapper = mount(EffectPluginCatalog, {
      props: { canManagePlugins: false, canManageAssets: false },
      global: {
        plugins: [router],
        stubs: { teleport: true },
      },
    })
    await flushPromises()

    expect(mocks.listEffectPlugins).toHaveBeenCalledWith(
      {
        q: '热力',
        category: 'thermal',
        runtime: undefined,
        source: 'builtin',
        status: 'published',
        page: 2,
        size: 24,
      },
      expect.any(AbortSignal),
    )
    wrapper.unmount()

    await router.push({
      name: 'assets',
      query: {
        kind: 'model',
        assetId: 'm-10',
        effect_q: '热力',
        effect_status: 'published',
        effect_page: '2',
      },
    })
    const reload = vi.fn().mockResolvedValue(undefined)
    const keyword = ref('')
    const holder: { filters: ReturnType<typeof useAssetFilters> | null } = {
      filters: null,
    }
    const FilterHost = defineComponent({
      /** 初始化素材筛选器实例。 */
      setup() {
        holder.filters = useAssetFilters({ reload, keyword })
        return () => null
      },
    })
    const filterWrapper = mount(FilterHost, { global: { plugins: [router] } })
    await flushPromises()

    holder.filters?.selectKind('effect-plugin')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({
      kind: 'effect-plugin',
      effect_q: '热力',
      effect_status: 'published',
      effect_page: '2',
    })
    filterWrapper.unmount()
  })

  /** 验证无管理权限隐藏导入入口及加载失败重试行为。 */
  it('无管理权限时隐藏导入入口并在加载失败时支持重试', async () => {
    mocks.listEffectPlugins.mockRejectedValueOnce(new Error('目录服务异常'))
    const wrapper = mount(EffectPluginCatalog, {
      props: { canManagePlugins: false, canManageAssets: false },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()

    expect(wrapper.text()).toContain('目录服务异常')
    expect(wrapper.findComponent(EffectPluginImportDialog).exists()).toBe(false)
    expect(wrapper.text()).not.toContain('导入特效')

    mocks.listEffectPlugins.mockResolvedValueOnce({
      items: [],
      page: 1,
      size: 12,
      total: 0,
      esmEnabled: true,
    })
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().includes('重试'))
      ?.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('等待管理员导入并发布三维特效')
    wrapper.unmount()
  })
})

/** 验证特效插件元数据面板的版本管理与清单展示。 */
describe('EffectPluginMetaPanel', () => {
  /** 验证版本模式下的状态操作按钮控制与版本切换。 */
  it('版本模式按版本状态与权限展示发布/弃用/停用/删除按钮并支持点击切换版本', async () => {
    const draftVer = makeVersion({
      id: 'v1',
      version: '1.0.0',
      status: 'draft',
    })
    const pubVer = makeVersion({
      id: 'v2',
      version: '1.1.0',
      status: 'published',
      releaseNotes: '',
    })
    const disabledVer = makeVersion({
      id: 'v3',
      version: '1.2.0',
      status: 'disabled',
      referenceCount: 3,
    })
    const detail: EffectPluginDetail = {
      ...makePlugin(),
      versions: [draftVer, pubVer, disabledVer],
    }

    const wrapper = mount(EffectPluginMetaPanel, {
      props: {
        mode: 'versions',
        detail,
        activeVersion: draftVer,
        canManagePlugins: true,
        busy: false,
      },
    })
    expect(wrapper.text()).toContain('首次提交草稿')
    await wrapper.findAll('.dt-plugin-meta__ver')[1]?.trigger('click')
    expect(wrapper.emitted('selectVersion')).toEqual([['1.1.0']])

    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().includes('发布为正式版'))
      ?.trigger('click')
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().trim() === '停用')
      ?.trigger('click')
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().includes('删除版本'))
      ?.trigger('click')
    expect(wrapper.emitted('action')).toEqual([
      ['publish'],
      ['disable'],
      ['delete'],
    ])

    await wrapper.setProps({ activeVersion: pubVer })
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().includes('标记弃用'))
      ?.trigger('click')
    expect(wrapper.emitted('action')?.at(-1)).toEqual(['deprecate'])

    await wrapper.setProps({ activeVersion: disabledVer })
    expect(
      wrapper
        .findAllComponents(DtButton)
        .some((b) => b.text().trim() === '停用'),
    ).toBe(false)
    const refDeleteBtn = wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().includes('删除版本'))
    expect(refDeleteBtn?.attributes('title')).toContain('正被 3 份模型特效引用')
    await refDeleteBtn?.trigger('click')
    expect(wrapper.emitted('action')?.at(-1)).toEqual(['delete'])

    await wrapper.setProps({ canManagePlugins: false })
    expect(wrapper.findAllComponents(DtButton)).toHaveLength(0)
  })

  /** 验证清单模式展示元信息、文件列表及缺省兜底。 */
  it('清单模式展示元信息、包内文件并在缺省字段与内置来源时正确兜底', async () => {
    const ver = makeVersion()
    const detail: EffectPluginDetail = {
      ...makePlugin({ source: 'uploaded' }),
      versions: [ver],
    }
    const wrapper = mount(EffectPluginMetaPanel, {
      props: {
        mode: 'info',
        detail,
        activeVersion: ver,
        canManagePlugins: false,
        busy: false,
      },
    })
    expect(wrapper.text()).toContain('industrial.tank-level')
    expect(wrapper.text()).toContain('自定义导入')
    expect(wrapper.text()).toContain('dt-team / MIT')
    expect(wrapper.text()).toContain('shader.json')

    await wrapper.setProps({
      detail: { ...detail, source: 'builtin' },
      activeVersion: null,
    })
    expect(wrapper.text()).toContain('系统内置')
    expect(wrapper.text()).toContain('未填写 / 未填写')
  })
})

/** 验证特效插件保存卡片的草稿发布与正式版保存状态。 */
describe('EffectPluginSaveCard', () => {
  /** 验证未选模型、草稿发布应用与正式版保存派发。 */
  it('覆盖未选模型、草稿一键发布并应用与正式版保存派发', async () => {
    const wrapper = mount(EffectPluginSaveCard, {
      props: {
        modelName: null,
        versionStatus: 'published',
        schemeName: '方案A',
        canSave: false,
        canPublish: false,
        saving: false,
      },
    })
    expect(wrapper.text()).toContain('预览模型')

    await wrapper.setProps({ modelName: '空调.glb', versionStatus: 'draft' })
    expect(wrapper.text()).toContain('草稿')

    await wrapper.setProps({ canPublish: true })
    await wrapper.findComponent(DtButton).trigger('click')
    expect(wrapper.emitted('publishAndSave')).toEqual([[]])

    await wrapper.setProps({ versionStatus: null, canPublish: false })
    expect(wrapper.text()).toContain('需发布后才能应用到模型')

    await wrapper.setProps({ versionStatus: 'published', canSave: true })
    wrapper.findComponent(DtInput).vm.$emit('update:modelValue', '新方案名')
    await wrapper.findComponent(DtButton).trigger('click')
    expect(wrapper.emitted('update:schemeName')).toEqual([['新方案名']])
    expect(wrapper.emitted('save')).toEqual([[]])
  })
})

/** 验证特效插件模拟变量控制栏的预设与多类型控件。 */
describe('EffectPluginSimBar', () => {
  /** 验证预设触发、布尔/枚举/滑块更新与空态渲染。 */
  it('支持快捷预设触发与布尔/枚举/滑块实时参数模拟，并处理空态', async () => {
    const emptyW = mount(EffectPluginSimBar, {
      props: { variables: [], modelValue: {} },
    })
    expect(emptyW.text().trim()).toBe('')

    const presets: EffectPluginPreset[] = [
      {
        key: 'high',
        label: '高负荷',
        description: '',
        config: { color: '#ff0000' },
        variableValues: { level: 95 },
      },
    ]
    const variables: ModelEffectVariable[] = [
      {
        key: 'alarm',
        label: '告警',
        unit: '',
        kind: 'boolean',
        defaultValue: false,
        min: null,
        max: null,
        step: null,
        description: '',
        options: [],
      },
      {
        key: 'mode',
        label: '运行模式',
        unit: '',
        kind: 'enum',
        defaultValue: 1,
        min: null,
        max: null,
        step: null,
        description: '',
        options: [
          { value: '0', label: '停机' },
          { value: '1', label: '制冷' },
        ],
      },
      {
        key: 'level',
        label: '液位',
        unit: '%',
        kind: 'number',
        defaultValue: 50,
        min: 0,
        max: 100,
        step: 5,
        description: '',
        options: [],
      },
      {
        key: 'raw',
        label: '无单位数',
        unit: '',
        kind: 'number',
        defaultValue: 10,
        min: null,
        max: null,
        step: null,
        description: '',
        options: [],
      },
    ]

    const wrapper = mount(EffectPluginSimBar, {
      props: {
        presets,
        variables,
        modelValue: { alarm: 1, mode: 1, level: 50 },
      },
    })
    await wrapper.findComponent(DtButton).trigger('click')
    expect(wrapper.emitted('applyPreset')).toEqual([[presets[0]]])

    const sw = wrapper.findComponent(DtSwitch)
    sw.vm.$emit('update:modelValue', false)
    sw.vm.$emit('update:modelValue', true)
    const enumSel = wrapper.findComponent(DtSelect)
    enumSel.vm.$emit('update:modelValue', '0')
    const sliders = wrapper.findAllComponents(DtSlider)
    expect(sliders[0]?.props('label')).toBe('液位')
    expect(sliders[0]?.props('unit')).toBe('%')
    expect(sliders[1]?.props('label')).toBe('无单位数')
    sliders[0]?.vm.$emit('update:modelValue', 80)
    sliders[1]?.vm.$emit('update:modelValue', 12)

    expect(wrapper.emitted('update:modelValue')).toEqual([
      [{ alarm: 0, mode: 1, level: 50 }],
      [{ alarm: 1, mode: 1, level: 50 }],
      [{ alarm: 1, mode: 0, level: 50 }],
      [{ alarm: 1, mode: 1, level: 80 }],
      [{ alarm: 1, mode: 1, level: 50, raw: 12 }],
    ])
  })
})

/** 验证特效删除弹窗在删除进行中拦截关闭且失败时仅展示弹窗内错误。 */
describe('EffectPluginDeleteDialog', () => {
  /** 验证删除中禁用弹窗关闭，删除失败时仅显示弹窗内错误提示而不重复弹出错误吐司。 */
  it('删除进行中阻止关闭弹窗，失败时仅在弹窗内展示错误而不重复触发 toast.error', async () => {
    const target = makePlugin({
      id: 'p-fail',
      name: '失败特效',
      referenceCount: 0,
    })
    mocks.listEffectPluginReferences.mockResolvedValueOnce([])
    let rejectDelete: ((error: Error) => void) | undefined
    mocks.deleteEffectPlugin.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectDelete = reject
        }),
    )

    const wrapper = mount(EffectPluginDeleteDialog, {
      props: { modelValue: true, plugin: target },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()

    const modal = wrapper.findComponent(DtModal)
    expect(modal.props('preventClose')).toBe(false)

    /**
     * 按文案查找弹窗内按钮。
     * @param label 按钮显示文案
     */
    const findButton = (label: string) =>
      wrapper.findAllComponents(DtButton).find((b) => b.text().trim() === label)
    await findButton('确认删除')?.trigger('click')
    await flushPromises()

    expect(modal.props('preventClose')).toBe(true)
    expect(findButton('取消')?.props('disabled')).toBe(true)
    expect(findButton('确认删除')?.props('loading')).toBe(true)

    rejectDelete?.(new Error('服务繁忙，请稍后重试'))
    await flushPromises()

    expect(modal.props('preventClose')).toBe(false)
    expect(wrapper.text()).toContain('服务繁忙，请稍后重试')
    expect(mocks.toastError).not.toHaveBeenCalled()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    wrapper.unmount()
  })
})
